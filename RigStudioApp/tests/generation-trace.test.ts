import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureAISettings,configureGenerationTracing,generateRig } from '../electron/ai.js';
import { GenerationTraceVault,rigGenerationHash,validateBlockDecisions,type GenerationTrace } from '../electron/generation-trace.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock,newRig } from '../src/domain.js';
import { withDecisions } from './ai-fixtures.js';
import { headrushEquipment } from '../electron/headrush.js';

test('generation archive persists exact context, response, selections and edit-sensitive fingerprint without credentials',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-trace-')),vault=new GenerationTraceVault(directory),fetchBefore=globalThis.fetch;
  const key='synthetic-trace-key-never-persist';let saved:GenerationTrace|undefined;
  configureAISettings({settings:()=>({revision:0,language:'fr',ownedDevices:[],ai:{provider:'openai',openaiModel:'fixture',anthropicModel:'fixture',webSearch:false}}),key:()=>key});
  configureGenerationTracing(async trace=>{saved=trace;await vault.save(trace);},{required:true});
  try{
    const block=makeBlock(REFERENCE_CATALOG.find(item=>item.id==='marshall-jcm800')!);
    const candidate=withDecisions({...newRig(),name:'Trace',description:'Musical fixture',blocks:[block]});
    const body=JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(candidate)}]}]});
    globalThis.fetch=(async()=>new Response(body)) as typeof fetch;
    const result=await generateRig({description:'Clean sound',kind:'sound'},[],REFERENCE_CATALOG);
    assert.ok(result.generationTrace);assert.equal(result.generationTrace.rigSha256,rigGenerationHash(result));
    const loaded=await vault.read(result.generationTrace.id);assert.equal(loaded.response.raw,body);assert.equal(loaded.request.prompt,JSON.parse(JSON.stringify(loaded.request.payload)).input[0].content);
    assert.equal(loaded.selection.blockDecisions.length,1);assert.equal(loaded.status,'accepted');
    assert.deepEqual(loaded.validation,{schema:true,native:false});
    assert.notEqual(rigGenerationHash({...result,blocks:[{...result.blocks[0],settings:{...result.blocks[0].settings,master:7}}]}),result.generationTrace.rigSha256);
    assert.ok(!(await readFile(join(directory,`${loaded.id}.json`),'utf8')).includes(key));
    await assert.rejects(vault.save(loaded),/EEXIST/);await assert.rejects(vault.read('../outside'),/Identifiant/);
    assert.equal(await readFile(join(directory,`${loaded.id}.json`),'utf8'),JSON.stringify(loaded));
    await assert.rejects(generateRig({description:'Native compilation fails',kind:'sound'},[],REFERENCE_CATALOG,[],undefined,[],async()=>{throw new Error('Native slot unavailable fixture');}),/Native slot unavailable fixture/);
    assert.equal(saved!.status,'rejected');assert.deepEqual(saved!.errors,['Native slot unavailable fixture']);assert.equal(saved!.response.raw,body);
    const compiled=await generateRig({description:'Native compilation passes',kind:'sound'},[],REFERENCE_CATALOG,[],undefined,[],async()=>{});
    assert.ok(compiled.generationTrace);assert.deepEqual(saved!.validation,{schema:true,native:false});
    // A provider answer rejected by musical validation remains auditable, not silently discarded.
    globalThis.fetch=(async()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"blocks":[]}'}]}]}))) as typeof fetch;
    await assert.rejects(generateRig({description:'Bad response',kind:'sound'},[],REFERENCE_CATALOG),/sans chaîne/);
    assert.equal(saved!.status,'rejected');assert.match(saved!.response.raw,/blocks/);assert.equal(saved!.selection.blocks.length,0);
    // Even an echoed credential is redacted from the rejected response archive.
    globalThis.fetch=(async()=>new Response(JSON.stringify({status:'completed',output:[],echo:key}))) as typeof fetch;
    await assert.rejects(generateRig({description:'Bad response',kind:'sound'},[],REFERENCE_CATALOG),/refusée/);
    assert.equal(saved!.response.redacted,true);assert.ok(!JSON.stringify(saved).includes(key));
    const misleading=withDecisions({...newRig(),name:'Back In Black',blocks:[{id:'test-block',equipmentId:'headrush:Amp',name:'Marshall Plexi',enabled:true,settings:{Bass:50}}]});
    globalThis.fetch=(async()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(misleading)}]}]}))) as typeof fetch;
    await assert.rejects(generateRig({description:'Back In Black',kind:'song',target:'headrush'},[],headrushEquipment()),/choisir explicitement/);
    assert.equal(saved!.status,'rejected');assert.match(saved!.response.raw,/Marshall Plexi/);
    assert.ok(saved!.manifest.excludedEquipment!.some(item=>item.equipmentId==='headrush:Amp Clone'));
    assert.ok(!saved!.manifest.equipmentIds.includes('headrush:Amp Clone'));
  }finally{globalThis.fetch=fetchBefore;configureAISettings(undefined);configureGenerationTracing(undefined);await rm(directory,{recursive:true,force:true});}
});

