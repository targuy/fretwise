import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { AppSettings,Rig,Setting,ToneResource } from '../src/domain.js';
import { makeBlock,newRig } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { headrushEquipment } from '../electron/headrush.js';
import { adaptationDraft,aiStatus,configureAISettings,configureGenerationTracing,extractCandidateJson,generateRig,generateRigManually } from '../electron/ai.js';
import type { ManualTransport } from '../electron/ai.js';
import { ManualSessions } from '../electron/ai-manual-session.js';
import { packEquipmentCompact } from '../electron/ai-context.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { withDecisions } from './ai-fixtures.js';

const equipment=[...REFERENCE_CATALOG,...headrushEquipment()];
const amp=REFERENCE_CATALOG.find(model=>model.id==='marshall-jcm800')!;
const source=():Rig=>({...newRig(),name:'Reference song',description:'Dry British rhythm.',kind:'song',blocks:[makeBlock(amp)]});
const fenced=(value:unknown)=>`Voici le rig demandé :\n\`\`\`json\n${JSON.stringify(value,null,2)}\n\`\`\`\nBon jeu !`;
const defaults=(id:string)=>makeBlock(equipment.find(model=>model.id===id)!).settings;
const design=()=>withDecisions({name:'Pasted design',description:'Crunch sec',tags:['rock'],notes:'Réglages approximatifs.',
  blocks:[{equipmentId:amp.id,name:amp.name,enabled:true,settings:defaults(amp.id)}],resourceDecisions:[],sources:['https://example.org/rig-rundown','javascript:alert(1)']});
const fuzz=(settings:Record<string,unknown>)=>withDecisions({name:'Pasted HeadRush',description:'Fuzz',tags:[],notes:'Test.',
  blocks:[{equipmentId:'headrush:Tri Fuzz',name:'Fuzz',enabled:true,settings}],resourceDecisions:[],sources:[]});

async function manual(run:(state:{traces:GenerationTrace[];sessions:ManualSessions<Rig>;settings:AppSettings})=>Promise<void>):Promise<void> {
  const previous=globalThis.fetch,traces:GenerationTrace[]=[];
  const settings:AppSettings={language:'fr',ownedDevices:['headrush'],revision:0,ai:{provider:'manual',openaiModel:'unused',anthropicModel:'unused',webSearch:true}};
  configureAISettings({settings:()=>settings,key:()=>''});
  configureGenerationTracing(async trace=>{traces.push(trace);},{required:true});
  globalThis.fetch=(async()=>{throw new Error('Manual mode must never reach the network');}) as typeof fetch;
  try{await run({traces,settings,sessions:new ManualSessions<Rig>(text=>{extractCandidateJson(text);})});}
  finally{globalThis.fetch=previous;configureGenerationTracing(undefined);configureAISettings(undefined);}
}
const reference=(transport:ManualTransport)=>generateRigManually({description:'Start me up, Rolling Stones',kind:'song',target:'reference'},[],equipment,undefined,[],undefined,transport);
const headrush=(transport:ManualTransport)=>{
  const original=source();
  return generateRigManually({description:'Adapter pour HeadRush',kind:'song',target:'headrush',variant:'internal',rig:adaptationDraft(original,'headrush','internal')},[],equipment,undefined,[],undefined,transport,original);
};

test('compact catalogue writes every key, bound and choice beside its model',()=>{
  for(const models of [REFERENCE_CATALOG,headrushEquipment()]){
    const {equipment:{byCategory},catalogueDefinitions:{defaultRange,choiceLists}}=packEquipmentCompact(models);
    const rows=new Map(Object.entries(byCategory).flatMap(([category,items])=>Object.entries(items).map(([id,[name,settings]])=>[id,{category,name,settings}] as const)));
    assert.equal(rows.size,models.length);
    for(const model of models){
      const row=rows.get(model.id)!;
      assert.equal(row.name,model.name);assert.equal(row.category,model.category||'Autre');
      const controls=row.settings?row.settings.split('; '):[];
      assert.equal(controls.length,model.parameters.length,model.id);
      model.parameters.forEach((parameter,index)=>{
        const control=controls[index],where=`${model.id} ${parameter.key}`;
        assert.ok(control.startsWith(`${parameter.key}${parameter.required?'*':''}=${parameter.default}`),where);
        if(typeof parameter.default==='number'){
          const range=/(-?[\d.e-]+)\.\.(-?[\d.]+)/.exec(control.includes('..')?control:defaultRange)!;
          assert.deepEqual([Number(range[1]),Number(range[2])],[parameter.min,parameter.max],where);
        }
        if(parameter.options){
          const reference=/\[(E\d+)[,\]]/.exec(control);
          if(reference)assert.deepEqual(choiceLists[reference[1]],parameter.options,where);
          else assert.ok(control.includes(`[${parameter.options.join(' | ')}`),where);
        }
        if(parameter.visibleWhen)assert.ok(control.includes(`si ${parameter.visibleWhen.key}=`),where);
      });
    }
  }
});

