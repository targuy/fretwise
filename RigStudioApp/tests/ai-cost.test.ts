import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppSettings, Rig, ToneResource } from '../src/domain.js';
import { makeBlock,newRig } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { headrushEquipment,headrushGenerationEquipment } from '../electron/headrush.js';
import { buildAIContext,packEquipment,requiredEquipmentChoices } from '../electron/ai-context.js';
import { configureAISettings,configureGenerationTracing,generateRig,generateRigVariants,supportsExplicitPromptCaching } from '../electron/ai.js';
import { RESEARCH_CACHE_TTL_MS,ResearchCache,type ResearchReceipt,type ResearchSubject } from '../electron/research-cache.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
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

test('two adaptations use full source design without buying research and preserve complete catalogue and native validation',()=>withProvider(async()=>{
  const requests:Payload[]=[],original=source();let providerAssertion:unknown;
  original.notes='Dry attack and restrained ambience; approximation, not a verified artist setup.';
  original.tags=['british','dry'];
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
      assert.equal(payload.tool_choice,'none');assert.equal(context.researchEvidence,undefined);
      assert.ok(!(context.allowedEquipmentIds as string[]).includes('headrush:Neural Amp Modeler'));
      const candidate={...original,blocks:internalBlocks()};
      return envelope(candidate,false);
    }
    assert.equal(payload.tool_choice,'none');
    assert.equal(context.researchEvidence,undefined);
    assert.deepEqual(context.researchPolicy,{mode:'source-design'});
    assert.equal((context.rig as Rig).description,original.description);
    assert.deepEqual((context.rig as Rig).blocks,original.blocks,'First variant never replaces source musical rig');
    assert.equal((context.rig as Rig).notes,original.notes);
    assert.deepEqual((context.rig as Rig).tags,original.tags);
    assert.match(String(payload.input[1].content),/sans nouvelle enqu[eê]te musicale/);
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
  for(const rig of result.rigs)assert.doesNotMatch(rig.notes,/Recherche réutilisée du|musical-evidence/);
  assert.deepEqual(original.blocks,source().blocks.map((block,index)=>({...block,id:original.blocks[index].id})));
}));

interface AnthropicBlock {type:string;text:string;cache_control?:{type:string}}
interface AnthropicPayload {model:string;max_tokens:number;tools?:unknown[];system:AnthropicBlock[];messages:Array<{role:string;content:AnthropicBlock[]}>}
function anthropicEnvelope(candidate:unknown,sources:string[]=[]):Response {
  return new Response(JSON.stringify({stop_reason:'end_turn',content:[
    ...(sources.length?[{type:'server_tool_use',id:'srvtoolu_fixture',name:'web_search',input:{query:'fixture'}},
      {type:'web_search_tool_result',tool_use_id:'srvtoolu_fixture',content:sources.map(url=>({type:'web_search_result',url,title:'Fixture'}))}]:[]),
    {type:'text',text:JSON.stringify(withDecisions(candidate))}]}));
}
const cacheMarkers=(payload:AnthropicPayload)=>JSON.stringify(payload).split('"cache_control"').length-1;

