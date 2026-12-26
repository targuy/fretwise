import test from 'node:test';
import { withDecisions } from './ai-fixtures.js';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adaptationDraft, inferDesignTarget, valetonExportIssue, withValetonSource } from '../src/rig-workflow.js';
import { client } from '../src/client.js';
import { newRig, type Equipment, type Rig } from '../src/domain.js';
import { generateRig } from '../electron/ai.js';
import { crc16, decodeValetonPrst, exportDevice, localDeviceEquipment, validatePrst } from '../electron/devices.js';

function sourceRig(): Rig {
  const bytes = Buffer.alloc(1128);
  for (const [position, value] of [[0,0x3011],[2,1124],[8,0x3010],[10,1112],[12,0x1500],
    [16,0xffff],[18,12],[32,0x3020],[34,80],[116,0x3030],[118,828],[948,0x3050],[950,12],
    [964,0x3060],[966,112],[1080,0x3070],[1082,4],[1088,0x3080],[1090,36]]) bytes.writeUInt16LE(value, position);
  bytes.writeUInt16LE(17,4); bytes.write('SOURCE',44,'ascii');
  for(let module=0;module<12;module++) {
    bytes[120+module]=module; bytes.writeUInt32LE(0x06000003,132+68*module+4);
  }
  bytes.writeUInt16LE(1,268); bytes.writeUInt32LE(0x03000000,272);
  bytes.writeFloatLE(40,276); bytes.writeFloatLE(70,280); bytes.writeFloatLE(50,284);
  bytes.writeUInt32LE(1<<2,1092); bytes[1118]=47;
  const covered=Buffer.from(bytes.subarray(12,1124));covered.fill(0,2,4);bytes.writeUInt16BE(crc16(covered),14);
  const source=decodeValetonPrst(bytes);
  return {...source,blocks:source.blocks.filter(block=>block.equipmentId==='valeton:2:50331648')};
}

const reference: Equipment = {id:'reference-amp',name:'Reference amp',manufacturer:'Reference',category:'Amplificateur',description:'',targets:[],parameters:[{key:'gain',label:'Gain',default:5,min:0,max:10}]};
const headrush: Equipment = {...reference,id:'headrush:Fixture amp',targets:['headrush']};
const genericRig = (): Rig => ({...newRig(),name:'Warm',description:'Warm responsive lead',blocks:[{id:'amp',name:'Amp',equipmentId:reference.id,enabled:true,settings:{gain:6}}]});

test('PRST association preserves the current design and clone keeps the saved original independent',()=>{
  const source=sourceRig(),original={...genericRig(),revision:7};
  const attached=withValetonSource(original,source);
  assert.deepEqual({...attached,native:undefined},{...original,native:undefined});
  assert.deepEqual(attached.native,source.native);assert.notEqual(attached.native,source.native);
  assert.equal(inferDesignTarget(attached),'reference');assert.match(valetonExportIssue(attached)!,/Adaptez/);
  assert.match(valetonExportIssue(original)!,/base GP-150/);assert.equal(valetonExportIssue(source),undefined);
  const clone=adaptationDraft(attached);assert.notEqual(clone.id,original.id);assert.equal(clone.revision,0);
  clone.blocks[0].settings.gain=1;assert.equal(original.blocks[0].settings.gain,6);
  assert.deepEqual(clone.native,source.native);assert.notEqual(clone.native,source.native);
});

test('IPC error strips only the Electron rigstudio wrapper and preserves the business message',async()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  let failure="Error invoking remote method 'rigstudio': Error: Associez un PRST source.";
  Object.defineProperty(globalThis,'window',{configurable:true,value:{rigStudio:{call:async()=>{throw new Error(failure);}}}});
  try {
    await assert.rejects(client.exportDevice(genericRig(),'valeton'),error=>error instanceof Error&&error.message==='Associez un PRST source.');
    failure='Autre erreur avec contexte';
    await assert.rejects(client.exportDevice(genericRig(),'valeton'),error=>error instanceof Error&&error.message===failure);
  } finally {if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});

