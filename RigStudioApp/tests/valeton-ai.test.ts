import test from 'node:test';
import { withDecisions } from './ai-fixtures.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Equipment, Rig } from '../src/domain.js';
import { configureAISettings, generateRig, generateRigManually } from '../electron/ai.js';
import { normalizePastedProposal, readSettingLabels, shortenValetonName } from '../electron/ai-manual-proposal.js';
import { composeValetonPrst, crc16, decodeValetonPrst, localDeviceEquipment, validatePrst,
  valetonDonorEquipmentIds, type ValetonDonor } from '../electron/devices.js';
import definitions from '../electron/valeton-catalog.json';

const equipment=localDeviceEquipment();
const model=(module:number,name:string)=>definitions.models.find(item=>item.module===module&&item.name===name)!;
const amp=model(4,'UK 800'),alternateAmp=model(4,'UK 50+'),cab=model(6,'UK Vintage 4x12'),room=model(10,'Room');
const volume=definitions.models.find(item=>item.module===11)!;
const id=(item:typeof amp)=>`valeton:${item.module}:${item.uid}`;
function fixture(selected:typeof amp[]=[],slot=0):Buffer {
  const bytes=Buffer.alloc(1128);
  for(const [position,value] of [[0,0x3011],[2,1124],[8,0x3010],[10,1112],[12,0x1500],
    [16,0xffff],[18,12],[32,0x3020],[34,80],[116,0x3030],[118,828],[948,0x3050],[950,12],
    [964,0x3060],[966,112],[1080,0x3070],[1082,4],[1088,0x3080],[1090,36]]) bytes.writeUInt16LE(value,position);
  bytes.writeUInt16LE(slot,4);bytes.write('SOURCE',44,'ascii');
  let mask=0;
  for(let module=0;module<12;module++) {
    bytes[120+module]=module;
    const chosen=selected.find(item=>item.module===module)??(module===11?volume:model(module,'None'));
    assert.ok(chosen);
    const start=132+68*module;bytes.writeUInt32LE(chosen.uid,start+4);
    for(const parameter of chosen.parameters) bytes.writeFloatLE(parameter.value,start+8+4*parameter.index);
    if(selected.includes(chosen)) {bytes.writeUInt16LE(1,start);mask|=1<<module;}
  }
  bytes.writeUInt32LE(mask,1092);
  const covered=Buffer.from(bytes.subarray(12,1124));covered.fill(0,2,4);bytes.writeUInt16BE(crc16(covered),14);
  return validatePrst(bytes);
}
function donor(bytes:Buffer,index:number):ValetonDonor {
  return {sha256:createHash('sha256').update(bytes).digest('hex'),dataBase64:bytes.toString('base64'),fileName:`fixture-${index}.prst`,modelIds:[]};
}
function output(blocks:unknown[],name='UKPUNK'):Record<string,unknown> {
  return {name,description:'British punk guitar',tags:['punk'],notes:'Proposition de réglages à écouter.',blocks};
}
function response(candidate:unknown):Response {
  return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(candidate))}]}]}));
}
async function withFakeProvider(run:()=>Promise<void>):Promise<void> {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-valeton-ai-'));
  const previous={fetch:globalThis.fetch,config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE,key:process.env.OPENAI_API_KEY};
  try {
    process.env.FRETWISE_CONFIG_DIR=directory;process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(directory,'secrets.json');delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory,'rig-ai.json'),JSON.stringify({mode:'openai',openai_model:'fixture-model',web_search:false}));
    writeFileSync(join(directory,'secrets.json'),JSON.stringify({OPENAI_API_KEY:'fixture-private-key'}));
    await run();
  } finally {
    globalThis.fetch=previous.fetch;
    for(const [name,value] of [['FRETWISE_CONFIG_DIR',previous.config],['FRETWISE_RIG_AI_SECRETS_FILE',previous.secrets],['OPENAI_API_KEY',previous.key]]) {
      if(value===undefined)delete process.env[name!];else process.env[name!]=value;
    }
    rmSync(directory,{recursive:true,force:true});
  }
}