test('Anthropic caches shared rules and target catalogue once for both variants; request rules and data follow the breakpoint',()=>withProvider(async settings=>{
  settings.ai.provider='anthropic';settings.ai.anthropicModel='claude-sonnet-4-6';
  const requests:AnthropicPayload[]=[],original=source();let providerAssertion:unknown;
  globalThis.fetch=(async(_url,options)=>{
    try {
      const payload=JSON.parse(String(options?.body)) as AnthropicPayload;requests.push(payload);
      assert.equal(payload.tools,undefined);assert.equal(payload.max_tokens,10000);
      assert.equal(payload.messages.length,1);assert.equal(payload.messages[0].content.length,3);
      const [catalogue,rules,request]=payload.messages[0].content;
      assert.deepEqual(catalogue.cache_control,{type:'ephemeral'});
      assert.equal(rules.cache_control,undefined);assert.equal(request.cache_control,undefined);
      assert.ok((JSON.parse(catalogue.text).equipment as Array<{id:string}>).some(item=>item.id==='headrush:Neural Amp Modeler'),
        'Shared catalogue keeps capture readers even for the internal variant');
      assert.doesNotMatch(catalogue.text,/Adapt the same researched song|Cost fixture song/);
      const context=JSON.parse(request.text) as Record<string,unknown>;
      if(context.variant==='internal'){
        assert.match(rules.text,/Modèles internes/);
        assert.ok(!(context.allowedEquipmentIds as string[]).includes('headrush:Neural Amp Modeler'));
        return anthropicEnvelope({...original,blocks:internalBlocks()});
      }
      const alias=(context.resources as Array<{id:string}>)[0].id;
      const nam={...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:alias};
      return anthropicEnvelope({...original,blocks:[nam]});
    }catch(error){providerAssertion=error;throw error;}
  }) as typeof fetch;
  const result=await generateRigVariants({description:'Adapt the same researched song',kind:'song',target:'headrush',rig:original},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
  if(providerAssertion)throw providerAssertion;
  assert.deepEqual(result.unavailable,[]);assert.equal(result.rigs.length,2);assert.equal(requests.length,2);
  const prefix=(payload:AnthropicPayload)=>JSON.stringify([payload.model,payload.tools,payload.system,payload.messages[0].content[0]]);
  assert.equal(prefix(requests[0]),prefix(requests[1]),'Both variants render byte-identical tools, rules and catalogue');
  assert.deepEqual(requests[0].system.map(block=>block.cache_control),[{type:'ephemeral'}]);
  assert.notEqual(requests[0].messages[0].content[1].text,requests[1].messages[0].content[1].text);
  for(const payload of requests)assert.equal(cacheMarkers(payload),2,'Two of the four allowed breakpoints');
}));

test('Anthropic research request keeps both breakpoints behind the web search tool',()=>withProvider(async settings=>{
  settings.ai.provider='anthropic';settings.ai.anthropicModel='claude-sonnet-4-6';
  const requests:AnthropicPayload[]=[];
  globalThis.fetch=(async(_url,options)=>{
    requests.push(JSON.parse(String(options?.body)) as AnthropicPayload);
    return anthropicEnvelope(source(),['https://example.org/musical-evidence']);
  }) as typeof fetch;
  await generateRig({description:'Research a documented song',kind:'song',target:'reference'},[],REFERENCE_CATALOG);
  assert.equal(requests.length,1);
  const [payload]=requests;
  assert.deepEqual(payload.tools,[{type:'web_search_20250305',name:'web_search',max_uses:3}]);
  assert.deepEqual(payload.system[0].cache_control,{type:'ephemeral'});
  assert.deepEqual(payload.messages[0].content[0].cache_control,{type:'ephemeral'});
  assert.match(payload.messages[0].content[1].text,/recherche web réelle/);
  assert.equal(cacheMarkers(payload),2);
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

test('generic research remains available to adaptation when UI translation request changes',()=>withProvider(async()=>{
  const requests:Payload[]=[],original=source();
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    return envelope({...original,blocks:requests.length===1?original.blocks:internalBlocks()},payload.tool_choice==='required');
  }) as typeof fetch;
  const researched=await generateRig({description:'Research song A and its recording context',kind:'song',target:'reference',rig:original},[],REFERENCE_CATALOG);
  const adapted=await generateRig({description:'Translate this design to HeadRush with less gain',kind:'song',target:'headrush',variant:'internal',rig:researched},[],[...REFERENCE_CATALOG,...headrushEquipment()]);
  assert.deepEqual(requests.map(payload=>payload.tool_choice),['required','none']);
  const context=dynamic(requests[1]),receipt=context.researchEvidence as ResearchReceipt;
  assert.equal(receipt.responseText,JSON.stringify(withDecisions({...original,blocks:original.blocks})));
  assert.deepEqual(receipt.sources,['https://example.org/musical-evidence']);
  assert.deepEqual(context.researchPolicy,{mode:'reuse'});
  assert.equal(context.description,'Translate this design to HeadRush with less gain');
  assert.deepEqual((context.rig as Rig).blocks,researched.blocks);
  assert.equal((context.rig as Rig).notes,researched.notes);
  assert.match(adapted.notes,/Recherche réutilisée du/);
}));

test('runtime reload recovers full dated archived research for source rig and never searches for unknown source',()=>withProvider(async settings=>{
  const requests:Payload[]=[],lookups:Rig[]=[],original=source();
  const receipt:ResearchReceipt={subjectKey:'verified-archived-subject',researchedAt:'2020-01-02T03:04:05.000Z',
    responseText:'Full historical research, original uncertainty, and complete artist evidence. '.repeat(80),sources:['https://example.org/archived-evidence']};
  // Reconfiguration clears the process cache, modelling a fresh main process.
  configureAISettings({settings:()=>settings,key:()=> 'cost-test-secret',research:async rig=>{
    lookups.push(structuredClone(rig));return rig.id===original.id?structuredClone(receipt):undefined;
  }});
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    const blocks=dynamic(payload).variant==='internal'?internalBlocks():[{...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:capture.id}];
    return envelope({...original,notes:'Approximate translation; physical sound remains untested.',blocks},false);
  }) as typeof fetch;
  const result=await generateRigVariants({description:'Translate archived design to this device',kind:'song',target:'headrush',rig:original},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
  assert.deepEqual(result.unavailable,[]);assert.equal(result.rigs.length,2);
  assert.equal(lookups.length,1);assert.equal(lookups[0].id,original.id,'Resolve archive before adaptation assigns new rig IDs');
  for(const payload of requests){
    assert.equal(payload.tool_choice,'none');assert.deepEqual(dynamic(payload).researchEvidence,receipt);
    assert.deepEqual((dynamic(payload).rig as Rig).blocks,original.blocks);
  }
  for(const rig of result.rigs){assert.match(rig.notes,/Recherche réutilisée du/);assert.match(rig.notes,/2020/);}
  const unknown={...source(),name:'Unknown manual song',description:'Unrelated source design',notes:'No verified research available.'};
  await generateRig({description:'Adapt another unresearched design',kind:'song',target:'headrush',variant:'internal',rig:unknown},[],[...REFERENCE_CATALOG,...headrushEquipment()]);
  assert.equal(requests.length,3);assert.equal(requests[2].tool_choice,'none');
  assert.equal(dynamic(requests[2]).researchEvidence,undefined);assert.deepEqual(dynamic(requests[2]).researchPolicy,{mode:'source-design'});
  assert.equal(lookups.at(-1)?.id,unknown.id);
}));

test('manual source adaptations disable web for both providers and do not promote unsolicited citations to verified evidence',()=>withProvider(async settings=>{
  const original=source(),traces:GenerationTrace[]=[];
  original.notes='Manual working reference https://example.org/unverified-note ; artist setup uncertain.';
  configureGenerationTracing(async trace=>{traces.push(trace);});
  for(const provider of ['openai','anthropic'] as const){
    settings.ai.provider=provider;let request:Record<string,unknown>|undefined;
    globalThis.fetch=(async(_url,options)=>{
      request=JSON.parse(String(options?.body)) as Record<string,unknown>;
      const text=JSON.stringify(withDecisions({...original,blocks:internalBlocks(),notes:'Approximate device translation; no new Internet consultation.'}));
      const fakeSource={url:'https://example.org/unsolicited-provider-citation'};
      return new Response(JSON.stringify(provider==='openai'
        ?{status:'completed',output:[{type:'message',content:[{type:'output_text',text,annotations:[fakeSource]}]}]}
        :{stop_reason:'end_turn',content:[{type:'text',text,citations:[fakeSource]}]}));
    }) as typeof fetch;
    const result=await generateRig({description:'Adapt existing manual design',kind:'song',target:'headrush',variant:'internal',rig:original},[],[...REFERENCE_CATALOG,...headrushEquipment()]);
    assert.ok(request);
    const parts=provider==='openai'?[]:(request.messages as Array<{content:Array<{text:string}>}>)[0].content;
    const context=provider==='openai'?dynamic(request as unknown as Payload):JSON.parse(parts[2].text) as Record<string,unknown>;
    const instructions=provider==='openai'?String((request as unknown as Payload).input[1].content):parts[1].text;
    if(provider==='openai')assert.equal(request.tool_choice,'none');
    else {assert.equal(request.tools,undefined);assert.equal(request.max_tokens,10000);}
    assert.deepEqual(context.researchPolicy,{mode:'source-design'});assert.equal(context.researchEvidence,undefined);
    assert.equal((context.rig as Rig).notes,original.notes);assert.deepEqual((context.rig as Rig).blocks,original.blocks);
    assert.match(instructions,/sans nouvelle enquête musicale/);assert.match(instructions,/contexte non vérifié/);
    assert.doesNotMatch(result.notes,/Recherche réutilisée du|Sources web|unsolicited-provider-citation/);
    assert.deepEqual(traces.at(-1)?.response.sources,[],'Unrequested annotations cannot manufacture a completed research receipt');
  }
  assert.equal(traces.length,2);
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
    return requests.length===1?envelope(invalid,false):envelope({...original,blocks},false);
  }) as typeof fetch;
  const result=await generateRig({description:'Correct the native keys',kind:'song',target:'headrush',variant:'internal',rig:original},[],[...REFERENCE_CATALOG,...headrushEquipment()]);
  assert.equal(requests.length,2);assert.deepEqual(stable(requests[0]),stable(requests[1]));
  assert.equal(requests[0].instructions,requests[1].instructions);assert.deepEqual(requests[0].tools,requests[1].tools);
  assert.deepEqual(requests.map(payload=>payload.tool_choice),['none','none']);
  assert.deepEqual((dynamic(requests[1]).parameterCorrection as {previousCandidate:unknown}).previousCandidate,withDecisions(invalid));
  assert.deepEqual(result.blocks.map(block=>block.equipmentId),blocks.map(block=>block.equipmentId));
}));

