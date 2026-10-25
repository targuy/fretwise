import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppSettings, Rig, ToneResource } from '../src/domain.js';
import { makeBlock,newRig } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { headrushEquipment,headrushGenerationEquipment } from '../electron/headrush.js';
import { buildAIContext,packEquipment,requiredEquipmentChoices } from '../electron/ai-context.js';
import { configureAISettings,configureGenerationTracing,generateRig,generateRigVariants,supportsExplicitPromptCaching } from '../electron/ai.js';
import { RESEARCH_CACHE_TTL_MS,ResearchCache,type ResearchSubject } from '../electron/research-cache.js';
import { withDecisions } from './ai-fixtures.js';

interface Payload {
  model:string;instructions:string;max_output_tokens:number;tool_choice?:string;tools?:unknown[];
  text?:{format:Record<string,unknown>};
  prompt_cache_options?:{mode:string;ttl:string};
  input:Array<{role:string;content:string|Array<{type:string;text:string;prompt_cache_breakpoint?:{mode:string}}>}>;
}
const native=headrushGenerationEquipment();
const source=():Rig=>({...newRig(),name:'Cost fixture song',description:'British crunch with dry attack',kind:'song',
  blocks:[makeBlock(REFERENCE_CATALOG.find(item=>item.id==='marshall-jcm800')!)]});
const capture:ToneResource={id:'cost-test-nam',name:'British amp and cab',kind:'nam',role:'amp_cab',description:'Declared British amplifier and cabinet capture; audio untested.',
  url:'https://example.org/capture',retrievedAt:'2026-10-25T00:00:00Z',metadata:{gearType:'amp_cab'},
  bindings:[{target:'headrush',confirmed:true,fileName:'Neural Amp Modeler/User/cost-test.nam'}]};
function internalBlocks(){
  const amp=makeBlock(native.find(item=>item.id==='headrush:Amp')!),cab=makeBlock(native.find(item=>item.id==='headrush:Cab')!);
  amp.settings={Doubling:false,Type:'82 Lead 800 100W'};
  cab.settings={Doubling:false,CabType:native.find(item=>item.id==='headrush:Cab')!.parameters.find(item=>item.key==='CabType')!.options![0],
    MicType:native.find(item=>item.id==='headrush:Cab')!.parameters.find(item=>item.key==='MicType')!.options![0]};
  return [amp,cab];
}
function envelope(candidate:unknown,searched:boolean):Response {
  return new Response(JSON.stringify({status:'completed',output:[
    ...(searched?[{type:'web_search_call',status:'completed',action:{sources:[{url:'https://example.org/musical-evidence'}]}}]:[]),
    {type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(candidate))}]}]}));
}
const stable=(payload:Payload)=>{
  assert.ok(Array.isArray(payload.input[0].content));
  return payload.input[0].content[0];
};
function dynamic(payload:Payload):Record<string,unknown>{assert.equal(typeof payload.input[2].content,'string');return JSON.parse(payload.input[2].content as string);}
async function withProvider(run:(settings:AppSettings)=>Promise<void>):Promise<void>{
  const prior=globalThis.fetch;
  const settings:AppSettings={language:'fr',ownedDevices:['headrush'],revision:0,ai:{provider:'openai',openaiModel:'gpt-6-luna',anthropicModel:'unused',webSearch:true}};
  configureAISettings({settings:()=>settings,key:()=> 'cost-test-secret'});configureGenerationTracing(undefined);
  try{await run(settings);}finally{globalThis.fetch=prior;configureAISettings(undefined);configureGenerationTracing(undefined);}
}

test('cache context preserves every catalogue value while request text, inventory and IDs stay after stable prefix',()=>{
  const first=buildAIContext({description:'Song A',kind:'song',language:'fr',target:'headrush',equipment:native,resources:[],rig:{id:'first',updatedAt:'yesterday'}});
  const second=buildAIContext({description:'Song B',kind:'genre',language:'en',target:'headrush',equipment:native,resources:[capture],rig:{id:'second',updatedAt:'today'},additional:{parameterCorrection:{previousTraceId:'changing'}}});
  assert.equal(first.stablePrompt,second.stablePrompt);
  assert.deepEqual(JSON.parse(first.stablePrompt),{schemaVersion:'rigstudio.context.v3',...packEquipment(native),requiredEquipmentChoices:requiredEquipmentChoices(native)});
  assert.doesNotMatch(first.stablePrompt,/Song A|yesterday|first/);
  assert.equal(JSON.parse(second.dynamicPrompt).description,'Song B');
  assert.equal(JSON.parse(second.dynamicPrompt).resources[0].id,capture.id);
  assert.equal(JSON.parse(second.dynamicPrompt).parameterCorrection.previousTraceId,'changing');
  const {allowedEquipmentIds,...requestData}=JSON.parse(second.dynamicPrompt);
  assert.deepEqual(allowedEquipmentIds,native.map(item=>item.id));
  assert.deepEqual({...JSON.parse(second.stablePrompt),...requestData},JSON.parse(second.prompt),'Split transmission retains every full-context field exactly');
});

