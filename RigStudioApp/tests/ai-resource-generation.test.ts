import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppSettings,Rig,ToneResource } from '../src/domain.js';
import { makeBlock,newRig } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { headrushEquipment } from '../electron/headrush.js';
import { configureAISettings,configureGenerationTracing,generateRig } from '../electron/ai.js';
import { createResourceAliases } from '../electron/ai-resource-aliases.js';
import { AIUsageLedger } from '../electron/ai-usage.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { validateGeneratedResourcePolicy } from '../src/resource-policy.js';

const INCIDENT_ID='studio:headrush:83b47c9f83db36f0aca7ec571c80b73d';
const INCIDENT_TYPO='studio:headrush:83b47c9f83bd36f0aca7ec571c80b73d';
const reader='headrush:Neural Amp Modeler';
const equipment=[...REFERENCE_CATALOG,...headrushEquipment()];
const inventory=():ToneResource[]=>[INCIDENT_ID,'studio:headrush:second-reference'].map((id,index)=>({id,name:`Capture ${index+1}`,kind:'nam',role:'amp_cab',
  description:`Full musical evidence for capture ${index+1}. Original source statement and uncertainty remain unabridged.`,
  url:`https://example.org/capture-${index+1}`,retrievedAt:'2026-10-25T00:00:00Z',metadata:{source:'verified fixture metadata',confidence:'declared'},
  bindings:[{target:'headrush',confirmed:true,fileName:`Neural Amp Modeler/User/capture-${index+1}.nam`}]}));
const source=():Rig=>({...newRig(),name:'Incident reference song',description:'Dry British rhythm, preserve exact original intention.',kind:'song',
  blocks:[makeBlock(REFERENCE_CATALOG.find(model=>model.id==='marshall-jcm800')!)]});
