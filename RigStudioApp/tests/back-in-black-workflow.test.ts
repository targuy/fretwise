import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generateRig } from '../electron/ai.js';
import { headrushBinding, headrushEquipment } from '../electron/headrush.js';
import { composeValetonPrst, decodeValetonPrst, localDeviceEquipment, validatePrst,
  valetonGenerationEquipment } from '../electron/devices.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, newRig, type Equipment, type Rig, type ToneResource } from '../src/domain.js';
import { withDecisions } from './ai-fixtures.js';

const description='Back in Black — AC/DC : guitare rythmique, crunch britannique sec, dynamique, sans effet de modulation.';
const exactPath='Neural Amp Modeler/User/Marshall Jcm800 + V30 1960 - Jcm800.nam';
const jcm800:ToneResource={id:'fixture:reference:jcm800',name:'Marshall Jcm800 + V30 1960',
  description:'Capture ampli Marshall JCM800 avec enceinte V30 1960. Crunch britannique et hard rock.',
  kind:'nam',role:'amp_cab',aiEnabled:true,url:'',metadata:{source:'user-reference-table',amp:'Marshall JCM800',cab:'Marshall V30 1960'},
  retrievedAt:'2026-10-24T12:00:00.000Z',bindings:[{target:'headrush',fileName:exactPath,confirmed:true},{target:'valeton',slot:8,confirmed:true}]};
const otherCapture:ToneResource={...jcm800,id:'fixture:reference:tweed',name:'Fender Tweed Deluxe AMP+CAB',
  description:'Capture Fender Tweed Deluxe ampli et baffle ; caractère différent du crunch britannique.',
  metadata:{amp:'Fender Tweed Deluxe'},bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/Tweed.nam',confirmed:true},{target:'valeton',slot:17,confirmed:true}]};
const musicalDesign=():Rig=>({...newRig(),name:'Back in Black',kind:'song',description,
  notes:'Conception musicale de test : Marshall JCM800 et enceinte Marshall 4×12. Réglages à qualifier à l’écoute.',
  blocks:['marshall-jcm800','marshall-1960a'].map(id=>makeBlock(REFERENCE_CATALOG.find(model=>model.id===id)!))});
const response=(candidate:unknown)=>new Response(JSON.stringify({status:'completed',output:[{type:'message',
  content:[{type:'output_text',text:JSON.stringify(withDecisions(candidate))}]}]}));

async function withProvider(run:()=>Promise<void>):Promise<void>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-back-in-black-workflow-'));
  const previous={fetch:globalThis.fetch,config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE,key:process.env.OPENAI_API_KEY};
  try{
    process.env.FRETWISE_CONFIG_DIR=directory;process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(directory,'secrets.json');delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory,'rig-ai.json'),JSON.stringify({mode:'openai',openai_model:'fixture-workflow-model',web_search:false}));
    writeFileSync(join(directory,'secrets.json'),JSON.stringify({OPENAI_API_KEY:'synthetic-workflow-secret'}));
    await run();
  }finally{
    globalThis.fetch=previous.fetch;
    for(const [key,value] of [['FRETWISE_CONFIG_DIR',previous.config],['FRETWISE_RIG_AI_SECRETS_FILE',previous.secrets],['OPENAI_API_KEY',previous.key]]){
      if(value===undefined)delete process.env[key!];else process.env[key!]=value;
    }
    rmSync(directory,{recursive:true,force:true});
  }
}

test('Back in Black initial design has identical provider context regardless of installed NAM inventory',()=>withProvider(async()=>{
  const requests:string[]=[];
  globalThis.fetch=(async(_url,options)=>{
    const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
    requests.push(JSON.stringify(request));
    assert.equal(prompt.target,'reference');
    assert.ok(prompt.equipment.every((model:Equipment)=>!['nam-player','ir-loader'].includes(model.id)));
    for(const name of ['resources','retainedResources','excludedResources'])assert.deepEqual(prompt[name]??[],[]);
    assert.ok(!JSON.stringify(request).includes(jcm800.id));assert.ok(!JSON.stringify(request).includes(otherCapture.id));
    assert.ok(!JSON.stringify(request).includes(exactPath));
    return response(musicalDesign());
  }) as typeof fetch;
  const designs:Rig[]=[];
  for(const inventory of [[],[jcm800],[otherCapture]])designs.push(await generateRig({description,kind:'song',target:'reference'},inventory,REFERENCE_CATALOG));
  assert.equal(new Set(requests).size,1,'Local capture inventory must not influence initial request, including hashes and instructions');
  for(const design of designs){
    assert.deepEqual(design.blocks.map(block=>block.equipmentId),['marshall-jcm800','marshall-1960a']);
    assert.ok(design.blocks.every(block=>block.resourceId===undefined));
  }
}));