test('empty source plus 200 real PRST donor records supplies playable models and compiles a nonempty candidate',()=>withFakeProvider(async()=>{
  const source=fixture(),draft=decodeValetonPrst(source);
  draft.blocks=draft.blocks.slice(0,5);draft.name='UKPUNK';draft.notes='Ancienne réponse incorrecte : catalogue limité à None.';
  draft.adaptation={sourceRigId:'original-punk',sourceName:'British punk',sourceRevision:3,target:'valeton',adaptedAt:new Date().toISOString()};
  const donors=Array.from({length:200},(_,index)=>donor(fixture([index%2?alternateAmp:amp,cab,room],index),index));
  const allowed=valetonDonorEquipmentIds(donors);let requests=0;
  globalThis.fetch=(async(_url,options)=>{
    requests++;const request=JSON.parse(String(options?.body));const prompt=JSON.parse(request.input[0].content);
    assert.equal(prompt.target,'valeton');
    assert.ok(Buffer.byteLength(request.input[0].content)<512*1024);
    assert.equal(prompt.rig.native.dataBase64,undefined);
    assert.ok(!JSON.stringify(prompt).includes(draft.native!.dataBase64));
    assert.deepEqual(new Set(prompt.equipment.map((item:Equipment)=>item.id)),new Set([id(amp),id(alternateAmp),id(cab),id(room),id(volume)]));
    assert.ok(prompt.equipment.every((item:Equipment)=>!item.name.includes('None')&&item.parameters.length>0));
    assert.match(request.instructions,/au moins un bloc sonore enabled:true/);
    assert.match(request.instructions,/ne remplacent jamais equipment/);
    const blocks=[amp,cab,room].map(item=>{
      const definition=prompt.equipment.find((entry:Equipment)=>entry.id===id(item));
      const settings=Object.fromEntries(definition.parameters.map((parameter:{key:string;default:number})=>[parameter.key,parameter.default]));
      if(item===amp) settings['0']=61;
      return {equipmentId:id(item),name:item.name,enabled:true,settings};
    });
    return response({...output(blocks),adaptation:{sourceRigId:'provider-forged'}});
  }) as typeof fetch;
  const generated=await generateRig({description:'Punk britannique dynamique',kind:'genre',rig:draft,target:'valeton'},[],equipment,allowed,undefined,donors);
  assert.equal(requests,1);assert.equal(generated.blocks.length,3);assert.ok(generated.blocks.every(block=>block.enabled));
  assert.deepEqual(generated.adaptation,draft.adaptation);
  const compiled=composeValetonPrst(generated,source,{name:'UKPUNK',slot:105},donors.map(item=>Buffer.from(item.dataBase64,'base64')));
  assert.equal(validatePrst(compiled).readUInt32LE(1092),(1<<4)|(1<<6)|(1<<10));
  assert.equal(compiled.readFloatLE(132+68*4+8),61);
  assert.equal(draft.native!.dataBase64,source.toString('base64'));
}));

test('a prior all-None draft cannot hide usable models in its immutable source',()=>withFakeProvider(async()=>{
  const source=fixture([amp,cab]),draft=decodeValetonPrst(source);
  draft.blocks=decodeValetonPrst(fixture()).blocks.slice(0,5);
  globalThis.fetch=(async(_url,options)=>{
    const prompt=JSON.parse(JSON.parse(String(options?.body)).input[0].content);
    assert.deepEqual(new Set(prompt.equipment.map((item:Equipment)=>item.id)),new Set([id(amp),id(cab),id(volume)]));
    assert.ok(prompt.sourcePreset.blocks.some((block:{equipmentId:string})=>block.equipmentId===id(amp)));
    return response(output([{equipmentId:id(amp),name:'UK 800',enabled:true,settings:{'0':57}}]));
  }) as typeof fetch;
  const result=await generateRig({description:'Corriger le brouillon vide',kind:'sound',rig:draft,target:'valeton'},[],equipment);
  assert.equal(result.blocks[0].settings['0'],57);
}));

test('empty-only source and unproven donor IDs refuse before any provider call',()=>withFakeProvider(async()=>{
  globalThis.fetch=(async()=>{assert.fail('Provider must not be contacted for an empty catalogue');}) as typeof fetch;
  await assert.rejects(generateRig({description:'Son punk',kind:'sound',rig:decodeValetonPrst(fixture()),target:'valeton'},[],equipment,[id(amp)]),/Aucun modèle sonore GP-150/);
}));

