import test from 'node:test';
import assert from 'node:assert/strict';
import { contentHash, buildAIContext } from '../electron/ai-context.js';
import { headrushGenerationEquipment } from '../electron/headrush.js';
import { enrichResources } from '../electron/resource-enrichment.js';
import { buildReferenceNamResources, REFERENCE_NAM_BANK } from '../scripts/reference-nam-bank.js';
import { planHeadRushReferenceBindings } from '../scripts/headrush-reference-nams.js';

function fixture() {
  const references=buildReferenceNamResources(),device={deviceName:'Test Core',product:'HV01',appVersion:'5.2.0.2a405ee'};
  const state={host:'192.168.1.36',...device,reachable:true,writeEnabled:false,loadedId:'',loadedRig:'',loadedDirty:true,saveDialogOpen:false,rigCount:182};
  const entries=REFERENCE_NAM_BANK.entries.map(entry=>({number:entry.number,files:[{
    fileName:`Neural Amp Modeler/User/${entry.name} - CLEAN.nam`,matchBasis:'Exact declared title and observed variant',
    role:'amp_cab' as 'amp_cab'|'unknown',aiEnabled:true,variantLabel:`${entry.name} - CLEAN`,
  }]}));
  entries[0].files.push({fileName:'Neural Amp Modeler/User/Peavey lead.nam',matchBasis:'Explicit curator association',role:'amp_cab',aiEnabled:true,variantLabel:'Peavey LEAD MXR SM57'});
  entries[0].files.push({fileName:'Neural Amp Modeler/User/Peavey [POW].nam',matchBasis:'Explicit curator association',role:'unknown',aiEnabled:false,variantLabel:'Peavey [POW]'});
  entries[1].files.push({fileName:'Neural Amp Modeler/User/Randall off center.nam',matchBasis:'Explicit curator association',role:'amp_cab',aiEnabled:true,variantLabel:'Randall Mic Off Center'});
  entries[19].files[0].variantLabel='DUMBLE - JOHN MAYER CLEAN-001';
  const observation={schemaVersion:'rigstudio.headrush-nam-names.v1',capturedAt:'2026-10-24T08:10:22.167360+00:00',host:state.host,device,
    before:state,after:structuredClone(state),changedStateFields:[],files:entries.flatMap(entry=>entry.files.map(file=>file.fileName)),
    ok:true,hardwareWriteCalled:false,transferQualified:false,scopeComplete:true,
    listings:[{path:'Neural Amp Modeler/User',fileType:9,names:entries.flatMap(entry=>entry.files.map(file=>file.fileName.split('/').at(-1)!))}]};
  const mapping={schemaVersion:'rigstudio.headrush-reference-nam-bindings.v1',bankId:REFERENCE_NAM_BANK.id,observationSha256:contentHash(observation),entries};
  return {references,observation,mapping};
}
function merge<T extends {id:string}>(old:T[],changes:T[]) {
  return [...new Map([...old,...changes].map(item=>[item.id,item])).values()];
}