test('large local snapshots fail before paid request even when excluded context is compact',async()=>{
  const fetchBefore=globalThis.fetch;let calls=0;
  configureAISettings({settings:()=>({revision:0,language:'fr',ownedDevices:[],ai:{provider:'openai',openaiModel:'fixture',anthropicModel:'fixture',webSearch:false}}),key:()=>'synthetic-budget-key'});
  globalThis.fetch=(async()=>{calls++;throw new Error('Must not fetch');}) as typeof fetch;
  try{
    const resources=Array.from({length:1000},(_,index)=>({id:`long-${index}`,name:`Unknown ${index}`,description:'x'.repeat(18000),kind:'nam' as const,role:'unknown' as const,url:'',retrievedAt:'2026-10-23T12:00:00.000Z',bindings:[],metadata:{}}));
    await assert.rejects(generateRig({description:'Back In Black',kind:'song',target:'headrush'},resources,headrushEquipment()),/traçabilité IA trop volumineux/);
    assert.equal(calls,0);
  }finally{globalThis.fetch=fetchBefore;configureAISettings(undefined);}
});

test('native alternatives require exact selectors and installed resource identity',()=>{
  const equipment=headrushEquipment(),amp=equipment.find(item=>item.id==='headrush:Amp')!;
  const rig={...newRig(),blocks:[{...makeBlock(amp),settings:{Type:amp.parameters.find(parameter=>parameter.key==='Type')!.options![0],Doubling:false}}]};
  const decision=(alternative:Record<string,unknown>)=>[{blockIndex:0,reason:'This amplifier preserves the requested dry British crunch.',alternatives:[{reason:'Different attack would be less suitable for the song.',...alternative}]}];
  assert.throws(()=>validateBlockDecisions(decision({equipmentId:'headrush:Amp 2'}),rig,equipment,[],'headrush'),/choisir explicitement/);
  assert.throws(()=>validateBlockDecisions(decision({equipmentId:'headrush:Neural Amp Modeler',settings:{Doubling:false}}),rig,equipment,[],'headrush'),/ressource/);
  assert.throws(()=>validateBlockDecisions(decision({equipmentId:'headrush:Neural Amp Modeler',settings:{Doubling:false},resourceId:'invented'}),rig,equipment,[],'headrush'),/éligible/);
  assert.equal(validateBlockDecisions(decision({equipmentId:'headrush:Amp 2',settings:rig.blocks[0].settings}),rig,equipment,[],'headrush')[0].alternatives.length,0);
  const anotherType=amp.parameters.find(parameter=>parameter.key==='Type')!.options![1];
  assert.equal(validateBlockDecisions(decision({equipmentId:'headrush:Amp 2',settings:{...rig.blocks[0].settings,Type:anotherType}}),rig,equipment,[],'headrush')[0].alternatives.length,1);
});