test('explicit cache controls are restricted to supported generations; older/custom names keep compatible requests',()=>{
  for(const name of ['gpt-5.6-terra','gpt-6-luna','gpt-6.1-sol','gpt-6-astra-2026-10-01'])assert.equal(supportsExplicitPromptCaching(name),true);
  for(const name of ['gpt-5.5','gpt-5.6fake','gpt-60','gpt-4.1','synthetic-test','claude-sonnet-4-6'])assert.equal(supportsExplicitPromptCaching(name),false);
});

test('research cache requires complete evidence, exact topic identity and freshness without dropping response text',()=>{
  const cache=new ResearchCache(),now=Date.now(),subject:ResearchSubject={provider:'openai',model:'gpt-6-luna',language:'fr',description:'Song A',kind:'song',rig:source()};
  assert.equal(cache.put(subject,'', ['https://example.org/source'],now),undefined);
  assert.equal(cache.put(subject,'complete research',[],now),undefined);
  const text='Complete uncertainty and musical evidence. '.repeat(500);
  cache.put(subject,text,['https://example.org/source'],now);
  assert.equal(cache.get(subject,now+100)?.responseText,text);
  for(const changed of [{...subject,description:'Song B'},{...subject,language:'en' as const},{...subject,model:'gpt-5.6-terra'},
    {...subject,rig:{...subject.rig!,description:'Different musical identity'}},{...subject,rig:{...subject.rig!,notes:'Different song and intent'}},
    {...subject,rig:{...subject.rig!,tags:['different style']}}])assert.equal(cache.get(changed,now+100),undefined);
  const defensive=cache.get(subject,now+100)!;defensive.sources.push('https://example.org/forged');
  assert.equal(cache.get(subject,now+100)?.sources.length,1);
  assert.equal(cache.get(subject,now+RESEARCH_CACHE_TTL_MS),undefined);
  cache.put(subject,text,['https://example.org/source'],now);
  assert.equal(cache.get(subject,now-1),undefined);
});