type Candidate=Record<string,unknown>&{blocks:Array<Record<string,unknown>>;blockDecisions:Array<Record<string,unknown>>;resourceDecisions:Array<Record<string,unknown>>};
function candidate(resources:ToneResource[]):Candidate {
  return {name:'Original candidate name',description:'Original musical description',tags:['unchanged-style'],notes:'Original uncertainty and settings rationale.',
    blocks:[{equipmentId:reader,name:'Selected capture',enabled:true,settings:{Doubling:false},resourceId:resources[0].id},
      {equipmentId:'headrush:Tri Fuzz',name:'Keep this bypassed fuzz',enabled:false,settings:{Volume:70,Sustain:25,Tone:40}}],
    blockDecisions:[{blockIndex:0,reason:'Selected capture preserves requested dry attack and documented musical intent.',
      alternatives:[{equipmentId:reader,resourceId:resources[1].id,settings:{Doubling:false},reason:'Second capture is a valid comparison but its declared character is less suitable.'}]},
      {blockIndex:1,reason:'Bypassed fuzz retained as the original optional expressive color.',alternatives:[],noAlternativeReason:'This fixture deliberately retains one optional fuzz without replacing its role.'}],
    resourceDecisions:[{stage:'amp',reason:'Both installed captures were compared from complete source metadata.',consideredResourceIds:resources.map(resource=>resource.id)}]};
}
function wire(value:Candidate):Candidate {
  const output=structuredClone(value);
  const convert=(choice:Record<string,unknown>)=>{choice.settings=Object.entries(choice.settings as Record<string,unknown>).map(([key,value])=>({key,value}));choice.resourceId??=null;};
  output.blocks.forEach(convert);
  output.blockDecisions.forEach(decision=>{(decision.alternatives as Array<Record<string,unknown>>).forEach(convert);decision.noAlternativeReason??=null;});
  output.moduleResolutions=[];output.unavailableReason=null;
  return output;
}
interface Payload {model:string;instructions?:string;tools?:unknown[];tool_choice?:string;prompt_cache_options?:unknown;text?:{format:{name:string;strict:boolean;schema:Record<string,unknown>}};input:Array<{content:unknown}>}
const context=(payload:Payload):Record<string,unknown>=>JSON.parse(payload.input.at(-1)!.content as string);
function response(value:unknown,index:number,searched:boolean):Response {
  return new Response(JSON.stringify({id:`resp_resource_fixture_${index}`,model:'gpt-6-luna',service_tier:'default',status:'completed',
    usage:{input_tokens:index===1?10000:1000,input_tokens_details:{cached_tokens:index===1?1000:0,cache_write_tokens:index===1?8000:0,
      cache_write_tokens_details:{ttl_30m_tokens:index===1?8000:0,ttl_12h_tokens:0}},output_tokens:index===1?200:30,output_tokens_details:{reasoning_tokens:index===1?100:0}},
    tool_usage:{web_search:{num_requests:searched?1:0}},output:[...(searched?[{type:'web_search_call',status:'completed',action:{sources:[{url:'https://example.org/research-evidence'}]}}]:[]),
      {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]}));
}
async function fixture(run:(state:{traces:GenerationTrace[];ledger:AIUsageLedger;settings:AppSettings})=>Promise<void>):Promise<void>{
  const previous=globalThis.fetch,directory=await mkdtemp(join(tmpdir(),'rigstudio-resource-generation-')),ledger=new AIUsageLedger(directory),traces:GenerationTrace[]=[];
  const settings:AppSettings={language:'fr',ownedDevices:['headrush'],revision:0,ai:{provider:'openai',openaiModel:'gpt-6-luna',anthropicModel:'unused',webSearch:true}};
  configureAISettings({settings:()=>settings,key:()=> 'resource-integration-fixture-key'});
  configureGenerationTracing(async trace=>{traces.push(trace);await ledger.recordTrace(trace);},{required:true});
  try{await run({traces,ledger,settings});}finally{globalThis.fetch=previous;configureGenerationTracing(undefined);configureAISettings(undefined);await rm(directory,{recursive:true,force:true});}
}
const generate=(resources:ToneResource[],validate?:(rig:Rig)=>Promise<void>)=>generateRig({description:'Reproduce original song with installed NAM',kind:'song',target:'headrush',variant:'nam',rig:source()},resources,equipment,[],undefined,[],validate);

test('observed NAM identity typo receives one targeted patch; complete rig, alternatives and billed attempts survive',()=>fixture(async({traces,ledger})=>{
  const resources=inventory(),original=candidate(resources),broken=wire(original),mapping=createResourceAliases(resources,'headrush',equipment);
  broken.blocks[0].resourceId=INCIDENT_TYPO;
  const requests:Payload[]=[],correctAlias=mapping.entries.find(entry=>entry.resourceId===INCIDENT_ID)!.alias;
  let validationCount=0,providerAssertion:unknown;
  globalThis.fetch=(async(_url,options)=>{
    try{
      const payload=JSON.parse(String(options?.body)) as Payload;requests.push(payload);
      if(requests.length===1){
        assert.equal(payload.text?.format.name,'rigstudio_resource_rig');assert.equal(payload.tool_choice,'required');
        const sent=context(payload),sentResources=sent.resources as Array<{id:string;description:string}>;
        assert.ok(sentResources.some(resource=>resource.id===correctAlias));
        assert.equal(sentResources[0].description,resources[0].description);
        return response(broken,1,true);
      }
      assert.equal(payload.tools,undefined);assert.equal(payload.tool_choice,undefined);assert.deepEqual(payload.prompt_cache_options,{mode:'explicit'});
      assert.ok(payload.input.every(item=>typeof item.content==='string'),'One-off repair has no cache breakpoint or write');
      assert.equal(payload.text?.format.name,'rigstudio_resource_fixes');assert.equal(payload.input.length,1);
      const sent=context(payload);assert.equal(Object.hasOwn(sent,'equipment'),false);assert.equal(Object.hasOwn(sent,'catalogueDefinitions'),false);
      const correction=sent.resourceCorrection as {issues:Array<{path:string;allowedAliases:string[]}>;previousCandidate:Candidate;previousTraceId:string};
      assert.equal(correction.previousTraceId,traces[0].id);assert.equal(correction.issues.length,1);
      assert.equal(correction.issues[0].path,'blocks[0].resourceId');assert.ok(correction.issues[0].allowedAliases.includes(correctAlias));
      assert.deepEqual(correction.previousCandidate.blocks[1],original.blocks[1]);
      return response({resourceFixes:[{path:'blocks[0].resourceId',resourceId:correctAlias}]},2,false);
    }catch(error){providerAssertion=error;throw error;}
  }) as typeof fetch;
  const result=await ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources,async()=>{validationCount++;}));
  if(providerAssertion)throw providerAssertion;
  assert.equal(requests.length,2);assert.equal(validationCount,1);
  assert.equal(result.name,original.name);assert.equal(result.description,original.description);assert.deepEqual(result.tags,original.tags);
  assert.deepEqual(result.blocks.map(({id:_id,...block})=>block),original.blocks);
  assert.deepEqual(traces.map(trace=>trace.status),['rejected','accepted']);
  assert.deepEqual(traces[1].selection.resourceDecisions,original.resourceDecisions);
  assert.equal(traces[1].selection.blockDecisions[0].alternatives[0].resourceId,resources[1].id);
  const [action]=await ledger.list();assert.equal(action.attempts.length,2);assert.equal(action.totals.rejectedAttempts,1);
  assert.equal(action.totals.inputTokens,11000);assert.equal(action.totals.outputTokens,230);assert.equal(action.totals.searchCalls,1);
  assert.equal(action.totals.knownEstimatedUsd,.011325);assert.equal(action.totals.costStatus,'estimated');
}));