test('all 20 parents retain Valeton slots; multiple exact variants become distinct HeadRush candidates without selecting a default',()=>{
  const {references,observation,mapping}=fixture(),before=structuredClone(references);
  const plan=planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references,observation,mapping);
  assert.deepEqual(plan.counts,{bound:23,unchanged:0,created:5,updated:20,eligiblePaths:22,excludedPaths:1});
  assert.equal(plan.observationSha256,contentHash(observation));assert.equal(plan.resourcesToSave.length,25);
  const result=merge(references,plan.resourcesToSave);
  for(const [index,resource] of references.entries()){
    const updated=result.find(item=>item.id===resource.id)!;
    assert.equal(updated.revision,resource.revision);assert.equal(updated.role,resource.role);assert.equal(updated.aiEnabled,resource.aiEnabled);
    assert.deepEqual(updated.bindings.find(binding=>binding.target==='valeton'),resource.bindings.find(binding=>binding.target==='valeton'));
    assert.ok(updated.description.includes(REFERENCE_NAM_BANK.entries[index].usage));
    assert.equal(updated.bindings.find(binding=>binding.target==='headrush')?.confirmed,index>1);
    assert.doesNotMatch(updated.bindings.find(binding=>binding.target==='headrush')?.notes??'',/à relever/);
    if(index<2){
      assert.equal((updated.metadata.headrushVariants as unknown[]).length,index===0?3:2);
      assert.match(updated.bindings.find(binding=>binding.target==='headrush')!.notes!,/aucune variante par défaut/);
      assert.equal(updated.bindings.find(binding=>binding.target==='headrush')!.fileName,undefined);
    }
  }
  for(const child of result.filter(item=>item.metadata.parentReferenceId)){
    assert.equal(child.bindings.length,1);assert.equal(child.bindings[0].target,'headrush');assert.equal(child.bindings[0].confirmed,true);
    assert.equal(child.bindings[0].slot,undefined);assert.ok(child.description.includes(child.bindings[0].fileName!));
    assert.equal((child.metadata.headrushInstallation as Record<string,unknown>).contentIdentityVerified,false);
    assert.equal((child.metadata.headrushInstallation as Record<string,unknown>).transferQualified,false);
    assert.ok(child.description.includes('prévaut sur le style général'));
  }
  const dumble=result.find(resource=>resource.id===references[19].id)!;
  assert.match(dumble.description,/HeadRush exacte : DUMBLE - JOHN MAYER CLEAN-001/);
  assert.match(dumble.description,/variante GP-150 n’a pas été inspectée/);
  const enriched=enrichResources(result).resources;
  const context=buildAIContext({description:'Reference capture choices',kind:'sound',target:'headrush',language:'fr',resources:enriched,equipment:headrushGenerationEquipment()});
  assert.equal(context.manifest.resources.filter(resource=>resource.eligible).length,22);
  assert.deepEqual(references,before,'Input library never mutated');
  assert.deepEqual(planHeadRushReferenceBindings(REFERENCE_NAM_BANK,result,observation,mapping).resourcesToSave,[]);
});

test('re-observation preserves manual names, descriptions, role, AI preferences, revisions and unrelated resources',()=>{
  const {references,observation,mapping}=fixture();
  const first=planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references,observation,mapping);
  const library=merge(references,first.resourcesToSave);
  const child=library.find(resource=>resource.metadata.parentReferenceId&&resource.role==='amp_cab')!;
  Object.assign(child,{name:'My exact variant',description:'My corrected musical description',role:'amp',aiEnabled:false,revision:9});
  child.bindings.push({target:'tone3000',confirmed:true,fileName:'Manually.nam'});
  const parent=library.find(resource=>resource.id===references[0].id)!;Object.assign(parent,{name:'My pack',description:'User note',revision:8});
  const unrelated={...references[0],id:'tone3000:1',url:'https://www.tone3000.com/tones/test-1',metadata:{},description:'Unrelated'};
  library.push(unrelated);const copy=structuredClone(library);
  const nextObservation={...observation,capturedAt:'2026-10-24T09:00:00.000Z'};
  const next=planHeadRushReferenceBindings(REFERENCE_NAM_BANK,library,nextObservation,{...mapping,observationSha256:contentHash(nextObservation)});
  const updated=next.resourcesToSave.find(resource=>resource.id===child.id)!;
  assert.equal(updated.name,child.name);assert.equal(updated.description,child.description);assert.equal(updated.role,'amp');assert.equal(updated.aiEnabled,false);assert.equal(updated.revision,9);
  assert.deepEqual(updated.bindings.find(binding=>binding.target==='tone3000'),child.bindings[1]);
  assert.equal(next.resourcesToSave.find(resource=>resource.id===parent.id)!.description,'User note');
  assert.ok(!next.resourcesToSave.some(resource=>resource.id===unrelated.id));assert.deepEqual(library,copy);
});

