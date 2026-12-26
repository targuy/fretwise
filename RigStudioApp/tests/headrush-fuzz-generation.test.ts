import test from 'node:test';
import assert from 'node:assert/strict';
import { configureAISettings, configureGenerationTracing, generateRig } from '../electron/ai.js';
import { assertGeneratedHeadRushParameterKeys, headrushEquipment, headrushGenerationEquipment, prepareHeadrushBinding } from '../electron/headrush.js';
import { packEquipment } from '../electron/ai-context.js';
import { validateRig } from '../electron/store.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { newRig, type Setting } from '../src/domain.js';
import { withDecisions } from './ai-fixtures.js';

const equipment=headrushEquipment();
const candidate=(settings:Record<string,Setting>)=>withDecisions({name:'Satisfaction',description:'Dry sixties fuzz riff',tags:['fuzz'],notes:'Musical approximation, not an audio measurement.',
  blocks:[{equipmentId:'headrush:Tri Fuzz',name:'Sixties fuzz',enabled:true,settings}]});
const observedInvalid=candidate({Fuzz:52,Distortion:34,Cutoff:68});
const corrected=candidate({Sustain:34,Tone:68,Volume:52});
function response(value:unknown):Response {
  return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]}));
}

test('all six fuzz identities stay readable while only the three originals are offered for generation',()=>{
  const packed=packEquipment(equipment);
  for(const [family,keys] of [['Tri Fuzz',['Volume','Sustain','Tone','In-Bus']],['Round Fuzz',['Volume','Fuzz','In-Bus']],['Oct Fuzz',['Volume','Drive','In-Bus']]] as const) {
    for(const suffix of ['', ' 2']) {
      const id=`headrush:${family}${suffix}`,gear=equipment.find(model=>model.id===id)!;
      assert.equal(headrushGenerationEquipment().some(model=>model.id===id), suffix === '');
      assert.deepEqual(gear.parameters.map(parameter=>parameter.key),keys);
      assert.deepEqual(packed.equipment.find(model=>model.id===id)!.parameterKeys,keys);
      const block={equipmentId:id,name:family,enabled:true,id:'fuzz',settings:Object.fromEntries(gear.parameters.map(parameter=>[parameter.key,parameter.default]))};
      const valid=validateRig({...newRig(),blocks:[block]},equipment,[]);
      assert.doesNotThrow(()=>prepareHeadrushBinding(valid));
    }
  }
  assert.equal(equipment.find(model=>model.id==='headrush:Oct Fuzz')!.parameters.find(parameter=>parameter.key==='Drive')!.label,'Fuzz');
  assert.equal(new Set(['Tri Fuzz','Round Fuzz','Oct Fuzz'].map(name=>equipment.find(model=>model.id===`headrush:${name}`)!.description)).size,3);
});

test('known failed Satisfaction response is rejected without dropping or aliasing its invented settings',()=>{
  const original=structuredClone(observedInvalid);
  assert.throws(()=>assertGeneratedHeadRushParameterKeys(observedInvalid,equipment),/Tri Fuzz:.*Fuzz, Distortion, Cutoff.*Volume, Sustain, Tone, In-Bus/);
  assert.deepEqual(observedInvalid,original);
  const alternative=structuredClone(corrected) as typeof corrected & {blockDecisions:unknown[]};
  alternative.blockDecisions=[{blockIndex:0,reason:'An alternative is compared for its different fuzz character.',alternatives:[{equipmentId:'headrush:Oct Fuzz',settings:{Fuzz:50},reason:'Octave texture has a different musical role.'}]}];
  assert.throws(()=>assertGeneratedHeadRushParameterKeys(alternative,equipment),/Oct Fuzz.*blockDecisions\[0\].alternatives\[0\].*Drive/);
});

test('typed provider errors get exactly one correction without coercion or topology changes',async()=>{
  const originalFetch=globalThis.fetch,traces:GenerationTrace[]=[];
  configureAISettings({settings:()=>({language:'fr',ownedDevices:['headrush'],revision:1,ai:{provider:'openai',openaiModel:'fixture',anthropicModel:'fixture',webSearch:false}}),key:()=> 'synthetic-type-key'});
  configureGenerationTracing(async trace=>{traces.push(trace);},{required:true});
  const bad=withDecisions({name:'Typed drive',description:'Dry British crunch',tags:[],notes:'Proposed controls',blocks:[{equipmentId:'headrush:Glorious Drive',name:'Drive',enabled:true,settings:{Drive:28,Gain:35}}]});
  const good={...bad,blocks:[{...bad.blocks[0],settings:{Drive:28,Gain:false}}]};
  try {
    let calls=0;
    globalThis.fetch=(async(_url,options)=>{
      calls++;if(calls===1)return response(bad);
      const payload=JSON.parse(String(options?.body)),prompt=JSON.parse(payload.input[0].content);
      assert.deepEqual(prompt.parameterCorrection.issues[0].invalidValues,[{key:'Gain',expectedType:'boolean'}]);
      assert.equal(prompt.parameterCorrection.previousCandidate.blocks[0].settings.Gain,35);
      return response(good);
    }) as typeof fetch;
    const rig=await generateRig({description:'British crunch',kind:'sound',target:'headrush',variant:'internal'},[],equipment);
    assert.equal(calls,2);assert.equal(rig.blocks[0].settings.Gain,false);
    assert.deepEqual(traces.map(trace=>trace.status),['rejected','accepted']);
    assert.equal(bad.blocks[0].settings.Gain,35);
    calls=0;globalThis.fetch=(async()=>{calls++;return response(bad);}) as typeof fetch;
    await assert.rejects(generateRig({description:'British crunch',kind:'sound',target:'headrush'},[],equipment),/Gain \(boolean\)/);
    assert.equal(calls,2);
    for(const settings of [{Drive:'28'},{Drive:100000},{Gain:'false'}])
      assert.throws(()=>assertGeneratedHeadRushParameterKeys({...bad,blocks:[{...bad.blocks[0],settings}]},equipment),/Valeurs invalides/);
  }finally{globalThis.fetch=originalFetch;configureAISettings(undefined);configureGenerationTracing(undefined);}
});

