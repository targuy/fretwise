/** Live two-stage regression. Reads personal inventory; writes only isolated artifacts, never devices. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join,resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { aiStatus,configureAISettings,configureGenerationTracing,generateRig } from '../electron/ai.js';
import { buildAIContext } from '../electron/ai-context.js';
import { exportDevice,localDeviceEquipment,validatePrst,decodeValetonPrst } from '../electron/devices.js';
import { GenerationTraceVault } from '../electron/generation-trace.js';
import { configureHeadrushRuntime,HeadrushWorker } from '../electron/headrush-runtime.js';
import { validateRig } from '../electron/store.js';
import { legacyCredential,validateSettings } from '../electron/settings.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { withAutomaticValetonSource } from '../electron/valeton-library.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { adaptationDraft } from '../src/rig-workflow.js';
import { assertResourceChain,resourceRole,equipmentResourceKind } from '../src/resource-policy.js';
import type { ToneResource } from '../src/domain.js';

if(process.argv[2]!=='--run-paid')throw new Error('Usage : check-back-in-black-workflow.ts --run-paid [conception générique JSON déjà générée]. Maximum trois appels IA, aucune écriture appareil.');
const userDirectory=join(process.env.APPDATA!,'RigStudio');
const settings=validateSettings(JSON.parse(await readFile(join(userDirectory,'settings.json'),'utf8')));
configureAISettings({settings:()=>settings,key:provider=>legacyCredential(provider).key});
assert.equal(aiStatus().configured,true,'Configuration IA existante indisponible.');
const directory=resolve('artifacts',`back-in-black-workflow-${new Date().toISOString().replace(/[:.]/g,'-')}`);
await mkdir(directory,{recursive:true});
const vault=new GenerationTraceVault(join(directory,'traces'));
configureGenerationTracing(trace=>vault.save(trace),{required:true});
const worker=new HeadrushWorker(resolve('native-dist/headrush-worker/headrush-worker.exe'));
configureHeadrushRuntime({connection:()=>({host:'127.0.0.1',allowWrite:false,revision:0}),dataDirectory:join(directory,'native'),
  request:async(action,payload)=>{
    if(action!=='validate')throw new Error('Contrôle hors ligne : seule la compilation est autorisée.');
    return worker.request(action,payload);
  }});
const personalBytes=await readFile(join(userDirectory,'library.sqlite'));
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const require=createRequire(import.meta.url),sql=await initSqlJs({locateFile:file=>require.resolve(`sql.js/dist/${file}`)});
const db=new sql.Database(personalBytes);
const resources=(db.exec('SELECT document FROM resources')[0]?.values??[]).map(row=>JSON.parse(String(row[0]))) as ToneResource[];
db.close();
const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
const equipment=[...REFERENCE_CATALOG,...localDeviceEquipment()];
const description='Back in Black — AC/DC, guitare rythmique : crunch britannique sec, dynamique et nerveux, accords nets, sans effets superflus. Décris les équipements réels et les réglages proposés ; distingue matériel documenté et approximation du catalogue.';
const base={description,kind:'song' as const,target:'reference' as const,language:settings.language,equipment};
const empty=buildAIContext({...base,resources:[]});
for(const inventory of [resources,resources.filter(item=>/Jcm800/i.test(item.name)),resources.filter(item=>/Tweed/i.test(item.name))])
  assert.equal(buildAIContext({...base,resources:inventory}).prompt,empty.prompt);
const report:Record<string,unknown>={directory,provider:aiStatus().provider,model:aiStatus().model,inventoryCount:resources.length,
  referenceInventoryInvariant:true,hardwareWrites:false,personalDatabaseUnchanged:false,paidCalls:0,stages:[]};
try {
  console.log(JSON.stringify({stage:'musical-design',directory}));
  report.paidCalls=process.argv[3]?0:1;
  const design=process.argv[3]?validateRig(JSON.parse(await readFile(resolve(process.argv[3]),'utf8')),equipment,[]):
    await generateRig({description,kind:'song',target:'reference'},resources,equipment);
  if(process.argv[3])report.reusedMusicalDesign=resolve(process.argv[3]);
  assert.ok(design.blocks.every(block=>!block.resourceId&&!equipmentResourceKind({id:block.equipmentId})));
  const original=JSON.stringify(design);
  await writeFile(join(directory,'musical-design.json'),JSON.stringify(design,null,2));
  for(const target of ['headrush','valeton'] as const){
    console.log(JSON.stringify({stage:'device-adaptation',target}));
    const draft=target==='valeton'?withAutomaticValetonSource(adaptationDraft(design,target),pack.template):adaptationDraft(design,target);
    report.paidCalls=Number(report.paidCalls)+1;
    const options={resources,donors:pack.donors,name:target==='valeton'?'BIBNAM':'#RS Back in Black',slot:105};
    const adapted=await generateRig({description:'Adapter cette conception en conservant son intention musicale. Priorité aux captures installées pertinentes ; expliquer toute approximation et les alternatives.',kind:'song',target,rig:draft},resources,equipment,[],undefined,pack.donors,
      async candidate=>{await exportDevice(candidate,target,{resources,donors:pack.donors});});
    assertResourceChain(adapted,resources,equipment);
    const selected=adapted.blocks.filter(block=>block.enabled&&block.resourceId).map(block=>{
      const resource=resources.find(item=>item.id===block.resourceId)!;
      return {name:resource.name,role:resourceRole(resource),equipmentId:block.equipmentId,settings:block.settings,
        binding:resource.bindings.find(item=>item.target===target&&item.confirmed)};
    });
    const exported=await exportDevice(adapted,target,options);
    if(target==='valeton'){
      const bytes=validatePrst(exported.data),decoded=decodeValetonPrst(bytes);
      if(selected.some(item=>item.role==='amp_cab'))assert.ok(decoded.blocks.filter(block=>block.enabled).every(block=>!block.equipmentId.startsWith('valeton:4:')&&!block.equipmentId.startsWith('valeton:6:')));
    }
    await writeFile(join(directory,`${target}.rig.json`),JSON.stringify(adapted,null,2));
    await writeFile(join(directory,exported.fileName),exported.data);
    (report.stages as unknown[]).push({target,selected,blocks:adapted.blocks.map(({equipmentId,enabled,settings,resourceId})=>({equipmentId,enabled,settings,resourceId})),
      export:exported.fileName,sha256:hash(exported.data),traceId:adapted.generationTrace?.id});
    assert.equal(JSON.stringify(design),original,'La conception originale a changé.');
  }
  report.success=true;
} catch(error) {
  report.success=false;report.error=error instanceof Error?error.message:'Échec de validation';process.exitCode=1;
} finally {
  worker.close();
  report.personalDatabaseUnchanged=hash(await readFile(join(userDirectory,'library.sqlite')))===hash(personalBytes);
  await writeFile(join(directory,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
}