test('manual status is distinct from an unconfigured provider and automatic generation stays refused',()=>manual(async()=>{
  assert.deepEqual({configured:aiStatus().configured,manual:aiStatus().manual},{configured:false,manual:true});
  await assert.rejects(generateRig({description:'x',kind:'sound',target:'reference'},[],equipment));
}));

test('reference design: one prompt, one pasted answer, a validated rig and an unredacted trace',()=>manual(async({sessions,traces})=>{
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  assert.equal(step.stage,'design');assert.equal(step.chars,step.prompt.length);
  assert.ok(step.prompt.includes('Start me up, Rolling Stones'));
  assert.ok(step.prompt.length<130_000,`${step.prompt.length} characters`);
  const done=await sessions.answer(step.sessionId,fenced(design()));
  assert.equal(done.status,'done');if(done.status!=='done')return;
  assert.equal(done.value.name,'Pasted design');assert.equal(done.value.blocks[0].equipmentId,amp.id);
  assert.ok(JSON.stringify(done.value).includes('https://example.org/rig-rundown'));
  assert.ok(!JSON.stringify(done.value).includes('javascript:'));
  assert.equal(traces.length,1);assert.equal(traces[0].status,'accepted');
  assert.ok(JSON.stringify(traces[0]).includes('Pasted design'),'an empty key must not redact the archived answer');
}));

test('HeadRush adaptation: an out-of-range setting becomes a small correction prompt in the same session',()=>manual(async({sessions,traces})=>{
  const step=await sessions.start(headrush);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  assert.ok(step.prompt.length<130_000,`${step.prompt.length} characters`);
  const valid=defaults('headrush:Tri Fuzz');
  const correction=await sessions.answer(step.sessionId,fenced(fuzz({...valid,Volume:9999})));
  assert.equal(correction.status,'prompt');if(correction.status!=='prompt')return;
  assert.equal(correction.sessionId,step.sessionId);assert.equal(correction.stage,'correction');
  assert.ok(correction.prompt.includes('Volume'));
  assert.ok(correction.prompt.length<step.prompt.length/2,`${correction.prompt.length} of ${step.prompt.length} characters`);
  const done=await sessions.answer(step.sessionId,fenced(fuzz(valid)));
  assert.equal(done.status,'done');if(done.status!=='done')return;
  assert.equal(done.value.blocks[0].equipmentId,'headrush:Tri Fuzz');
  assert.deepEqual(traces.map(trace=>trace.status),['rejected','accepted']);
}));

test('a paste without JSON keeps the same prompt pending instead of ending the exchange',()=>manual(async({sessions,traces})=>{
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  await assert.rejects(sessions.answer(step.sessionId,'   '),/Collez la réponse/);
  const refused=await sessions.answer(step.sessionId,'```json\n{"name":"tronqué","blocks":[');
  assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
  assert.equal(refused.prompt,step.prompt);assert.match(refused.rejected??'',/JSON/);assert.equal(traces.length,0);
  assert.equal((await sessions.answer(step.sessionId,fenced(design()))).status,'done');
}));

