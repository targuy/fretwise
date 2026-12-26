import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppSettings, Block, Equipment, Rig, Target, ToneResource } from '../src/domain.js';
import { makeBlock, newRig } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { assertAdaptationVariant, equipmentResourceKind } from '../src/resource-policy.js';
import { configureAISettings, configureGenerationTracing, generateRigVariants } from '../electron/ai.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { Store, validateRig } from '../electron/store.js';
import { headrushEquipment, prepareHeadrushBinding } from '../electron/headrush.js';
import { composeValetonPrst, decodeValetonPrst, exportDevice, localDeviceEquipment, valetonGenerationEquipment, validatePrst } from '../electron/devices.js';
import { configureHeadrushRuntime } from '../electron/headrush-runtime.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { withDecisions } from './ai-fixtures.js';

const capture:ToneResource={id:'tone3000:999998',name:'Marshall Jcm800 + V30 1960',kind:'nam',role:'amp_cab',description:'Marshall JCM800 crunch et baffle V30 1960 inclus.',url:'https://www.tone3000.com/tones/999998',retrievedAt:'2026-10-24T00:00:00Z',metadata:{gearType:'amp_cab'},bindings:[
  {target:'headrush',fileName:'Neural Amp Modeler/User/Marshall Jcm800 + V30 1960 - Jcm800.nam',confirmed:true},
  {target:'valeton',slot:8,confirmed:true},
]};
const sourceRig=():Rig=>({...newRig(),name:'Back in Black',description:'AC/DC : crunch Marshall JCM800, baffle Marshall 4x12, attaque sèche.',kind:'song',blocks:['marshall-jcm800','marshall-1960a'].map(id=>makeBlock(REFERENCE_CATALOG.find(item=>item.id===id)!))});
const settings:AppSettings={language:'fr',ownedDevices:['headrush','valeton','tone3000'],revision:0,ai:{provider:'openai',openaiModel:'synthetic-test-model',anthropicModel:'unused',webSearch:false}};
const response=(value:unknown)=>new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(value))}]}]}));
async function provider(run:(traces:GenerationTrace[])=>Promise<void>):Promise<void>{
  const previous=globalThis.fetch,traces:GenerationTrace[]=[];
  configureAISettings({settings:()=>settings,key:()=> 'fixture-variant-secret'});
  configureGenerationTracing(async trace=>{traces.push(trace);});
  try{await run(traces);}finally{globalThis.fetch=previous;configureGenerationTracing(undefined);configureAISettings(undefined);}
}

function headrushInternal(catalogue:Equipment[]):Block[]{
  const cab=catalogue.find(item=>item.id==='headrush:Cab')!;
  return [
    {...makeBlock(catalogue.find(item=>item.id==='headrush:Amp')!),settings:{Type:'82 Lead 800 100W',Doubling:false,GainA:45}},
    {...makeBlock(cab),settings:{CabType:cab.parameters.find(item=>item.key==='CabType')!.options!.find(value=>/4x12/.test(value))!,MicType:cab.parameters.find(item=>item.key==='MicType')!.options![0],Doubling:false}},
  ];
}