test('alternative and considered resource typos are repaired by exact paths without silently dropping comparisons',()=>fixture(async({traces,ledger})=>{
  const resources=inventory(),original=candidate(resources),broken=structuredClone(original),mapping=createResourceAliases(resources,'headrush',equipment);
  (broken.blockDecisions[0].alternatives as Array<Record<string,unknown>>)[0].resourceId='unknown-alternative';
  (broken.resourceDecisions[0].consideredResourceIds as string[])[0]=INCIDENT_TYPO;
  let calls=0;
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;calls++;
    if(calls===1)return response(broken,1,true);
    const correction=context(payload).resourceCorrection as {issues:Array<{path:string}>};
    assert.deepEqual(correction.issues.map(issue=>issue.path),['blockDecisions[0].alternatives[0].resourceId','resourceDecisions[0].consideredResourceIds[0]']);
    return response({resourceFixes:correction.issues.map(issue=>({path:issue.path,resourceId:mapping.entries.find(entry=>entry.resourceId===resources[issue.path.startsWith('blockDecisions')?1:0].id)!.alias}))},2,false);
  }) as typeof fetch;
  await ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources));
  assert.equal(calls,2);assert.deepEqual(traces[1].selection.resourceDecisions,original.resourceDecisions);
  assert.deepEqual(traces[1].selection.blockDecisions[0].alternatives,(original.blockDecisions[0].alternatives));
}));

test('malformed patch cannot replace settings, remove blocks, or trigger another paid correction',()=>fixture(async({traces,ledger})=>{
  const resources=inventory(),broken=candidate(resources);broken.blocks[0].resourceId=INCIDENT_TYPO;
  let calls=0;
  globalThis.fetch=(async()=>{calls++;return response(calls===1?broken:{resourceFixes:[{path:'blocks[0].resourceId',resourceId:'NAM_001'}],blocks:[]},calls,calls===1);}) as typeof fetch;
  await assert.rejects(ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources)),/Correction|correction|correctif|ressource/i);
  assert.equal(calls,2);assert.deepEqual(traces.map(trace=>trace.status),['rejected','rejected']);
  assert.equal((await ledger.list())[0].attempts.length,2);
}));

test('resource and native-parameter repairs share one total correction budget in either order',()=>fixture(async({ledger})=>{
  const resources=inventory(),mapping=createResourceAliases(resources,'headrush',equipment),alias=mapping.entries.find(entry=>entry.resourceId===resources[0].id)!.alias;
  for(const resourceFirst of [true,false]){
    let calls=0;const broken=candidate(resources);broken.blocks[1].settings={Volume:70,InventedControl:5};
    if(resourceFirst)broken.blocks[0].resourceId=INCIDENT_TYPO;
    globalThis.fetch=(async()=>{
      calls++;
      if(calls===1)return response(broken,resourceFirst?1:3,true);
      if(resourceFirst)return response({resourceFixes:[{path:'blocks[0].resourceId',resourceId:alias}]},2,false);
      const next=candidate(resources);next.blocks[0].resourceId=INCIDENT_TYPO;return response(next,4,false);
    }) as typeof fetch;
    await assert.rejects(ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources)),/paramètre|référence|NAM|inconnu|control|Correction HeadRush refusée/i);
    assert.equal(calls,2,'A different second error never creates a third paid attempt');
  }
}));