// Lifting an uncertain send is as guarded as the send itself: the main process
// refuses it without an explicit confirmation, so the client must carry one.
test('lifting the HeadRush block carries the explicit confirmation the main process demands',async()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  const calls:Array<{action:string;payload?:unknown}>=[];
  Object.defineProperty(globalThis,'window',{configurable:true,value:{rigStudio:{
    call:async(action:string,payload?:unknown)=>{calls.push({action,payload});return {message:'ok'};}}}});
  try {
    await client.acknowledgeHeadrush();
    assert.deepEqual(calls,[{action:'acknowledgeHeadrush',payload:{confirm:true}}]);
  } finally {if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});

test('AI keeps PRST across reference and HeadRush designs, then recovers source models for GP-150 export',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-source-cycle-'));
  const previous={fetch:globalThis.fetch,config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE,key:process.env.OPENAI_API_KEY};
  const source=sourceRig(),sourceBytes=source.native!.dataBase64;
  const valeton=localDeviceEquipment().find(item=>item.id===source.blocks[0].equipmentId)!;
  const equipment=[reference,headrush,valeton];const targets:string[]=[];
  try {
    process.env.FRETWISE_CONFIG_DIR=directory;process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(directory,'secret.json');
    delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory,'rig-ai.json'),JSON.stringify({mode:'openai',openai_model:'fixture-model',web_search:false}));
    writeFileSync(join(directory,'secret.json'),JSON.stringify({OPENAI_API_KEY:'local-fixture-key'}));
    globalThis.fetch=(async(_url,options)=>{
      const request=JSON.parse(String(options?.body));const prompt=JSON.parse(request.input[0].content);
      targets.push(prompt.target);assert.ok(!JSON.stringify(prompt).includes(sourceBytes));
      const model=prompt.target==='valeton'?valeton:prompt.target==='headrush'?headrush:reference;
      assert.deepEqual(prompt.equipment.map((value:Equipment)=>value.id),[model.id]);
      const candidate={name:'ADAPTED',description:'Warm lead',tags:[],notes:'Fixture',blocks:[{
        equipmentId:model.id,name:model.name,enabled:true,settings:prompt.target==='valeton'?source.blocks[0].settings:{gain:6},
      }]};
      return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(candidate))}]}]}));
    }) as typeof fetch;
    const musical=await generateRig({description:'Describe real equipment',kind:'sound',rig:source,target:'reference'},[],equipment);
    assert.deepEqual(musical.native,source.native);assert.equal(inferDesignTarget(musical),'reference');
    await assert.rejects(exportDevice(musical,'valeton'),/correspondance native/);
    const core=await generateRig({description:'Adapt for Core',kind:'sound',rig:adaptationDraft(musical),target:'headrush'},[],equipment);
    assert.deepEqual(core.native,source.native);assert.equal(inferDesignTarget(core),'headrush');
    const gp=await generateRig({description:'Adapt for GP-150',kind:'sound',rig:adaptationDraft(core),target:'valeton'},[],equipment);
    assert.deepEqual(gp.native,source.native);assert.equal(inferDesignTarget(gp),'valeton');
    assert.deepEqual(targets,['reference','headrush','valeton']);
    const result=await exportDevice(gp,'valeton',{name:'GPBACK',slot:199});
    const exported=validatePrst(result.data!);assert.equal(exported.readUInt16LE(4),199);assert.equal(exported[1118],47);
    assert.equal(gp.native!.dataBase64,sourceBytes);assert.equal(source.native!.slot,17);
  } finally {
    globalThis.fetch=previous.fetch;
    for(const [name,value] of [['FRETWISE_CONFIG_DIR',previous.config],['FRETWISE_RIG_AI_SECRETS_FILE',previous.secrets],['OPENAI_API_KEY',previous.key]]) {
      if(value===undefined)delete process.env[name!];else process.env[name!]=value;
    }
    rmSync(directory,{recursive:true,force:true});
  }
});