test('Back in Black produces editable internal and AMP+CAB NAM variants for both devices, survives reopen and preserves source',()=>provider(async traces=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-variants-')),pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const headrush=headrushEquipment(),valeton=valetonGenerationEquipment(pack.template,pack.donors),catalogue=[...REFERENCE_CATALOG,...localDeviceEquipment(),...headrush];
  const store=new Store(join(directory,'library.sqlite'),catalogue);
  try{
    await store.initialize();store.saveResource(capture);
    const source=store.saveRig({...sourceRig(),native:decodeValetonPrst(pack.template).native}),before=structuredClone(source);
    const saved:Rig[]=[];
    for(const target of ['headrush','valeton'] as const){
      const internal=target==='headrush'?headrushInternal(headrush):['UK 800','UK Vintage 4x12'].map(name=>makeBlock(valeton.find(item=>item.name.endsWith(`· ${name}`))!));
      const nam={...makeBlock((target==='headrush'?headrush:valeton).find(item=>item.id===(target==='headrush'?'headrush:Neural Amp Modeler':'valeton:3:268435463'))!),resourceId:capture.id};
      if(target==='headrush')nam.settings={Doubling:false};
      globalThis.fetch=(async(_url,options)=>{
        const payload=JSON.parse(String(options?.body)),context=JSON.parse(payload.input[0].content),variant=context.variant;
        assert.equal(context.rig.description,source.description);
        if(variant==='internal'){
          assert.deepEqual(context.resources,[]);assert.deepEqual(context.resourcePolicy.ampCandidateIds,[]);
          assert.ok(context.equipment.every((item:Equipment)=>!equipmentResourceKind(item)));
          assert.match(payload.instructions,/modèles internes|Modèles internes/);
        }else {
          assert.deepEqual(context.resources.map((item:{id:string;name:string})=>({id:item.id,name:item.name})),[{id:'NAM_001',name:capture.name}]);
          assert.deepEqual(context.resourcePolicy.ampCandidateIds,['NAM_001']);
        }
        return response({...source,name:variant==='internal'?'BIBINT':'BIBNAM',blocks:variant==='internal'?internal:[{...nam,resourceId:'NAM_001'}]});
      }) as typeof fetch;
      const results=await generateRigVariants({description:source.description,kind:'song',rig:source,target},store.listResources(),catalogue,[],undefined,pack.donors,
        async rig=>{
          if(target==='headrush')prepareHeadrushBinding(rig,store.listResources());
          else{
            const bytes=composeValetonPrst(rig,pack.template,{resources:store.listResources(),name:rig.name,slot:105},pack.donors.map(item=>Buffer.from(item.dataBase64,'base64')));
            validatePrst(bytes);
            const active=decodeValetonPrst(bytes).blocks.filter(item=>item.enabled);
            if(rig.adaptation?.variant==='nam')assert.deepEqual(active.map(item=>item.equipmentId),['valeton:3:268435463']);
            else assert.deepEqual(active.map(item=>item.equipmentId),internal.map(item=>item.equipmentId));
          }
        },rig=>store.saveRig(rig));
      assert.deepEqual(results.unavailable,[]);assert.deepEqual(results.rigs.map(rig=>rig.adaptation?.variant),['internal','nam']);
      assert.equal(results.rigs[1].blocks[0].resourceId,capture.id,'Stored rig resolves alias back to exact capture identity');
      for(const rig of results.rigs){assert.notEqual(rig.id,source.id);assert.equal(rig.adaptation?.sourceRigId,source.id);assert.equal(rig.adaptation?.sourceRevision,source.revision);assert.equal(rig.revision,1);assert.ok(rig.generationTrace);}
      saved.push(...results.rigs);
      store.setPreferredRig(results.rigs[0].id);const family=store.setPreferredRig(results.rigs[1].id);
      assert.deepEqual(family.filter(rig=>rig.adaptation?.preferred).map(rig=>rig.id),[results.rigs[1].id]);
    }
    assert.deepEqual(source,before);assert.deepEqual(store.listRigs().find(rig=>rig.id===source.id),before);
    assert.equal(new Set(saved.map(rig=>rig.id)).size,4);
    const internalTrace=traces.find(trace=>trace.variant==='internal')!;
    assert.equal(internalTrace.snapshots.resources.length,0);assert.equal(internalTrace.manifest.resources.length,0);
    const edited=store.listRigs().find(rig=>rig.id===saved[1].id)!;
    edited.blocks[0].enabled=false;store.saveRig(edited);
    store.close();await store.initialize();
    assert.equal(store.listRigs().find(rig=>rig.id===edited.id)!.blocks[0].enabled,false);
    assert.equal(store.listRigs().filter(rig=>rig.adaptation?.preferred).length,2);
  }finally{store.close();rmSync(directory,{recursive:true,force:true});}
}));

test('missing installed NAM is reported per variant and does not erase the successful internal version',()=>provider(async()=>{
  const catalogue=[...REFERENCE_CATALOG,...headrushEquipment()],source=sourceRig();let calls=0,saves=0;
  globalThis.fetch=(async()=>{calls++;return response({...source,blocks:headrushInternal(catalogue)});}) as typeof fetch;
  const result=await generateRigVariants({description:source.description,kind:'song',rig:source,target:'headrush'},[],catalogue,[],undefined,[],undefined,rig=>{saves++;return rig;});
  assert.equal(calls,1);assert.equal(saves,1);assert.equal(result.rigs[0].adaptation?.variant,'internal');
  assert.equal(result.unavailable[0].variant,'nam');assert.match(result.unavailable[0].error,/aucune capture/);
}));

test('provider cannot label NAM as internal or silently substitute a native amp for unavailable NAM',()=>provider(async traces=>{
  const catalogue=[...REFERENCE_CATALOG,...headrushEquipment()],source=sourceRig();let saves=0;
  globalThis.fetch=(async(_url,options)=>{
    const request=JSON.parse(String(options?.body)),context=JSON.parse(request.input[0].content);
    const blocks=context.variant==='internal'?[{...makeBlock(catalogue.find(item=>item.id==='headrush:Neural Amp Modeler')!),resourceId:capture.id}]:headrushInternal(catalogue);
    return response({...source,blocks});
  }) as typeof fetch;
  const result=await generateRigVariants({description:source.description,kind:'song',rig:source,target:'headrush'},[capture],catalogue,[],undefined,[],undefined,rig=>{saves++;return rig;});
  assert.equal(saves,0);assert.deepEqual(result.rigs,[]);assert.deepEqual(result.unavailable.map(item=>item.variant),['internal','nam']);
  assert.equal(traces.length,2);assert.ok(traces.every(trace=>trace.status==='rejected'));
}));