test('two variants reuse one completed search with identical full catalogue prefix and independent native validation',()=>withProvider(async()=>{
  const requests:Payload[]=[],original=source();let firstResponse='',providerAssertion:unknown;
  globalThis.fetch=(async(_url,options)=>{
    try {
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    const context=dynamic(payload),variant=context.variant;
    assert.equal(payload.model,'gpt-6-luna');assert.equal(payload.max_output_tokens,10000);
    assert.deepEqual(payload.prompt_cache_options,{mode:'explicit',ttl:'30m'});
    assert.deepEqual(stable(payload).prompt_cache_breakpoint,{mode:'explicit'});
    const all=JSON.parse(stable(payload).text).equipment as Array<{id:string}>;
    assert.ok(all.some(item=>item.id==='headrush:Neural Amp Modeler'),'Stable full palette includes capture readers even for internal eligibility');
    if(variant==='internal'){
      assert.equal(payload.tool_choice,'required');assert.equal(context.researchEvidence,undefined);
      assert.ok(!(context.allowedEquipmentIds as string[]).includes('headrush:Neural Amp Modeler'));
      const candidate={...original,blocks:internalBlocks()};
      firstResponse=JSON.stringify(withDecisions(candidate));
      return envelope(candidate,true);
    }
    assert.equal(payload.tool_choice,'none');
    const receipt=context.researchEvidence as {responseText:string;sources:string[]};
    assert.equal(receipt.responseText,firstResponse);assert.deepEqual(receipt.sources,['https://example.org/musical-evidence']);
    assert.equal((context.rig as Rig).description,original.description);
    assert.deepEqual((context.rig as Rig).blocks,original.blocks,'First variant never replaces source musical rig');
    assert.match(String(payload.input[1].content),/ne sont JAMAIS des contraintes/);
    const nam={...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:capture.id};
    return envelope({...original,blocks:[nam]},false);
    }catch(error){providerAssertion=error;throw error;}
  }) as typeof fetch;
  const result=await generateRigVariants({description:'Adapt the same researched song',kind:'song',target:'headrush',rig:original},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
  if(providerAssertion)throw providerAssertion;
  assert.deepEqual(result.unavailable,[]);assert.equal(result.rigs.length,2);assert.equal(requests.length,2);
  assert.deepEqual(requests[0].instructions,requests[1].instructions);assert.deepEqual(requests[0].tools,requests[1].tools);
  assert.equal(requests[0].text?.format.name,'rigstudio_resource_rig');
  assert.deepEqual(requests[0].text,requests[1].text,'Schema and exact resource choices are part of the rendered cache prefix');
  assert.deepEqual(stable(requests[0]),stable(requests[1]));
  assert.match(result.rigs[1].notes,/Recherche réutilisée du/);
  assert.deepEqual(original.blocks,source().blocks.map((block,index)=>({...block,id:original.blocks[index].id})));
}));

test('same request and musical identity reuse research after setting edits; changed topic searches again',()=>withProvider(async()=>{
  const requests:Payload[]=[],original=source();
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    return envelope({...original,blocks:original.blocks},payload.tool_choice==='required');
  }) as typeof fetch;
  const first=await generateRig({description:'Research song A',kind:'song',target:'reference',rig:original},[],REFERENCE_CATALOG);
  const edited={...first,blocks:first.blocks.map(block=>({...block,settings:{...block.settings,preamp:4}}))};
  await generateRig({description:'Research song A',kind:'song',target:'reference',rig:edited},[],REFERENCE_CATALOG);
  await generateRig({description:'Research song B',kind:'song',target:'reference',rig:edited},[],REFERENCE_CATALOG);
  assert.deepEqual(requests.map(item=>item.tool_choice),['required','none','required']);
  assert.deepEqual(stable(requests[0]),stable(requests[2]));
}));

test('quota or provider failure never triggers a compatibility retry or research receipt',()=>withProvider(async()=>{
  let calls=0;
  globalThis.fetch=(async()=>{calls++;return new Response(JSON.stringify({error:{code:'insufficient_quota'}}),{status:429});}) as typeof fetch;
  await assert.rejects(generateRig({description:'Unpaid fixture',kind:'sound',target:'reference'},[],REFERENCE_CATALOG),/Quota/);
  assert.equal(calls,1);
}));

test('bounded native correction reuses exact stable prefix and disables tools without losing rejected candidate',()=>withProvider(async()=>{
  const requests:Payload[]=[],original=source(),blocks=internalBlocks();
  const invalid={...original,blocks:blocks.map((block,index)=>index?block:{...block,settings:{...block.settings,InventedGain:4}})};
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    return requests.length===1?envelope(invalid,true):envelope({...original,blocks},false);
  }) as typeof fetch;
  const result=await generateRig({description:'Correct the native keys',kind:'song',target:'headrush',variant:'internal',rig:original},[],[...REFERENCE_CATALOG,...headrushEquipment()]);
  assert.equal(requests.length,2);assert.deepEqual(stable(requests[0]),stable(requests[1]));
  assert.equal(requests[0].instructions,requests[1].instructions);assert.deepEqual(requests[0].tools,requests[1].tools);
  assert.equal(requests[1].tool_choice,'none');
  assert.deepEqual((dynamic(requests[1]).parameterCorrection as {previousCandidate:unknown}).previousCandidate,withDecisions(invalid));
  assert.deepEqual(result.blocks.map(block=>block.equipmentId),blocks.map(block=>block.equipmentId));
}));

test('explicit refresh searches once for both variants and preserves selected model and output budget',()=>withProvider(async()=>{
  const choices:string[]=[],original=source();
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;choices.push(payload.tool_choice!);
    const blocks=dynamic(payload).variant==='internal'?internalBlocks():[{...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:capture.id}];
    return envelope({...original,blocks},payload.tool_choice==='required');
  }) as typeof fetch;
  for(const refreshResearch of [false,true]){
    const result=await generateRigVariants({description:'Fresh evidence for same song',kind:'song',target:'headrush',rig:original,refreshResearch},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
    assert.deepEqual(result.unavailable,[]);
  }
  assert.deepEqual(choices,['required','none','required','none']);
}));