test('known but ineligible resource and an invalid replacement remain rejected without fuzzy matching',()=>fixture(async({ledger,traces})=>{
  const resources=inventory();resources[1].aiEnabled=false;
  const broken=candidate(resources);broken.blocks[0].resourceId=resources[1].id;
  broken.blockDecisions[0].alternatives=[];broken.blockDecisions[0].noAlternativeReason='No other installed eligible capture exists in this fixture.';
  broken.resourceDecisions=[];
  let calls=0;
  globalThis.fetch=(async(_url,options)=>{
    calls++;if(calls===1)return response(broken,1,true);
    const correction=context(JSON.parse(String(options?.body)) as Payload).resourceCorrection as {issues:Array<{path:string;allowedAliases:string[]}>};
    assert.ok(correction.issues.every(issue=>!issue.allowedAliases.includes('NAM_002')));
    return response({resourceFixes:correction.issues.map(issue=>({path:issue.path,resourceId:INCIDENT_TYPO}))},2,false);
  }) as typeof fetch;
  await assert.rejects(ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources)),/ressource|référence|alias|correctif/i);
  assert.equal(calls,2);assert.ok(traces.every(trace=>trace.status==='rejected'));
}));

test('live inventory revalidation rejects a binding removed during repair without substituting another capture',()=>fixture(async({ledger})=>{
  const resources=inventory(),live=structuredClone(resources),broken=candidate(resources);broken.blocks[0].resourceId=INCIDENT_TYPO;
  const alias=createResourceAliases(resources,'headrush',equipment).entries.find(entry=>entry.resourceId===resources[0].id)!.alias;
  let calls=0,validated=0;
  globalThis.fetch=(async()=>{
    calls++;if(calls===1)return response(broken,1,true);
    live[0].bindings[0].confirmed=false;
    return response({resourceFixes:[{path:'blocks[0].resourceId',resourceId:alias}]},2,false);
  }) as typeof fetch;
  await assert.rejects(ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources,async rig=>{
    validated++;validateGeneratedResourcePolicy(rig,live,equipment,'headrush',[]);
  })),/installation non confirmée|incompatible/);
  assert.equal(calls,2);assert.equal(validated,1);
}));

test('unsupported strict schema response is archived once and never retried with weaker constraints',()=>fixture(async({ledger,traces})=>{
  let calls=0;
  globalThis.fetch=(async()=>{calls++;return new Response(JSON.stringify({error:{type:'invalid_request_error',message:'unsupported schema'}}),{status:400});}) as typeof fetch;
  await assert.rejects(ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(inventory())),/HTTP 400/);
  assert.equal(calls,1);assert.equal(traces.length,1);assert.equal(traces[0].response.httpStatus,400);
}));

test('older OpenAI models retain exact aliases and bounded repair without unsupported strict or caching options',()=>fixture(async({ledger,settings,traces})=>{
  settings.ai.openaiModel='gpt-4.1';
  const resources=inventory(),broken=candidate(resources);broken.blocks[0].resourceId=INCIDENT_TYPO;
  const alias=createResourceAliases(resources,'headrush',equipment).entries.find(entry=>entry.resourceId===INCIDENT_ID)!.alias;
  let calls=0;
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;calls++;
    assert.equal(payload.model,'gpt-4.1');assert.equal(payload.text,undefined);assert.equal(payload.prompt_cache_options,undefined);
    if(calls===1)return response(broken,1,true);
    assert.equal(payload.tools,undefined);assert.equal(payload.input.length,1);
    return response({resourceFixes:[{path:'blocks[0].resourceId',resourceId:alias}]},2,false);
  }) as typeof fetch;
  const result=await ledger.runAction({kind:'adaptation',target:'headrush'},()=>generate(resources));
  assert.equal(calls,2);assert.equal(result.blocks[0].resourceId,INCIDENT_ID);
  assert.deepEqual(traces.map(trace=>trace.status),['rejected','accepted']);
}));

test('shared output schema never authorizes a NAM resource in an internal-only variant',()=>fixture(async({ledger,traces})=>{
  const resources=inventory();let calls=0;
  globalThis.fetch=(async(_url,options)=>{
    const payload=JSON.parse(String(options?.body)) as Payload;calls++;
    assert.equal(payload.text?.format.name,'rigstudio_resource_rig');
    assert.ok(JSON.stringify(payload.text).includes('NAM_001'),'Schema matches the target resource palette for shared prefix caching');
    const sent=context(payload);assert.deepEqual(sent.resources,[]);
    assert.ok(!(sent.allowedEquipmentIds as string[]).includes(reader));
    return response(candidate(resources),1,true);
  }) as typeof fetch;
  await assert.rejects(ledger.runAction({kind:'adaptation',target:'headrush'},()=>generateRig({description:'Internal models only',kind:'song',target:'headrush',variant:'internal',rig:source()},resources,equipment)),/référence|NAM|inconnu/i);
  assert.equal(calls,1,'Shared syntax does not grant eligibility or a repair into an illegal capture');
  assert.deepEqual(traces.map(trace=>trace.status),['rejected']);
}));