test('variant validation rejects disguised internal or incomplete NAM chains and unknown capture roles',()=>{
  const catalogue=headrushEquipment(),internal={blocks:headrushInternal(catalogue)};
  const nam={blocks:[{...makeBlock(catalogue.find(item=>item.id==='headrush:Neural Amp Modeler')!),resourceId:capture.id}]};
  assert.throws(()=>assertAdaptationVariant(nam,'internal',[capture],catalogue,'headrush'),/internes/);
  assert.throws(()=>assertAdaptationVariant(internal,'nam',[capture],catalogue,'headrush'),/active/);
  assert.throws(()=>assertAdaptationVariant(nam,'nam',[{...capture,role:'unknown'}],catalogue,'headrush'),/qualifiée/);
  assert.throws(()=>assertAdaptationVariant({blocks:[...nam.blocks,internal.blocks[1]]},'nam',[capture],catalogue,'headrush'),/second baffle/);
  assert.throws(()=>validateRig({...sourceRig(),adaptation:{sourceRigId:'source',sourceName:'Source',sourceRevision:1,target:'headrush',adaptedAt:new Date().toISOString(),variant:'source'}},REFERENCE_CATALOG,[]),/incompatible/);
});

test('TONE3000 variant keeps source block identities, order and capture settings editable without creating a second variant',()=>provider(async()=>{
  const equipment:Equipment={id:'tone3000:nam',name:'NAM',category:'NAM',description:'Embedded source',manufacturer:'TONE3000',targets:['tone3000'],parameters:[{key:'outputGain',label:'Output',default:0,min:-60,max:12}]};
  const source:Rig={...sourceRig(),blocks:[{...makeBlock(equipment),id:'embedded-source-block',settings:{outputGain:-3}}],toneNative:{profile:'tone3000-preset-v1',sha256:'a'.repeat(64),byteLength:400,fileName:'Source.t3kpreset'}};
  globalThis.fetch=(async()=>response({...source,name:'Back in Black TONE',blocks:[{...source.blocks[0],settings:{outputGain:-5}}]})) as typeof fetch;
  const result=await generateRigVariants({description:source.description,kind:'song',rig:source,target:'tone3000'},[],[equipment],[],source);
  assert.deepEqual(result.unavailable,[]);assert.equal(result.rigs.length,1);assert.equal(result.rigs[0].adaptation?.variant,'source');
  assert.equal(result.rigs[0].blocks[0].id,'embedded-source-block');assert.equal(result.rigs[0].blocks[0].settings.outputGain,-5);
  assert.equal(source.blocks[0].settings.outputGain,-3);
}));

test('native export enforces variant after manual edits while AI exclusion does not disable a manually selected capture',async()=>{
  const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const source=sourceRig(),resources=[{...capture,aiEnabled:false}];
  for(const target of ['headrush','valeton'] as const){
    const catalogue=target==='headrush'?headrushEquipment():valetonGenerationEquipment(pack.template,pack.donors);
    const model=catalogue.find(item=>item.id===(target==='headrush'?'headrush:Neural Amp Modeler':'valeton:3:268435463'))!;
    const rig:Rig={...source,blocks:[{...makeBlock(model),resourceId:capture.id,...(target==='headrush'?{settings:{Doubling:false}}:{})}],
      adaptation:{sourceRigId:'original',sourceName:'Back in Black',sourceRevision:1,target,adaptedAt:new Date().toISOString(),variant:'nam'}};
    const compile=()=>target==='headrush'?prepareHeadrushBinding(rig,resources):composeValetonPrst(rig,pack.template,{resources,name:'BIBNAM8',slot:105},pack.donors.map(item=>Buffer.from(item.dataBase64,'base64')));
    assert.doesNotThrow(compile,'Disabling future AI selection must not disable an explicit manual choice');
    rig.adaptation!.variant='internal';assert.throws(compile,/modèles internes/);
    rig.adaptation!.variant='nam';rig.blocks[0].enabled=false;assert.throws(compile,/active/);
  }
});

test('HeadRush file export uses explicit destination name without mutating library title',async()=>{
  const source={...sourceRig(),blocks:headrushInternal(headrushEquipment())},before=structuredClone(source);
  const connection={host:'127.0.0.1',allowWrite:false,revision:0};
  let request:unknown;
  configureHeadrushRuntime({connection:()=>connection,dataDirectory:'synthetic-variant-test',request:async(action,payload)=>{
    assert.equal(action,'validate');request=payload;return {applicable:true,exportable:true,
      placements:(payload.binding as {blocks:{module:string}[]}).blocks.map((block,index)=>({slot:index+1,module:block.module})),
      steps:[{kind:'routing',path:'/Evil/Engine/Patch/Chain',method:null,payload:{Routing:0}}]};
  }});
  try{
    const result=await exportDevice(source,'headrush',{name:'#RS BIB Internal'});
    assert.equal((request as {binding:{rig:{name:string}}}).binding.rig.name,'#RS BIB Internal');
    assert.ok(result.fileName!.startsWith('_RS_BIB_Internal'));assert.deepEqual(source,before);
  }finally{configureHeadrushRuntime({connection:()=>connection,dataDirectory:'synthetic-variant-test',request:async()=>{throw new Error('Unexpected native call outside export test.');}});}
});