test('cancelling, replacing and expiring a session release the generation lock',()=>manual(async({sessions})=>{
  const first=await sessions.start(reference);
  await sessions.cancel(first.sessionId);
  await assert.rejects(sessions.answer(first.sessionId,fenced(design())),/expirée ou remplacée/);
  const second=await sessions.start(reference),third=await sessions.start(reference);
  await assert.rejects(sessions.answer(second.sessionId,fenced(design())),/expirée ou remplacée/);
  assert.equal((await sessions.answer(third.sessionId,fenced(design()))).status,'done');
  const short=new ManualSessions<Rig>(undefined,5),expired=await short.start(reference);
  await new Promise(resolve=>setTimeout(resolve,40));
  await assert.rejects(short.answer(expired.sessionId,fenced(design())),/expirée/);
  const last=await sessions.start(reference);
  assert.equal(last.status,'prompt');await sessions.cancel(last.sessionId);
}));

const inventedAnswer=()=>readFile(new URL('./data/manual-answer-invented-equipment.txt',import.meta.url),'utf8');

test('a real answer with invented models and keys lists every fault once, then completes',()=>manual(async({sessions,traces})=>{
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  const correction=await sessions.answer(step.sessionId,await inventedAnswer());
  assert.equal(correction.status,'prompt');if(correction.status!=='prompt')return;
  assert.equal(correction.stage,'correction');assert.equal(correction.sessionId,step.sessionId);
  const problems=correction.problems!.join('\n');
  assert.match(problems,/blocks\[4\] : equipmentId « ref-mxr-carboncopy » absent du catalogue\. Modèles proches : mxr-carboncopy /);
  assert.match(problems,/blocks\[1\] : Paramètre inconnu : gain .*preamp/);
  assert.match(problems,/blocks\[2\] : Paramètre inconnu : cabType/);assert.match(problems,/blocks\[2\] : Paramètre inconnu : model/);
  assert.match(problems,/blocks\[3\] : Paramètre inconnu : reverb/);
  assert.doesNotMatch(problems,/blocks\[0\]/,'the valid Tube Screamer is not reported');
  assert.doesNotMatch(problems,/blockDecisions/,'decisions nested in their block are lifted, not refused');
  assert.ok(correction.prompt.includes('"mxr-carboncopy":['),'the replacement model comes with its controls');
  assert.ok(correction.prompt.length<40_000,`${correction.prompt.length} characters`);
  // The model may replace the invented block: a refused identity cannot be kept.
  const answer=extractCandidateJson(await inventedAnswer()) as {blocks:Array<Record<string,unknown>>};
  answer.blocks[1].settings=defaults('marshall-jcm800');answer.blocks[2].settings={onaxis:true};answer.blocks[3].settings={mix:3,decay:5};
  answer.blocks[4]={...answer.blocks[4],equipmentId:'mxr-carboncopy',settings:{}};
  const done=await sessions.answer(step.sessionId,fenced(answer));
  assert.equal(done.status,'done',done.status==='prompt'?done.problems?.join('\n'):'');if(done.status!=='done')return;
  assert.deepEqual(done.value.blocks.map(block=>block.equipmentId),['ibanez-ts808','marshall-jcm800','ref-headrush-cab-4x12-green-25w','ref-valeton-reverb-hall','mxr-carboncopy']);
  assert.deepEqual(traces.map(trace=>trace.status),['rejected','accepted']);
}));

test('any faulty answer gets another round, as many times as needed',()=>manual(async({sessions})=>{
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  const {blockDecisions:_decisions,...undecided}=design() as Record<string,unknown>;
  const block=(design() as {blocks:Array<Record<string,unknown>>}).blocks[0];
  let round=step.round;
  for(const [answer,expected] of [
    [{},/sans chaîne/],[{...design(),blocks:['ampli']},/objet attendu/],[undecided,/blockIndex 0, 0 reçue/],
    [{...design(),blocks:[{...block,enabled:undefined}]},/Activation de bloc invalide/],
    [{...design(),name:''},/Nom invalide/],
  ] as const){
    const refused=await sessions.answer(step.sessionId,fenced(answer));
    assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
    assert.match(refused.problems!.join('\n'),expected);assert.equal(refused.round,++round);
  }
  assert.equal((await sessions.answer(step.sessionId,fenced(design()))).status,'done');
}));

test('an invented comparison is dropped and disclosed without costing a round',()=>manual(async({sessions,traces})=>{
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  const answer=design() as unknown as {blockDecisions:Array<Record<string,unknown>>};
  answer.blockDecisions[0]={blockIndex:0,reason:'Ampli britannique adapté au crunch demandé.',alternatives:[{equipmentId:'ref-invented-amp',settings:{},reason:'Un modèle qui n’existe pas au catalogue.'}]};
  assert.equal((await sessions.answer(step.sessionId,fenced(answer))).status,'done');
  assert.match(JSON.stringify(traces[0].selection.blockDecisions),/hors catalogue écartée/);
}));