test('missing reference cards and conflicting manually confirmed installations fail without a partial result',()=>{
  const {references,observation,mapping}=fixture();
  assert.throws(()=>planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references.slice(1),observation,mapping),/Fiche NAM de référence absente/);
  references[2].bindings[0]={target:'headrush',confirmed:true,fileName:'Neural Amp Modeler/User/Manual choice.nam'};
  assert.throws(()=>planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references,observation,mapping),/déjà confirmée différente/);
  references[0].bindings[0]={target:'headrush',confirmed:true,fileName:mapping.entries[0].files[0].fileName};
  assert.throws(()=>planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references,observation,mapping),/choix de variante manuel à conserver/);
});

test('associations require every 1-based reference, unique observed paths, explicit labels and matching canonical observation hash',()=>{
  const {references,observation,mapping}=fixture();
  const fail=(change:(value:typeof mapping)=>void,pattern:RegExp)=>{const copy=structuredClone(mapping);change(copy);assert.throws(()=>planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references,observation,copy),pattern);};
  fail(value=>{value.entries[0].number=0;},/1 à 20/);
  fail(value=>{value.entries[1].number=1;},/dupliqué/);
  fail(value=>{value.entries.pop();},/Exactement 20/);
  fail(value=>{value.entries[0].files[0].fileName='Neural Amp Modeler/User/missing.nam';},/absent du relevé/);
  fail(value=>{value.entries[0].files[1].fileName=value.entries[0].files[0].fileName;},/plusieurs références/);
  fail(value=>{value.entries[0].files[0].fileName='Neural Amp Modeler/User/../unsafe.nam';},/canonique/);
  fail(value=>{value.entries[0].files[0].variantLabel='';},/Libellé/);
  fail(value=>{value.observationSha256='0'.repeat(64);},/Empreinte/);
  fail(value=>{value.entries[0].files[2].role='amp_cab';value.entries[0].files[2].aiEnabled=true;},/POW à qualifier/);
  fail(value=>{value.entries[0].files=[value.entries[0].files[2]];},/Variante unique non qualifiée/);
  fail(value=>{value.entries[2].files[0].role='unknown';value.entries[2].files[0].aiEnabled=false;},/Variante unique non qualifiée/);
});

test('identity changes, changed rig state, invalid dates, noncanonical/duplicate inventory and write flags are rejected',()=>{
  const {references,observation,mapping}=fixture();
  const fail=(change:(value:typeof observation)=>void,pattern:RegExp)=>{
    const copy=structuredClone(observation);change(copy);
    assert.throws(()=>planHeadRushReferenceBindings(REFERENCE_NAM_BANK,references,copy,{...mapping,observationSha256:contentHash(copy)}),pattern);
  };
  fail(value=>{value.after.deviceName='Other Core';},/modifié pendant/);
  fail(value=>{value.after.loadedDirty=false;},/modifié pendant/);
  fail(value=>{value.device.deviceName='Other Core';},/incohérente/);
  fail(value=>{value.device.product='Other product';},/HV01/);
  fail(value=>{value.hardwareWriteCalled=true;},/sans écriture/);
  fail(value=>{value.transferQualified=true;},/sans écriture/);
  fail(value=>{value.scopeComplete=false;},/sans écriture/);
  fail(value=>{value.capturedAt='yesterday';},/Date/);
  fail(value=>{value.capturedAt='2026-02-30T08:10:22Z';},/Date/);
  fail(value=>{value.files.push(value.files[0]);},/dupliquée/);
  fail(value=>{value.files[0]='Neural Amp Modeler\\User\\bad.nam';},/canonique/);
  fail(value=>{value.listings=[];},/listing/);
  fail(value=>{value.listings[0].names.pop();},/réellement listés/);
  fail(value=>{value.listings[0].names[0]='Injected.nam';},/réellement listés/);
  fail(value=>{value.listings[0].fileType=1;},/type 9/);
  fail(value=>{value.listings[0].path='Neural Amp Modeler/User/../User';},/canonique/);
});
