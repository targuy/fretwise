import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store, validateRig } from '../electron/store.js';
import { GenerationTraceVault, generationTraceSummary, rigGenerationHash, type GenerationTrace } from '../electron/generation-trace.js';
import { reviewGeneration } from '../electron/generation-review.js';
import { buildAIContext, generationContextSnapshots } from '../electron/ai-context.js';
import { headrushEquipment } from '../electron/headrush.js';
import type { Equipment, Rig } from '../src/domain.js';

const equipment:Equipment[]=[{id:'test-amp',name:'Test amp',manufacturer:'Test',category:'Amplificateur',targets:[],description:'Reference',parameters:[{key:'gain',label:'Gain',default:5,min:0,max:10}]}];
const now='2026-10-23T22:00:00.000Z';
const rig=():Rig=>({id:randomUUID(),name:'Back in Black',kind:'song',description:'British crunch',tags:['AC/DC'],notes:'For listening qualification.',revision:0,createdAt:now,updatedAt:now,
  blocks:[{id:randomUUID(),name:'Crunch',equipmentId:'test-amp',enabled:true,settings:{gain:6}}]});
function traceFor(value:Rig):GenerationTrace {
  const context=buildAIContext({description:value.description,kind:value.kind,target:'reference',language:'en',equipment,resources:[]});
  return {schemaVersion:'rigstudio.generation.v1',id:randomUUID(),createdAt:now,provider:'openai',model:'fixture',target:'reference',status:'accepted',rigId:value.id,rigSha256:rigGenerationHash(value),
    request:{instructions:'fixture',prompt:context.prompt,payload:{}},response:{raw:'{}',sources:[]},manifest:context.manifest,snapshots:generationContextSnapshots(equipment,[]),
    selection:{blocks:value.blocks,resourceDecisions:[],blockDecisions:[{blockIndex:0,reason:'Crunch selected to preserve an articulate British rhythm sound.',alternatives:[],noAlternativeReason:'This isolated fixture contains one amplifier only.'}]}};
}

test('generation evidence survives save/reopen; later edits are reported without rewriting history',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-trace-integration-'));
  const path=join(directory,'library.sqlite');
  let store=new Store(path,equipment);
  try {
    const original=rig(),trace=traceFor(original),vault=new GenerationTraceVault(join(directory,'traces'));
    await vault.save(trace);
    await store.initialize();
    const saved=store.saveRig({...original,generationTrace:generationTraceSummary(trace)});
    assert.equal(reviewGeneration(await vault.read(trace.id),saved).matchesCurrentRig,true);
    store.close();store=new Store(path,equipment);await store.initialize();
    const restored=store.listRigs()[0];
    assert.deepEqual(restored.generationTrace,saved.generationTrace);
    const edited={...restored,blocks:restored.blocks.map(block=>({...block,settings:{gain:4}}))};
    const review=reviewGeneration(await vault.read(trace.id),edited);
    assert.equal(review.matchesCurrentRig,false);
    assert.match(review.blocks[0].reason,/British rhythm/);
    assert.equal((await vault.read(trace.id)).selection.blocks[0].settings.gain,6);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});

test('rig imports reject forged trace paths and malformed fingerprints',()=>{
  const value=rig(),trace=generationTraceSummary(traceFor(value));
  assert.throws(()=>validateRig({...value,generationTrace:{...trace,id:'../../settings'}},equipment,[]),/Trace/);
  assert.throws(()=>validateRig({...value,generationTrace:{...trace,rigSha256:'invalid'}},equipment,[]),/Trace/);
  assert.throws(()=>validateRig({...value,generationTrace:{...trace,prompt:'injected'}},equipment,[]),/Trace/);
});

test('choice review identifies both active native models, without presenting inactive secondary settings',()=>{
  const value=rig();
  value.blocks[0]={...value.blocks[0],equipmentId:'headrush:Amp',settings:{Doubling:true,Type:'67 Plexiglas Vari',Type2:'82 Lead 800 100W',DoubleMode:'Mono'}};
  const trace=traceFor(value);
  trace.snapshots.catalogue=headrushEquipment();
  const doubled=reviewGeneration(trace,value).blocks[0].model;
  assert.match(doubled,/67 Plexiglas Vari/);
  assert.match(doubled,/82 Lead 800 100W/);
  trace.selection.blocks[0].settings.Doubling=false;
  const single=reviewGeneration(trace,value).blocks[0].model;
  assert.match(single,/67 Plexiglas Vari/);
  assert.doesNotMatch(single,/82 Lead 800 100W/);
});