test('same Back in Black design adapts to exact installed HeadRush JCM800 and GP150 NAM8 without cabinet',()=>withProvider(async()=>{
  const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const reference=musicalDesign(),headrush=headrushEquipment(),valeton=valetonGenerationEquipment(pack.template,pack.donors);
  const allEquipment=[...REFERENCE_CATALOG,...localDeviceEquipment(),...headrush];
  const absent:ToneResource={...otherCapture,id:'fixture:uninstalled',bindings:[]};
  for(const target of ['headrush','valeton'] as const){
    const catalogue=target==='headrush'?headrush:valeton;
    const nativeId=target==='headrush'?'headrush:Neural Amp Modeler':'valeton:3:268435463';
    const model=catalogue.find(item=>item.id===nativeId)!;assert.ok(model);
    const block={...makeBlock(model),resourceId:jcm800.id};
    if(target==='headrush')block.settings.Doubling=false;
    const draft:Rig=target==='valeton'?{...reference,native:decodeValetonPrst(pack.template).native}:reference;
    globalThis.fetch=(async(_url,options)=>{
      const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
      assert.equal(prompt.target,target);assert.equal(prompt.resourcePolicy.installedOnly,true);
      assert.deepEqual(prompt.resources.map((item:{id:string;name:string})=>({id:item.id,name:item.name})),[{id:'NAM_001',name:jcm800.name}]);
      assert.deepEqual(prompt.resourcePolicy.ampCandidateIds,['NAM_001']);
      assert.ok(prompt.excludedResources.some((item:{id:string;name:string})=>item.id==='NAM_002'&&item.name===absent.name));
      assert.equal(prompt.rig.description,reference.description);
      return response({...reference,name:target==='valeton'?'BIBNAM8':'Back in Black NAM',blocks:[{...block,resourceId:'NAM_001'}]});
    }) as typeof fetch;
    const adapted=await generateRig({description:'Adapter cette conception Back in Black avec les captures installées pertinentes.',kind:'song',target,rig:draft},
      [jcm800,absent],allEquipment,[],undefined,target==='valeton'?pack.donors:[]);
    assert.equal(adapted.blocks.length,1);assert.equal(adapted.blocks[0].resourceId,jcm800.id);assert.equal(adapted.blocks[0].enabled,true);
    if(target==='headrush'){
      const binding=headrushBinding(adapted,[jcm800]) as {blocks:Array<{module:string;files:Record<string,string>;params:Record<string,unknown>}>};
      assert.equal(binding.blocks.length,1);assert.equal(binding.blocks[0].module,'Neural Amp Modeler');
      assert.deepEqual(Object.values(binding.blocks[0].files),[exactPath]);assert.equal(binding.blocks[0].params.Doubling,false);
    }else{
      const source=Buffer.from(pack.template),donors=pack.donors.map(item=>Buffer.from(item.dataBase64,'base64'));
      const bytes=composeValetonPrst(adapted,pack.template,{resources:[jcm800],name:'BIBNAM8',slot:105},donors);
      validatePrst(bytes);assert.equal(bytes.readUInt16LE(4),105);
      assert.equal(bytes.readUInt32LE(132+68*3+4),0x10000007,'NAM slot 8 maps to zero-based native UID');
      const decoded=decodeValetonPrst(bytes),active=decoded.blocks.filter(item=>item.enabled);
      assert.deepEqual(active.map(item=>item.equipmentId),[nativeId]);assert.deepEqual(pack.template,source);
    }
  }
}));