test('explicit refresh searches once for both variants and preserves selected model and output budget',()=>withProvider(async()=>{
  const requests:Payload[]=[],original=source();
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    const blocks=dynamic(payload).variant==='internal'?internalBlocks():[{...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:capture.id}];
    return envelope({...original,blocks},payload.tool_choice==='required');
  }) as typeof fetch;
  for(const refreshResearch of [false,true]){
    const result=await generateRigVariants({description:'Fresh evidence for same song',kind:'song',target:'headrush',rig:original,refreshResearch},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
    assert.deepEqual(result.unavailable,[]);
  }
  assert.deepEqual(requests.map(payload=>payload.tool_choice),['none','none','required','none']);
  for(const payload of requests){assert.equal(payload.model,'gpt-6-luna');assert.equal(payload.max_output_tokens,10000);assert.deepEqual(stable(payload),stable(requests[0]));}
  assert.deepEqual(dynamic(requests[2]).researchPolicy,{mode:'refresh'});
  assert.deepEqual(dynamic(requests[3]).researchPolicy,{mode:'reuse'});
  assert.deepEqual((dynamic(requests[3]).researchEvidence as ResearchReceipt).sources,['https://example.org/musical-evidence']);
}));

test('variant action locks public generation while archived research lookup is suspended',()=>withProvider(async settings=>{
  const original=source(),requests:Payload[]=[];let archiveReads=0;
  let releaseLookup!:(receipt:ResearchReceipt|undefined)=>void;
  const lookup=new Promise<ResearchReceipt|undefined>(resolve=>{releaseLookup=resolve;});
  configureAISettings({settings:()=>settings,key:()=> 'cost-test-secret',research:async()=>{archiveReads++;return lookup;}});
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    const blocks=dynamic(payload).variant==='internal'?internalBlocks():[{...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:capture.id}];
    return envelope({...original,blocks},false);
  }) as typeof fetch;
  const pending=generateRigVariants({description:'Translate design after archive lookup',kind:'song',target:'headrush',rig:original},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
  try {
    assert.equal(archiveReads,1);assert.equal(requests.length,0);
    await assert.rejects(generateRig({description:'Concurrent paid request must be refused',kind:'song',target:'reference',rig:original},[],REFERENCE_CATALOG),/déjà en cours/);
    assert.equal(requests.length,0,'Concurrent call must fail before any provider request');
    assert.equal(archiveReads,1,'Concurrent call must not start another archive lookup');
  } finally {
    releaseLookup(undefined);await pending;
  }
  const result=await pending;
  assert.deepEqual(result.unavailable,[]);assert.equal(result.rigs.length,2);
  assert.deepEqual(requests.map(payload=>payload.tool_choice),['none','none']);
}));