test('a HeadRush answer with an invented module proposes real ones and accepts the replacement',()=>manual(async({sessions})=>{
  const step=await sessions.start(headrush);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  const invented=fuzz(defaults('headrush:Tri Fuzz')) as {blocks:Array<Record<string,unknown>>};
  invented.blocks[0].equipmentId='headrush:TriFuzz Pedal';
  const refused=await sessions.answer(step.sessionId,fenced(invented));
  assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
  assert.match(refused.problems!.join('\n'),/headrush:Tri Fuzz \(/);
  assert.equal((await sessions.answer(step.sessionId,fenced(fuzz(defaults('headrush:Tri Fuzz'))))).status,'done');
}));

test('an adaptation the model declares impossible ends with its explanation',()=>manual(async({sessions})=>{
  const step=await sessions.start(headrush);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  await assert.rejects(sessions.answer(step.sessionId,fenced({unavailableReason:'Aucun modèle interne ne convient à ce son.'})),/Variante indisponible/);
  const next=await sessions.start(reference);assert.equal(next.status,'prompt');await sessions.cancel(next.sessionId);
}));

test('NAM adaptation: an invented capture is refused with the installed ones, then resolved exactly',()=>manual(async({sessions})=>{
  const reader='headrush:Neural Amp Modeler',original=source();
  const captures=['studio:headrush:first','studio:headrush:second'].map((id,index):ToneResource=>({id,name:`Capture ${index+1}`,kind:'nam',role:'amp_cab',description:'British crunch capture.',url:'',retrievedAt:'2026-12-25T00:00:00Z',
    metadata:{},bindings:[{target:'headrush',confirmed:true,fileName:`Neural Amp Modeler/User/capture-${index+1}.nam`}]}));
  const step=await sessions.start(transport=>generateRigManually({description:'Adapter pour HeadRush',kind:'song',target:'headrush',variant:'nam',rig:adaptationDraft(original,'headrush','nam')},captures,equipment,undefined,[],undefined,transport,original));
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  assert.ok(step.prompt.includes('NAM_001'));assert.ok(!step.prompt.includes(captures[0].id));
  const answer=(resourceId:string)=>fenced({name:'Pasted NAM',description:'Crunch',tags:[],notes:'',sources:[],
    blocks:[{equipmentId:reader,name:'Capture',enabled:true,settings:{Doubling:false},resourceId}],
    blockDecisions:[{blockIndex:0,reason:'Capture britannique adaptée au crunch demandé.',alternatives:[{equipmentId:reader,resourceId:'NAM_002',settings:{Doubling:false},reason:'Seconde capture disponible, moins proche du son demandé.'}]}]});
  const refused=await sessions.answer(step.sessionId,answer('NAM_099'));
  assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
  assert.match(refused.problems!.join('\n'),/NAM_099.*NAM_001/);assert.ok(!refused.prompt.includes(captures[0].id));
  const done=await sessions.answer(step.sessionId,answer('NAM_001'));
  assert.equal(done.status,'done',done.status==='prompt'?done.problems?.join('\n'):'');if(done.status!=='done')return;
  assert.equal(done.value.blocks[0].resourceId,captures[0].id);
}));

test('an LLM repeating its invented settings is reported, and RigStudio can finish by itself',()=>manual(async({sessions,traces})=>{
  const answer=(await inventedAnswer()).replaceAll('ref-mxr-carboncopy','mxr-carboncopy');
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  await assert.rejects(sessions.acceptRepair(step.sessionId),/Aucune correction automatique/);
  const correction=await sessions.answer(step.sessionId,answer);
  assert.equal(correction.status,'prompt');if(correction.status!=='prompt')return;
  assert.deepEqual(correction.repairs,['JCM800 2203 : « gain » lu comme « preamp » (6)','1960A (Celestion G12-H "Greenback") · 4x12 : « cabType » retiré',
    '1960A (Celestion G12-H "Greenback") · 4x12 : « model » retiré','Hall : « reverb » retiré','Carbon Copy : « feedback » lu comme « regen » (6)']);
  assert.ok(correction.prompt.trimEnd().endsWith(correction.problems!.at(-1)!),'the faults close the prompt');
  const repeated=await sessions.answer(step.sessionId,`Voici la version corrigée :\n${answer}`);
  assert.equal(repeated.status,'prompt');if(repeated.status!=='prompt')return;
  assert.match(repeated.rejected!,/identique à la précédente/);assert.equal(repeated.round,correction.round);assert.equal(traces.length,1);
  const done=await sessions.acceptRepair(step.sessionId);
  assert.equal(done.status,'done');if(done.status!=='done')return;
  const amp=done.value.blocks[1],original=(extractCandidateJson(answer) as {blocks:Array<{settings:Record<string,Setting>}>}).blocks[1].settings;
  assert.equal(amp.settings.preamp,original.gain);assert.equal(amp.settings.middle,original.middle,'valid settings are kept');
  assert.match(done.value.notes,/Réponse IA corrigée par RigStudio.*« gain » lu comme « preamp »/);
}));

test('an impossible value returns to the catalogue default, a model resembling nothing is never replaced',()=>manual(async({sessions})=>{
  const step=await sessions.start(headrush),valid=defaults('headrush:Tri Fuzz');
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  const invented=fuzz(valid) as {blocks:Array<Record<string,unknown>>};
  Object.assign(invented.blocks[0],{equipmentId:'headrush:Quantum Zapper',name:'Quantum Zapper'});
  const refused=await sessions.answer(step.sessionId,fenced(invented));
  assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
  assert.equal(refused.repairs,undefined);
  const range=await sessions.answer(step.sessionId,fenced(fuzz({...valid,Volume:9999})));
  assert.equal(range.status,'prompt');if(range.status!=='prompt')return;
  assert.deepEqual(range.repairs,[`HeadRush Tri Fuzz : « Volume » remis à ${valid.Volume} au lieu de 9999`]);
  const done=await sessions.acceptRepair(step.sessionId);
  assert.equal(done.status,'done');if(done.status!=='done')return;
  assert.equal(done.value.blocks[0].settings.Volume,valid.Volume);
}));

test('an answer mixing an invented model and misnamed settings is finished in one click, without another prompt',()=>manual(async({sessions})=>{
  const answer=await readFile(new URL('./data/manual-answer-mixed-faults.txt',import.meta.url),'utf8');
  const step=await sessions.start(reference);
  assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
  const refused=await sessions.answer(step.sessionId,answer);
  assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
  assert.deepEqual(refused.repairs,['JCM800 2203 : « gain » lu comme « preamp » (6)',
    'modèle « ref-headrush-revalver-cab-greenback-412 » remplacé par 1960A (Celestion G12-H "Greenback") · 4x12',
    '1960A (Celestion G12-H "Greenback") · 4x12 : « cabType » retiré','1960A (Celestion G12-H "Greenback") · 4x12 : « model » retiré','Hall : « reverb » retiré']);
  const done=await sessions.acceptRepair(step.sessionId);
  assert.equal(done.status,'done',done.status==='prompt'?done.problems?.join('\n'):'');if(done.status!=='done')return;
  assert.deepEqual(done.value.blocks.map(block=>block.equipmentId),['ref-ross-compressor','ibanez-ts808','marshall-jcm800','ref-headrush-cab-4x12-green-25w','ref-valeton-reverb-hall','mxr-carboncopy']);
  assert.match(done.value.notes,/remplacé par 1960A/);
}));

test('a misnamed setting is never carried over a value already chosen or out of range',()=>manual(async({sessions})=>{
  for(const settings of [{gain:6,preamp:3},{gain:600}]){
    const proposal=design() as {blocks:Array<{settings:Record<string,unknown>}>};
    proposal.blocks[0].settings=settings;
    const step=await sessions.start(reference);
    assert.equal(step.status,'prompt');if(step.status!=='prompt')return;
    const refused=await sessions.answer(step.sessionId,fenced(proposal));
    assert.equal(refused.status,'prompt');if(refused.status!=='prompt')return;
    assert.deepEqual(refused.repairs,['JCM800 2203 : « gain » retiré']);
  }
  await sessions.cancelCurrent();
}));