test('initial design refuses NAM selection in block alternatives even if resource is installed',()=>withProvider(async()=>{
  const candidate=withDecisions(musicalDesign());
  const malicious={...candidate,blockDecisions:candidate.blocks.map((_block,index)=>({blockIndex:index,
    reason:'Conception musicale physique.',alternatives:index===0?[{equipmentId:'nam-player',resourceId:jcm800.id,
      reason:'Tentative de réintroduire un fichier installé dans la conception indépendante.'}]:[],
    noAlternativeReason:'Pas d’autre référence physique retenue dans cette fixture.'}))};
  globalThis.fetch=(async()=>response(malicious)) as typeof fetch;
  await assert.rejects(generateRig({description,kind:'song',target:'reference'},[jcm800],REFERENCE_CATALOG),/Alternative|ressource|NAM|capture/i);
}));

test('reference regeneration ignores removed legacy capture before input validation and retains local PRST source',()=>withProvider(async()=>{
  const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const source:Rig={...musicalDesign(),native:decodeValetonPrst(pack.template).native,
    notes:'Private installation instructions for old JCM800 capture.',
    blocks:[{...makeBlock(REFERENCE_CATALOG.find(model=>model.id==='nam-player')!),resourceId:jcm800.id}]};
  const requests:string[]=[];
  globalThis.fetch=(async(_url,options)=>{
    const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
    requests.push(JSON.stringify(request));
    assert.deepEqual(prompt.rig.blocks,[]);assert.equal(prompt.rig.notes,'');
    assert.equal(prompt.rig.description,source.description);
    assert.ok(!JSON.stringify(request).includes(jcm800.id));
    assert.ok(!JSON.stringify(request).includes('Private installation instructions'));
    return response(musicalDesign());
  }) as typeof fetch;
  for(const inventory of [[jcm800],[]]){
    const result=await generateRig({description,kind:'song',target:'reference',rig:source},inventory,REFERENCE_CATALOG);
    assert.deepEqual(result.native,source.native);assert.ok(result.blocks.every(block=>!block.resourceId));
  }
  assert.equal(new Set(requests).size,1);
}));

test('musical design omits tuner choices and legacy tuner blocks but keeps pitch effects',()=>withProvider(async()=>{
  const tuner=REFERENCE_CATALOG.find(model=>model.id==='boss-tu3')!;
  const pitch:Equipment={id:'fixture-drop-tune',name:'Drop Tune',manufacturer:'Fixture',category:'Pitch',
    description:'Pitch transposition effect for down-tuned sounds.',targets:[],parameters:[{key:'semitones',label:'Semitones',default:-2,min:-12,max:12}]};
  const catalogue=[...REFERENCE_CATALOG,pitch];
  const pitchBlock={...makeBlock(pitch),name:'Accordage bas avec Drop Tune'};
  const source={...musicalDesign(),blocks:[makeBlock(tuner),pitchBlock,...musicalDesign().blocks]};
  globalThis.fetch=(async(_url,options)=>{
    const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
    assert.ok(!prompt.equipment.some((model:Equipment)=>model.id===tuner.id));
    assert.ok(prompt.equipment.some((model:Equipment)=>model.id===pitch.id));
    assert.ok(!prompt.rig.blocks.some((block:{equipmentId:string})=>block.equipmentId===tuner.id));
    assert.ok(prompt.rig.blocks.some((block:{equipmentId:string})=>block.equipmentId===pitch.id));
    return response({...musicalDesign(),blocks:[pitchBlock,...musicalDesign().blocks]});
  }) as typeof fetch;
  const result=await generateRig({description,kind:'song',target:'reference',rig:source},[],catalogue);
  assert.deepEqual(result.blocks.map(block=>block.equipmentId),[pitch.id,'marshall-jcm800','marshall-1960a']);
  assert.equal(source.blocks[0].equipmentId,tuner.id,'Reading a legacy rig must not mutate the saved original');
}));

test('musical design rejects a hallucinated tuner even though legacy catalogue retains it',()=>withProvider(async()=>{
  const tuner=REFERENCE_CATALOG.find(model=>model.id==='boss-tu3')!;
  globalThis.fetch=(async()=>response({...musicalDesign(),blocks:[makeBlock(tuner),...musicalDesign().blocks]})) as typeof fetch;
  await assert.rejects(generateRig({description,kind:'song',target:'reference'},[],REFERENCE_CATALOG),/absent du catalogue/);
}));