test('failed explicit refresh cannot resurrect old cached source evidence for second variant',()=>withProvider(async()=>{
  const original=source(),requests:Payload[]=[];
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
    if(requests.length===1)return envelope(original,true);
    if(requests.length===2)return new Response(JSON.stringify({error:{code:'insufficient_quota'}}),{status:429});
    const nam={...makeBlock(native.find(item=>item.id==='headrush:Neural Amp Modeler')!),settings:{Doubling:false},resourceId:capture.id};
    return envelope({...original,notes:'Approximation from source design only.',blocks:[nam]},false);
  }) as typeof fetch;
  // Generic success populates the source-design alias with description:''.
  const researched=await generateRig({description:'Original verified song research',kind:'song',target:'reference',rig:original},[],REFERENCE_CATALOG);
  const result=await generateRigVariants({description:'Explicitly refresh this design before adaptation',kind:'song',target:'headrush',rig:researched,refreshResearch:true},[capture],[...REFERENCE_CATALOG,...headrushEquipment()]);
  assert.deepEqual(requests.map(payload=>payload.tool_choice),['required','required','none']);
  assert.equal(result.unavailable.length,1);assert.equal(result.unavailable[0].variant,'internal');assert.match(result.unavailable[0].error,/Quota/);
  assert.equal(result.rigs.length,1);assert.equal(result.rigs[0].adaptation?.variant,'nam');
  assert.equal(dynamic(requests[2]).researchEvidence,undefined,'Failed refresh invalidates both exact request and source-design aliases');
  assert.deepEqual(dynamic(requests[2]).researchPolicy,{mode:'source-design'});
  assert.doesNotMatch(result.rigs[0].notes,/Recherche réutilisée du|musical-evidence/);
}));