test('duplicate GP-150 modules receive one explicit musical correction and compile',()=>withFakeProvider(async()=>{
  const bytes=fixture([amp,cab]),source=decodeValetonPrst(bytes);
  const block=(item:typeof amp)=>({equipmentId:id(item),name:item.name,enabled:true,settings:{}});
  let calls=0;
  globalThis.fetch=(async(_url,options)=>{
    calls++;const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
    assert.equal(prompt.modulePolicy.uniqueModule,true);
    if(calls===1)return response(output([block(amp),block(amp),block(cab)]));
    assert.deepEqual(prompt.parameterCorrection.valetonModules,['4']);
    assert.equal(request.tools,undefined);
    return response({...output([block(amp),block(cab)]),moduleResolutions:[{module:'4',reason:'Un seul ampli UK 800 combine les deux étages de crunch demandés ; le second étage ne peut pas être reproduit séparément.'}]});
  }) as typeof fetch;
  const result=await generateRig({description:'ZZ Top boogie crunch',kind:'song',target:'valeton',rig:source},[],equipment);
  assert.equal(calls,2);assert.equal(result.blocks.length,2);assert.match(result.notes,/second étage/);
  assert.equal(decodeValetonPrst(composeValetonPrst(result,bytes,{name:'ZZTOP',slot:8})).blocks.filter(block=>block.enabled).length,2);
}));

test('GP-150 correction cannot loop, silently omit conflicts, or remove unrelated blocks',()=>withFakeProvider(async()=>{
  const source=decodeValetonPrst(fixture([amp,cab]));
  const blocks=[amp,amp,cab].map(item=>({equipmentId:id(item),name:item.name,enabled:true,settings:{}}));
  for(const mode of ['repeat','silent','unrelated']) {
    let calls=0;globalThis.fetch=(async()=>{
      calls++;if(calls===1||mode==='repeat')return response(output(blocks));
      return response(output(mode==='silent'?[blocks[0],blocks[2]]:[blocks[0]]));
    }) as typeof fetch;
    await assert.rejects(generateRig({description:'ZZ Top boogie',kind:'song',target:'valeton',rig:source},[],equipment),/compromis|préserver/);
    assert.equal(calls,2);
  }
}));

test('observed ZZ Top PRE compressor and drive collision moves drive to free DST without losing effects',()=>withFakeProvider(async()=>{
  const comp=definitions.models.find(item=>item.module===0&&item.uid===0)!;
  const preDrive=definitions.models.find(item=>item.module===0&&item.uid===50331657)!;
  const dstDrive=definitions.models.find(item=>item.module===2&&item.uid===50331657)!;
  assert.ok(comp&&preDrive&&dstDrive);
  const bytes=fixture([comp,amp,cab]),source=decodeValetonPrst(bytes);
  const donors=[donor(fixture([preDrive,dstDrive]),0)];
  const block=(item:typeof amp)=>({equipmentId:id(item),name:item.name,enabled:true,settings:{}});
  let calls=0;
  globalThis.fetch=(async()=>{
    calls++;return response(calls===1?output([comp,preDrive,amp,cab].map(block)):{...output([comp,dstDrive,amp,cab].map(block)),moduleResolutions:[{module:'0',reason:'Le compresseur reste PRE et le drive est déplacé vers DST pour conserver les deux rôles avant ampli.'}]});
  }) as typeof fetch;
  const result=await generateRig({description:'Boogie country-rock façon ZZ Top',kind:'song',target:'valeton',rig:source},[],equipment,[],undefined,donors);
  assert.equal(calls,2);assert.deepEqual(result.blocks.map(item=>item.equipmentId),[comp,dstDrive,amp,cab].map(id));
  const exported=composeValetonPrst(result,bytes,{name:'ZZTOP',slot:8},donors.map(item=>Buffer.from(item.dataBase64,'base64')));
  assert.equal(decodeValetonPrst(exported).blocks.filter(block=>block.enabled).length,4);
  calls=0;
  globalThis.fetch=(async()=>{
    calls++;return response(calls===1?output([comp,preDrive,amp,cab].map(block)):{...output([preDrive,amp,cab].map(block)),moduleResolutions:[{module:'0',reason:'Compresseur supprimé pour libérer PRE, même si un overdrive DST est disponible.'}]});
  }) as typeof fetch;
  await assert.rejects(generateRig({description:'Boogie country-rock façon ZZ Top',kind:'song',target:'valeton',rig:source},[],equipment,[],undefined,donors),/conserver compresseur et overdrive/);
  assert.equal(calls,2);
}));