test('alternative captures keep their effective amp or cabinet role and duplicate file readers are not new sounds',()=>{
  const equipment=headrushEquipment(),amp=equipment.find(item=>item.id==='headrush:Amp')!;
  const rig={...newRig(),blocks:[{...makeBlock(amp),settings:{Type:amp.parameters.find(parameter=>parameter.key==='Type')!.options![0],Doubling:false}}]};
  const capture={id:'cab-nam',name:'Cabinet capture',kind:'nam' as const,role:'cab' as const,description:'Known cabinet capture',url:'',retrievedAt:'2026-10-23T12:00:00.000Z',metadata:{},bindings:[{target:'headrush' as const,confirmed:true,fileName:'Neural Amp Modeler/User/cab.nam'}]};
  const alt={equipmentId:'headrush:Neural Amp Modeler',settings:{Doubling:false},resourceId:capture.id,reason:'This installed capture offers a different musical response.'};
  const decision={blockIndex:0,reason:'The chosen amp keeps a dry and articulate British crunch.',alternatives:[alt]};
  assert.match(validateBlockDecisions([decision],rig,equipment,[capture],'headrush')[0].noAlternativeReason!,/rôle incompatible/);
  const ampCapture={...capture,id:'amp-nam',role:'amp' as const};
  assert.equal(validateBlockDecisions([{...decision,alternatives:[{...alt,resourceId:ampCapture.id}]}],rig,equipment,[ampCapture],'headrush')[0].alternatives.length,1);
  const selectedCaptureRig={...rig,blocks:[{...rig.blocks[0],equipmentId:alt.equipmentId,settings:alt.settings,resourceId:capture.id}]};
  assert.equal(validateBlockDecisions([{...decision,alternatives:[{equipmentId:amp.id,settings:rig.blocks[0].settings,reason:alt.reason}]}],selectedCaptureRig,equipment,[capture],'headrush')[0].alternatives.length,0);
  const duplicate={...capture,id:'duplicate-cab-record'};
  assert.equal(validateBlockDecisions([{...decision,alternatives:[{...alt,equipmentId:'headrush:Neural Amp Modeler 2',resourceId:duplicate.id}]}],selectedCaptureRig,equipment,[capture,duplicate],'headrush')[0].alternatives.length,0);
});

test('structured decisions reject missing blocks and unknown alternatives while disclosing identical comparisons and dropped alternative settings',()=>{
  const selected=REFERENCE_CATALOG.find(item=>item.id==='marshall-jcm800')!,rig={...newRig(),blocks:[makeBlock(selected)]};
  const other=REFERENCE_CATALOG.find(item=>item.id!==selected.id&&item.category===selected.category)!;
  const decision={blockIndex:0,reason:'This amp retains the required dry British attack.',alternatives:[{equipmentId:other.id,reason:'The cleaner response is less suitable for this requested crunch.'}]};
  assert.equal(validateBlockDecisions([decision],rig,REFERENCE_CATALOG,[],'reference')[0].alternatives[0].equipmentId,other.id);
  assert.throws(()=>validateBlockDecisions(undefined,rig,REFERENCE_CATALOG,[],'reference'),/chaque bloc/);
  assert.throws(()=>validateBlockDecisions([{...decision,alternatives:[{...decision.alternatives[0],equipmentId:'invented'}]}],rig,REFERENCE_CATALOG,[],'reference'),/absente/);
  assert.equal(validateBlockDecisions([{...decision,alternatives:[{...decision.alternatives[0],equipmentId:selected.id}]}],rig,REFERENCE_CATALOG,[],'reference')[0].alternatives.length,0);
  const original=structuredClone(rig);
  const redundant={...decision.alternatives[0],equipmentId:selected.id};
  const cleaned=validateBlockDecisions([{...decision,alternatives:[redundant]}],rig,REFERENCE_CATALOG,[],'reference')[0];
  assert.match(cleaned.noAlternativeReason!,/aucune alternative distincte validée dans cette réponse/);
  assert.match(cleaned.reason,/identique.*écartée/);
  assert.deepEqual(rig,original);
  const mixed=validateBlockDecisions([{...decision,alternatives:[redundant,...decision.alternatives]}],rig,REFERENCE_CATALOG,[],'reference')[0];
  assert.equal(mixed.alternatives.length,1);assert.equal(mixed.alternatives[0].equipmentId,other.id);
  assert.equal(mixed.noAlternativeReason,undefined);
  // Real Claude slips: a sibling model's key and a label for a numeric knob. The valid
  // setting survives; the two others are dropped and disclosed, and the rig is not rejected.
  const [kept,labelled]=other.parameters.filter(parameter=>typeof parameter.default==='number');
  const partial=validateBlockDecisions([{...decision,alternatives:[{...decision.alternatives[0],
    settings:{invented:42,[kept.key]:kept.default,[labelled.key]:'Low'}}]}],rig,REFERENCE_CATALOG,[],'reference')[0];
  assert.equal(partial.alternatives.length,1);
  assert.deepEqual(partial.alternatives[0].settings,{[kept.key]:kept.default});
  assert.match(partial.reason,/2 réglage\(s\) d’alternative hors catalogue écarté\(s\)/);
});