test('one corrective provider response produces a valid fuzz and archives rejected plus accepted attempts',async()=>{
  const originalFetch=globalThis.fetch,traces:GenerationTrace[]=[];
  configureAISettings({settings:()=>({language:'fr',ownedDevices:['headrush'],revision:1,ai:{provider:'openai',openaiModel:'fixture',anthropicModel:'fixture',webSearch:false}}),key:()=> 'synthetic-fuzz-key'});
  configureGenerationTracing(async trace=>{traces.push(trace);},{required:true});
  try {
    let calls=0,compiled=0;
    globalThis.fetch=(async(_url,options)=>{
      const body=JSON.parse(String(options?.body)),prompt=JSON.parse(body.input[0].content);calls++;
      if(calls===1){assert.equal(prompt.parameterCorrection,undefined);return response(observedInvalid);}
      assert.equal(prompt.description,'Satisfaction fuzz riff');assert.equal(prompt.parameterCorrection.previousTraceId,traces[0].id);
      assert.deepEqual(prompt.parameterCorrection.previousCandidate,observedInvalid);
      assert.deepEqual(prompt.parameterCorrection.issues[0].allowedKeys,['Volume','Sustain','Tone','In-Bus']);
      assert.equal(body.tools,undefined);
      await assert.rejects(generateRig({description:'Concurrent request',kind:'song',target:'headrush'},[],equipment),/déjà en cours/);
      return response(corrected);
    }) as typeof fetch;
    const result=await generateRig({description:'Satisfaction fuzz riff',kind:'song',target:'headrush',variant:'internal'},[],equipment,[],undefined,[],async rig=>{compiled++;prepareHeadrushBinding(rig);});
    assert.equal(calls,2);assert.equal(compiled,1);assert.deepEqual(result.blocks[0].settings,corrected.blocks[0].settings);
    assert.deepEqual(traces.map(trace=>trace.status),['rejected','accepted']);assert.equal(result.generationTrace!.id,traces[1].id);
    calls=0;compiled=0;traces.length=0;
    globalThis.fetch=(async()=>{calls++;return response(observedInvalid);}) as typeof fetch;
    await assert.rejects(generateRig({description:'Satisfaction fuzz riff',kind:'song',target:'headrush'},[],equipment),/Tri Fuzz:.*Fuzz/);
    assert.equal(calls,2);assert.equal(compiled,0);assert.deepEqual(traces.map(trace=>trace.status),['rejected','rejected']);
    // A syntactically valid second answer may not hide the error by removing,
    // replacing, bypassing, reordering or rebinding the selected fuzz.
    const secondBlock={equipmentId:'headrush:Round Fuzz',name:'Second fuzz',enabled:true,settings:{Fuzz:30}};
    const firstWithTwo={...observedInvalid,blocks:[...observedInvalid.blocks,secondBlock]};
    for(const blocks of [
      [secondBlock],
      [secondBlock,{...corrected.blocks[0],equipmentId:'headrush:Oct Fuzz',settings:{Drive:40}}],
      [{...corrected.blocks[0],enabled:false},secondBlock],
      [secondBlock,corrected.blocks[0]],
      [{...corrected.blocks[0],resourceId:'different-capture'},secondBlock],
    ]) {
      calls=0;compiled=0;
      globalThis.fetch=(async()=>{calls++;return response(calls===1?firstWithTwo:{...corrected,blocks});}) as typeof fetch;
      await assert.rejects(generateRig({description:'Satisfaction',kind:'song',target:'headrush'},[],equipment,[],undefined,[],async()=>{compiled++;}),/Correction HeadRush refusée.*conserver tous les blocs/);
      assert.equal(calls,2);assert.equal(compiled,0);
    }
    for(const status of [401,429,503]) {
      calls=0;globalThis.fetch=(async()=>{calls++;return new Response('{}',{status});}) as typeof fetch;
      await assert.rejects(generateRig({description:'Satisfaction',kind:'song',target:'headrush'},[],equipment));assert.equal(calls,1);
    }
    calls=0;globalThis.fetch=(async()=>{calls++;return response(corrected);}) as typeof fetch;
    await assert.rejects(generateRig({description:'Satisfaction',kind:'song',target:'headrush'},[],equipment,[],undefined,[],async()=>{throw new Error('native failure');}),/native failure/);
    assert.equal(calls,1);
    calls=0;globalThis.fetch=(async()=>{calls++;throw new Error('Network unavailable');}) as typeof fetch;
    await assert.rejects(generateRig({description:'Satisfaction',kind:'song',target:'headrush'},[],equipment),/Connexion IA/);
    assert.equal(calls,1);
    configureGenerationTracing(async()=>{throw new Error('Trace persistence failed');},{required:true});
    calls=0;globalThis.fetch=(async()=>{calls++;return response(observedInvalid);}) as typeof fetch;
    await assert.rejects(generateRig({description:'Satisfaction',kind:'song',target:'headrush'},[],equipment),/Trace persistence failed/);
    assert.equal(calls,1);
  } finally {globalThis.fetch=originalFetch;configureAISettings(undefined);configureGenerationTracing(undefined);}
});