test('all-None, all-disabled, unavailable models and invalid native settings are rejected',()=>withFakeProvider(async()=>{
  const source=decodeValetonPrst(fixture([amp,cab]));
  const enabled={equipmentId:id(amp),name:'UK 800',enabled:true,settings:{'0':57}};
  const cases:Array<[unknown,RegExp]>=[
    [output(decodeValetonPrst(fixture()).blocks.slice(0,5)),/Proposition GP-150 vide/],
    [output([{...enabled,enabled:false}]),/Proposition GP-150 vide/],
    [output([{equipmentId:id(volume),name:'Volume',enabled:true,settings:{}}]),/Proposition GP-150 vide/],
    [output([{...enabled,equipmentId:id(alternateAmp)}]),/absent du catalogue/],
    [output([{...enabled,settings:{'15':50}}]),/Paramètre inconnu/],
    [output([enabled],'TOO LONG NAME'),/Nom IA GP-150/],
  ];
  for(const [candidate,error] of cases) {
    globalThis.fetch=(async()=>response(candidate)) as typeof fetch;
    await assert.rejects(generateRig({description:'Son punk',kind:'sound',rig:source,target:'valeton'},[],equipment),error);
  }
}));

test('a GP-150 control written by its label is read as its numeric key, never guessed',()=>{
  const model={id:'valeton:0:1',name:'Blues OD',manufacturer:'',category:'',description:'',targets:['valeton'],
    parameters:[{key:'0',label:'Gain',default:0},{key:'1',label:'Tone',default:50},{key:'2',label:'Volume',default:50}]};
  const read=(settings:Record<string,unknown>)=>{
    const proposal={blocks:[{equipmentId:model.id,settings}],blockDecisions:[{blockIndex:0,alternatives:[{equipmentId:model.id,settings:{Tone:3}}]}]};
    readSettingLabels(proposal,[model]);
    assert.deepEqual(proposal.blockDecisions[0].alternatives[0].settings,{'1':3});
    return proposal.blocks[0].settings;
  };
  assert.deepEqual(read({Gain:12,' tone ':40,'2':60}),{'0':12,'1':40,'2':60});
  assert.deepEqual(read({Drive:12}),{Drive:12},'Another word is left to the strict check.');
  assert.deepEqual(read({'0':5,Gain:12}),{'0':5,Gain:12},'A value already chosen is never overwritten.');
  assert.deepEqual(read({gain:5,Gain:12}),{gain:5,Gain:12},'Two values for one control are never merged.');
  assert.deepEqual(normalizePastedProposal({blocks:[],blockDecisions:[{noAlternativeReason:'Seul modèle.'}]}).blockDecisions,
    [{noAlternativeReason:'Seul modèle.',alternatives:[]}]);
});

test('a pasted GP-150 answer with a long name is shortened and disclosed, never refused',async()=>{
  const cases:Array<[string,string]>=[['Start Me Up - Rolling Stones (Keith Richards)','Start Me'],['Overdrive','Overdriv'],['Été 69 !','Ete 69 !'],['UKPUNK','UKPUNK'],['夜','RIG'],['Rock - Punk','Rock']];
  for(const [name,expected] of cases){
    const proposal:Record<string,unknown>={name,notes:'Notes.'};shortenValetonName(proposal);
    assert.equal(proposal.name,expected);
    if(name===expected)assert.equal(proposal.notes,'Notes.');else assert.ok(String(proposal.notes).includes(`« ${name} »`));
  }
  const draft=decodeValetonPrst(fixture([amp,cab,room]));
  configureAISettings({settings:()=>({language:'fr',ownedDevices:['valeton'],revision:0,ai:{provider:'manual',openaiModel:'x',anthropicModel:'x',webSearch:false}}),key:()=>''});
  try {
    const long='Start Me Up - Rolling Stones (Keith Richards)',asked:string[][]=[];
    const paste=(blocks:unknown[])=>JSON.stringify(withDecisions(output(blocks,long)));
    const block=(item:typeof amp)=>({equipmentId:id(item),name:item.name,enabled:true,settings:{}});
    const answers=[paste([block(amp),block(amp),{...block(room),settings:{'99':1}}]),paste([block(amp),block(cab)])];
    const result=await generateRigManually({description:'Start me up',kind:'song',rig:draft,target:'valeton'},[],equipment,undefined,[],undefined,
      async request=>{asked.push(request.problems??[]);return answers.shift()!;});
    assert.equal(asked.length,2);
    assert.ok(asked[1].some(problem=>/99/.test(problem))&&asked[1].some(problem=>/Conflits : 4/.test(problem)),'every fault in one round');
    assert.equal(result.name,'Start Me');assert.ok(result.notes.includes(long));
  } finally {configureAISettings(undefined);}
});
