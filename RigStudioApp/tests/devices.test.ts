import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { composeValetonPrst, crc16, decodeValetonPrst, exportDevice, localDeviceEquipment, validatePrst, importValetonDonors, valetonDonorEquipmentIds, isValetonPlayableEquipment, valetonGenerationEquipment, hasValetonSound, type ValetonDonor } from '../electron/devices.js';
import { headrushBinding, prepareHeadrushBinding, headrushEquipment, previewHeadrush, applyHeadrush, exportHeadrushBinding, invalidateHeadrushPreviews, isHeadrushWriting } from '../electron/headrush.js';
import { configureHeadrushRuntime, type HeadRushAction } from '../electron/headrush-runtime.js';
import { probeDevices } from '../electron/devices.js';
import { validateRig } from '../electron/store.js';
import type { Rig, ToneResource } from '../src/domain.js';
import { headrushPreviewRows, headrushOrderedPlacements } from '../src/headrush-preview.js';
import { HEADRUSH_PLACEMENT_POLICY } from '../src/headrush-models.js';

function seal(data: Buffer): Buffer {
  const covered = Buffer.from(data.subarray(12, 1124)); covered.fill(0, 2, 4);
  data.writeUInt16BE(crc16(covered), 14); return data;
}
function fixture(nam = false): Buffer {
  const data = Buffer.alloc(1128);
  for (const [position, value] of [[0,0x3011],[2,1124],[8,0x3010],[10,1112],[12,0x1500],
    [16,0xffff],[18,12],[32,0x3020],[34,80],[116,0x3030],[118,828],[948,0x3050],[950,12],
    [964,0x3060],[966,112],[1080,0x3070],[1082,4],[1088,0x3080],[1090,36]]) data.writeUInt16LE(value, position);
  data.write('TEST',44,'ascii');
  for(let module=0;module<12;module++) {
    data[120+module]=module; data.writeUInt32LE(0x06000003,132+68*module+4);
  }
  const start=132+68*2;
  data.writeUInt16LE(1,start); data.writeUInt32LE(0x03000000,start+4);
  data.writeFloatLE(40,start+8); data.writeFloatLE(70,start+12); data.writeFloatLE(50,start+16);
  data.writeUInt32LE(1<<2,1092);
  data[1118]=47; // Opaque expression/footswitch data must survive.
  if(nam) {
    data.writeUInt32LE(0x10000000,132+68*3+4); data.writeUInt16LE(1,132+68*3);
    for(let i=0;i<6;i++) data.writeFloatLE(50,132+68*3+8+4*i);
    data.writeUInt16LE(1,42); data.writeUInt32LE((1<<2)|(1<<3),1092);
  }
  return seal(data);
}

test('MODBUS independent published check vector',()=>assert.equal(crc16(Buffer.from('123456789')),0x4b37));
test('native no-op preserves every source byte and opaque assignment',()=>{
  const data=fixture(); const rig=decodeValetonPrst(data);
  assert.deepEqual(composeValetonPrst(rig,data),data);
  assert.equal(rig.blocks.length,12);
});
test('PRST identity and setting edits preserve unrelated bytes and original source',()=>{
  const data=fixture(), original=Buffer.from(data), rig=decodeValetonPrst(data);
  rig.blocks[2].settings['0']=73;
  const output=composeValetonPrst(rig,data,{name:'NEW',slot:199});
  assert.deepEqual(data,original); assert.equal(output.readUInt16LE(4),199);
  assert.equal(output.readFloatLE(276),73); assert.equal(output[1118],47);
  const allowed=new Set([4,5,14,15,...Array.from({length:16},(_,i)=>44+i),276,277,278,279]);
  for(let i=0;i<data.length;i++) if(data[i]!==output[i]) assert.ok(allowed.has(i),`Unexpected edit ${i}`);
});
test('deleted module bypasses source and updates mask, no audible leftover',()=>{
  const data=fixture(), rig=decodeValetonPrst(data);
  rig.blocks=rig.blocks.filter(b=>b.equipmentId!=='valeton:2:50331648');
  const output=composeValetonPrst(rig,data);
  assert.equal(output.readUInt16LE(268),0); assert.equal(output.readUInt32LE(1092),0);
});
test('slot and name bounds refused without truncation',()=>{
  const source=fixture(), rig=decodeValetonPrst(source);
  for(const slot of [-1,200,1.5,NaN,Infinity]) assert.throws(()=>composeValetonPrst(rig,source,{slot}),/Slot/);
  for(const name of ['', 'longer than eight', 'éclair', '  ']) assert.throws(()=>composeValetonPrst(rig,source,{name}),/Nom/);
  for(const slot of [0,199]) assert.equal(composeValetonPrst(rig,source,{slot}).readUInt16LE(4),slot);
});
test('corrupt checksum/length/order/mask reject on import',()=>{
  assert.throws(()=>validatePrst(Buffer.alloc(100)),/1128/);
  const broken=fixture(); broken[47]^=1; assert.throws(()=>validatePrst(broken),/Checksum/);
  const order=fixture(); order[120]=11; assert.throws(()=>validatePrst(seal(order)),/Ordre/);
  const mask=fixture(); mask.writeUInt32LE(0,1092); assert.throws(()=>validatePrst(seal(mask)),/Masque/);
});
test('generic equipment cannot produce a misleading renamed native preset',()=>{
  const source=fixture(),rig=decodeValetonPrst(source);rig.blocks[2].equipmentId='ibanez-ts808';
  assert.throws(()=>composeValetonPrst(rig,source),/correspondance native/);
});
test('unknown parameters, invalid ranges, duplicate modules rejected',()=>{
  const source=fixture(),rig=decodeValetonPrst(source);
  rig.blocks[2].settings['0']=101;assert.throws(()=>composeValetonPrst(rig,source),/hors plage/);
  rig.blocks[2].settings['0']=40;rig.blocks[2].settings['14']=1;assert.throws(()=>composeValetonPrst(rig,source),/invalide/);
  delete rig.blocks[2].settings['14']; rig.blocks[1].equipmentId=rig.blocks[2].equipmentId;
  assert.throws(()=>composeValetonPrst(rig,source),/plusieurs fois/);
});
test('NAM slot replacement uses confirmed binding, never inference from URL',()=>{
  const source=fixture(true),rig=decodeValetonPrst(source), block=rig.blocks[3];
  const resource:ToneResource={id:'n',url:'https://www.tone3000.com/tones/sample-1',name:'NAM',kind:'nam',
    description:'',metadata:{},retrievedAt:new Date().toISOString(),bindings:[{target:'valeton',slot:20,confirmed:true}]};
  block.resourceId='n';
  assert.throws(()=>composeValetonPrst(rig,source),/incompatible/);
  const output=composeValetonPrst(rig,source,{resources:[resource]});
  assert.equal(output.readUInt32LE(340),0x10000013); assert.equal(output.readUInt16LE(42),1);
  resource.bindings[0].confirmed=false;assert.throws(()=>composeValetonPrst(rig,source,{resources:[resource]}),/confirmé/);
});
test('NAM cross-slot selection without a resource declaration is rejected',()=>{
  const source=fixture(true),rig=decodeValetonPrst(source);
  rig.blocks[3].equipmentId='valeton:3:268435475';
  assert.throws(()=>composeValetonPrst(rig,source),/Associer une ressource/);
});
test('native source fingerprint protects stored template',async()=>{
  const rig=decodeValetonPrst(fixture());rig.native!.sha256='0'.repeat(64);
  await assert.rejects(exportDevice(rig,'valeton'),/source native stockée/);
});
test('source path import does not modify source file',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-devices-'));
  try {
    const path=join(directory,'source.prst'), source=fixture();await writeFile(path,source);
    const result=await exportDevice(decodeValetonPrst(source),'valeton',{sourcePath:path,name:'FILE',slot:10});
    assert.equal(result.fileName,'FILE.prst');assert.deepEqual(await readFile(path),source);
  } finally {await rm(directory,{recursive:true,force:true});}
});
test('persisted donor bank supports model replacement and preserves complete donor record',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-donors-'));
  try {
    const source=fixture(), donor=fixture();
    donor.writeUInt32LE(0,136);donor.writeFloatLE(20,140);donor.writeFloatLE(50,144);donor[190]=99;seal(donor);
    const path=join(directory,'donor.prst');await writeFile(path,donor);
    const bank=await importValetonDonors([path,path]);assert.equal(bank.length,1);
    assert.ok(valetonDonorEquipmentIds(bank).includes('valeton:0:0'));
    const rig=decodeValetonPrst(source);rig.blocks[0]={...rig.blocks[0],equipmentId:'valeton:0:0',enabled:true,settings:{'0':30,'1':60}};
    await assert.rejects(exportDevice(rig,'valeton'),/Donneur PRST manquant/);
    const output=Buffer.from((await exportDevice(rig,'valeton',{donors:JSON.parse(JSON.stringify(bank))})).data);
    assert.equal(output.readUInt32LE(136),0);assert.equal(output.readFloatLE(140),30);assert.equal(output[190],99);assert.equal(output[1118],source[1118]);
    bank[0].sha256='0'.repeat(64);await assert.rejects(exportDevice(rig,'valeton',{donors:bank}),/Empreinte/);
    await assert.rejects(importValetonDonors(Array(201).fill(path)),/entre 1 et 200/);
    assert.deepEqual(await readFile(path),donor);
  } finally {await rm(directory,{recursive:true,force:true});}
});
function generationDonor(data:Buffer):ValetonDonor {
  return {sha256:createHash('sha256').update(data).digest('hex'),dataBase64:data.toString('base64'),fileName:'source.prst',modelIds:['forged:id']};
}
test('Valeton generation excludes None/ambiguous models but keeps their import records intact',()=>{
  const source=fixture(),rig=decodeValetonPrst(source),catalogue=valetonGenerationEquipment(source);
  assert.equal(rig.blocks.length,12);assert.equal(catalogue.length,2); // effect + volume stage
  const drive=catalogue.find(item=>item.id==='valeton:2:50331648')!;
  assert.deepEqual(drive.parameters.map(p=>p.default),[40,70,50]);
  for(const item of localDeviceEquipment().filter(e=>e.valetonModel?.kind.toLowerCase()==='none')) {
    assert.equal(item.valetonModel!.usable,false);assert.equal(isValetonPlayableEquipment(item.id),false);
  }
  assert.equal(isValetonPlayableEquipment('valeton:3:1'),false);
  assert.deepEqual(composeValetonPrst(rig,source),source);
});
test('Valeton generation is grounded in verified donor bytes, with observed values not caller metadata',()=>{
  const source=fixture(),donor=fixture();donor.writeUInt32LE(0,136);donor.writeFloatLE(18,140);donor.writeFloatLE(70,144);seal(donor);
  const entry=generationDonor(donor),catalogue=valetonGenerationEquipment(source,[entry]);
  const gate=catalogue.find(e=>e.id==='valeton:0:0')!;
  assert.ok(gate);assert.equal(gate.parameters[0].default,18);
  assert.ok(!catalogue.some(e=>e.id==='forged:id'));
  const rig=decodeValetonPrst(source);rig.blocks=[{id:'gate',equipmentId:gate.id,name:gate.name,enabled:true,settings:Object.fromEntries(gate.parameters.map(p=>[p.key,p.default]))}];
  const output=composeValetonPrst(rig,source,{},[donor]);
  assert.equal(output.readFloatLE(140),18);assert.equal(output.readFloatLE(144),70);
  entry.sha256='0'.repeat(64);assert.throws(()=>valetonGenerationEquipment(source,[entry]),/Empreinte/);
});
test('Valeton generation respects first donor and source precedence for synchronized settings',()=>{
  const source=fixture(),first=fixture(),second=fixture(),start=132+68*9;
  for(const data of [first,second]){data.writeUInt32LE(184549407,start+4);data.writeFloatLE(500,start+12);data.writeFloatLE(60,start+20);}
  first.writeFloatLE(1,start+32);second.writeFloatLE(0,start+32);seal(first);seal(second);
  const delay=(entries:ValetonDonor[],data=source)=>valetonGenerationEquipment(data,entries).find(e=>e.id==='valeton:9:184549407')!;
  assert.ok(!delay([generationDonor(first),generationDonor(second)]).parameters.some(p=>p.key==='1'));
  assert.ok(delay([generationDonor(second),generationDonor(first)]).parameters.some(p=>p.key==='1'));
  assert.ok(!delay([generationDonor(second)],first).parameters.some(p=>p.key==='1'));
});
test('Valeton native export refuses None-only and Volume-only designs while low-level source roundtrip stays valid',async()=>{
  const source=fixture(),rig=decodeValetonPrst(source);
  rig.blocks=rig.blocks.filter(b=>!isValetonPlayableEquipment(b.equipmentId));
  assert.equal(hasValetonSound(rig),false);await assert.rejects(exportDevice(rig,'valeton'),/aucun modèle sonore/);
  const volume=localDeviceEquipment().find(e=>e.id.startsWith('valeton:11:')&&e.valetonModel?.usable)!;
  assert.ok(volume);rig.blocks.push({id:'volume',equipmentId:volume.id,name:volume.name,enabled:true,settings:{}});
  assert.equal(hasValetonSound(rig),false);await assert.rejects(exportDevice(rig,'valeton'),/volume seul/);
});
test('TONE3000 standalone adapter requires source vault for native export and keeps manual sheet fallback',async()=>{
  const rig=decodeValetonPrst(fixture());
  await assert.rejects(exportDevice(rig,'tone3000'),/Associez un \.t3kpreset source/);
  await assert.rejects(exportDevice(rig,'tone3000',{format:'native'}),/bibliothèque locale/);
  rig.description='<script>alert(1)</script>';
  const result=await exportDevice(rig,'tone3000',{format:'transfer'});
  const html=Buffer.from(result.data).toString();
  assert.match(result.fileName,/-tone3000-fiche\.html$/);
  assert.match(html,/Ce document ne s’importe pas dans le plugin/);
  assert.match(html,/%APPDATA%\\TONE3000\\Presets/);
  assert.match(html,/Your Presets/);
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  assert.doesNotMatch(html,/dataBase64|rigstudio.transfer.v1/);
});
test('real captured PRST can be saved with catalog and re-exported byte-exact',async context=>{
  const directory=resolve('../tools/valeton_gp150_lab/samples/capture_01/native/01_base');
  let files:string[];
  try {files=await readdir(directory);} catch {context.skip('Private capture corpus absent');return;}
  for(const name of files.filter(n=>n.endsWith('.prst'))) {
    const source=await readFile(join(directory,name)),rig=decodeValetonPrst(source);
    const persisted=validateRig(rig,localDeviceEquipment(),[]);
    assert.deepEqual(composeValetonPrst(persisted,source,{name:rig.name.slice(0,8)}).subarray(60),source.subarray(60));
  }
});

function headrushRig():Rig {
  const rig=decodeValetonPrst(fixture()); delete rig.native;
  const gear=headrushEquipment().find(g=>g.id==='headrush:Amp')!;
  rig.blocks=[{id:'amp',name:'Amp',equipmentId:gear.id,enabled:true,settings:{Type:'82 Lead 800 100W',Doubling:false,GainA:62,Bass:55,Mid:60,Treble:65}}];
  return rig;
}
test('HeadRush binding uses native enums and display values with firmware pin',()=>{
  const binding=headrushBinding(headrushRig()) as {schemaVersion:string;device:{appVersion:string};blocks:{params:Record<string,unknown>}[]};
  assert.equal(binding.schemaVersion,'rigstudio.headrush.binding.v1');assert.equal(binding.device.appVersion,'5.2.0.2a405ee');
  assert.equal(binding.blocks[0].params.GainA,62);assert.equal(binding.blocks[0].params.Type,'82 Lead 800 100W');
});

test('HeadRush reference tuner is explicitly omitted while source and native sound remain intact',()=>{
  const rig=headrushRig();
  rig.blocks.unshift({id:'tuner',equipmentId:'boss-tu3',name:'Accordage entrée',enabled:true,settings:{mode:'Chromatic'}});
  const original=structuredClone(rig), prepared=prepareHeadrushBinding(rig);
  const binding=prepared.binding as {blocks:{module:string;params:Record<string,unknown>}[];tone:{summary:string}};
  assert.deepEqual(rig,original);
  assert.equal(binding.blocks.length,1);assert.equal(binding.blocks[0].module,'Amp');
  assert.equal(binding.blocks[0].params.GainA,62);
  assert.equal(prepared.omittedBlocks.length,1);assert.equal(prepared.omittedBlocks[0].id,'tuner');
  assert.match(prepared.warnings[0],/Accordage entrée.*omis/);
  assert.match(binding.tone.summary,/TU-3.*ne sont pas transférés/);
  rig.blocks=rig.blocks.slice(0,1);
  assert.throws(()=>headrushBinding(rig),/aucun bloc sonore/);
});

test('HeadRush omission never relies on names and never silently removes unsupported sound',()=>{
  for(const equipmentId of ['boss-ns2','valeton:0:123','not-a-tuner']) {
    const rig=headrushRig();
    rig.blocks.unshift({id:'reference',equipmentId,name:'Accordage entrée',enabled:false,settings:{}});
    assert.throws(()=>headrushBinding(rig),/exclure explicitement/);
  }
  const native=headrushRig();
  native.blocks.unshift({id:'pitch',equipmentId:'headrush:Drop Tune',name:'Accordage entrée',enabled:true,settings:{Mode:'Down 1'}});
  const prepared=prepareHeadrushBinding(native);
  assert.equal(prepared.omittedBlocks.length,0);
  assert.equal((prepared.binding as {blocks:unknown[]}).blocks.length,2);
  native.blocks[0]={id:'misassigned',equipmentId:'boss-tu3',name:'Accordage entrée',enabled:true,settings:{},resourceId:'nam'};
  assert.throws(()=>headrushBinding(native),/Correspondance HeadRush non définie/);
});
test('HeadRush unknown model/parameter/range fails before native output',()=>{
  const rig=headrushRig();rig.blocks[0].settings.Type='Not a native amp';assert.throws(()=>headrushBinding(rig),/Choix/);
  rig.blocks[0].settings={GainA:101};assert.throws(()=>headrushBinding(rig),/hors plage/);
  rig.blocks[0].settings={wrong:1};assert.throws(()=>headrushBinding(rig),/inconnu/);
});
test('all 622 native equipment definitions create valid database records',()=>{
  const equipment=localDeviceEquipment();assert.equal(equipment.length,622);
  for(const model of equipment) {
    const rig=headrushRig();rig.blocks=[{id:'b',equipmentId:model.id,name:model.name,enabled:true,
      settings:Object.fromEntries(model.parameters.map(p=>[p.key,p.default]))}];
    assert.doesNotThrow(()=>validateRig(rig,equipment,[]),model.id);
  }
});
test('HeadRush NAM requires native NAM module and full confirmed library path',()=>{
  const rig=headrushRig(), gear=headrushEquipment().find(g=>g.name==='HeadRush Neural Amp Modeler')!;
  assert.ok(gear);
  rig.blocks=[{id:'nam',equipmentId:gear.id,name:'NAM',enabled:true,settings:{Doubling:false},resourceId:'n'}];
  const resource:ToneResource={id:'n',url:'https://www.tone3000.com/tones/sample-1',name:'NAM',kind:'nam',
    description:'',metadata:{},retrievedAt:new Date().toISOString(),bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/Amp.nam',confirmed:true}]};
  const binding=headrushBinding(rig,[resource]) as {blocks:{files:Record<string,string>}[]};
  assert.equal(Object.values(binding.blocks[0].files)[0],'Neural Amp Modeler/User/Amp.nam');
  resource.bindings[0].fileName='Amp.nam';assert.throws(()=>headrushBinding(rig,[resource]),/chemin complet/);
});

function nativeRuntime() {
  invalidateHeadrushPreviews();
  const connection={host:'192.168.1.36',allowWrite:true,revision:1};
  const device:Record<string,unknown>={reachable:true,catalogCompatible:true,firmwareMatches:true,loadedDirty:false,
    saveDialogOpen:false,uncertainWrite:false,appVersion:'5.2.0.2a405ee',deviceName:'HeadRush Test',loadedRig:'Original',loadedId:'original-guid'};
  const calls:{action:HeadRushAction;payload:Record<string,unknown>}[]=[];
  const state={connection,device,calls,
    override:undefined as undefined|((action:HeadRushAction,payload:Record<string,unknown>)=>Promise<Record<string,unknown>>|Record<string,unknown>),
    response:(action:HeadRushAction,payload:Record<string,unknown>):Record<string,unknown>=>{
      if(action==='validate')return {applicable:true,errors:[],warnings:[],
        placements:(payload.binding as {blocks:{module:string}[]}).blocks.map((block,index)=>({slot:index+1,module:block.module})),
        steps:[{kind:'routing',path:'/Evil/Engine/Patch/Chain',method:null,payload:{Routing:0}}]};
      if(action==='status')return {...device,host:payload.host,writeEnabled:payload.allowWrite};
      if(action==='preview')return {previewId:'worker-preview-'+calls.length,expiresAt:new Date(Date.now()+300000).toISOString(),
        preview:{mode:'create',applicable:true,host:payload.host,device:{...device},writeEnabled:payload.allowWrite,
          placements:(payload.binding as {blocks:{module:string}[]}).blocks.map((block,index)=>({slot:index+1,module:block.module})),
          steps:[{kind:'routing',path:'/Evil/Engine/Patch/Chain',method:null,payload:{Routing:0}}]}};
      if(action==='apply')return {mode:'create',ok:true,saved:true,rigName:'#FW - TEST',verified:8,mismatches:[]};
      throw new Error('Unexpected request');
    },
  };
  configureHeadrushRuntime({connection:()=>connection,dataDirectory:resolve('artifacts/test-native-data'),request:async(action,payload)=>{
    calls.push({action,payload});return state.override?state.override(action,payload):state.response(action,payload);
  }});
  return state;
}

test('HeadRush export validates locally without localhost HTTP or device writes',async()=>{
  const fake=nativeRuntime(), previous=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error('Unexpected network request');};
  try {
    const exported=await exportHeadrushBinding(headrushRig());
    assert.match(exported.fileName!,/\.binding\.json$/);assert.match(exported.message,/hors ligne/);
    assert.deepEqual(fake.calls.map(call=>call.action),['validate']);
    assert.equal(fake.calls[0].payload.host,fake.connection.host);
    fake.override=(action,payload)=>({...fake.response(action,payload),applicable:false,exportable:true,inventoryRequired:true,errors:['inventaire requis']});
    const deferred=await exportHeadrushBinding(headrushRig());
    assert.match(deferred.message,/Présence des NAM\/IR non vérifiée/);
    assert.deepEqual(fake.calls.map(call=>call.action),['validate','validate']);
    fake.override=()=>({applicable:false,errors:['placement impossible']});
    await assert.rejects(exportHeadrushBinding(headrushRig()),/placement impossible/);
  } finally {globalThis.fetch=previous;}
});

test('HeadRush binding and preview preserve fuzz and EQ before amp and cabinet, including edited order', async()=>{
  const fake=nativeRuntime(),rig=headrushRig(),gear=headrushEquipment();
  const modules=['headrush:Tri Fuzz',gear.find(item=>item.category==='HeadRush Eq')!.id,'headrush:Amp','headrush:Cab'];
  rig.blocks=modules.map((equipmentId,index)=>{
    const model=gear.find(item=>item.id===equipmentId)!;
    return {id:`order-${index}`,equipmentId,name:model.name,enabled:index!==1,
      settings:Object.fromEntries(model.parameters.filter(parameter=>parameter.required&&!parameter.visibleWhen).map(parameter=>[parameter.key,parameter.default]))};
  });
  for(const blocks of [rig.blocks,[rig.blocks[1],rig.blocks[0],rig.blocks[2],rig.blocks[3]],[...rig.blocks].reverse()]) {
    rig.blocks=blocks;
    const original=structuredClone(rig),binding=headrushBinding(rig) as {schemaVersion:string;chainOrder:string;blocks:{module:string}[]};
    assert.equal(binding.schemaVersion,'rigstudio.headrush.binding.v1');assert.equal(binding.chainOrder,'as-listed');
    assert.deepEqual(binding.blocks.map(block=>block.module),blocks.map(block=>block.equipmentId.slice(9)));
    const preview=await previewHeadrush(rig),rows=headrushPreviewRows(preview.preview,rig);
    assert.deepEqual(rows.map(row=>row.module),binding.blocks.map(block=>block.module));
    assert.deepEqual(rows.map(row=>row.slot),[1,2,3,4]);
    assert.deepEqual(rows.map(row=>row.block.id),blocks.map(block=>block.id));
    assert.equal(rows.find(row=>row.block.id==='order-1')!.block.enabled,false);
    assert.deepEqual(rig,original);
  }
  assert.equal(HEADRUSH_PLACEMENT_POLICY.chainOrder,'as-listed');
  assert.equal(HEADRUSH_PLACEMENT_POLICY.routing,'serial');
  assert.equal(fake.calls.every(call=>call.action==='preview'),true);
});

test('HeadRush refuses divergent or missing preview order/routing and clears every pending capability',async()=>{
  for(const failure of ['missing','legacy-slot','wrong-module','extra','no-routing','parallel','wrong-path','duplicate-routing']) {
    const fake=nativeRuntime(),rig=headrushRig(),previous=await previewHeadrush(rig);
    fake.override=(action,payload)=>{
      const result=fake.response(action,payload),preview=result.preview as Record<string,unknown>;
      if(failure==='missing')delete preview.placements;
      if(failure==='legacy-slot')preview.placements=[{slot:6,module:'Amp'}];
      if(failure==='wrong-module')preview.placements=[{slot:1,module:'Cab'}];
      if(failure==='extra')preview.placements=[{slot:1,module:'Amp'},{slot:2,module:'Cab'}];
      if(failure==='no-routing')preview.steps=[];
      if(failure==='parallel')preview.steps=[{kind:'routing',path:'/Evil/Engine/Patch/Chain',method:null,payload:{Routing:1}}];
      if(failure==='wrong-path')preview.steps=[{kind:'routing',path:'/Other',method:null,payload:{Routing:0}}];
      if(failure==='duplicate-routing')preview.steps=[...(preview.steps as unknown[]),...(preview.steps as unknown[])];
      assert.equal(headrushOrderedPlacements(preview,['Amp']),null);
      assert.deepEqual(headrushPreviewRows(preview,rig),[]);
      return result;
    };
    await assert.rejects(previewHeadrush(rig),/Ordre ou routage HeadRush différent/);
    await assert.rejects(applyHeadrush(rig,[],{previewId:previous.previewId,confirm:true}),/absent ou expiré/);
    assert.deepEqual(fake.calls.map(call=>call.action),['preview','preview']);
  }
});

test('HeadRush offline export rejects legacy category placement, unknown order and parallel routing',async()=>{
  for(const failure of ['legacy','missing','parallel']) {
    const fake=nativeRuntime();
    fake.override=(action,payload)=>{
      const result=fake.response(action,payload);
      if(failure==='legacy')result.placements=[{slot:6,module:'Amp'}];
      if(failure==='missing')delete result.placements;
      if(failure==='parallel')result.steps=[{kind:'routing',path:'/Evil/Engine/Patch/Chain',method:null,payload:{Routing:1}}];
      return result;
    };
    await assert.rejects(exportHeadrushBinding(headrushRig()),/Ordre ou routage HeadRush différent/);
    assert.deepEqual(fake.calls.map(call=>call.action),['validate']);
  }
});

test('HeadRush tuner omission stays visible in file, export message and preview before confirmation',async()=>{
  const fake=nativeRuntime(),rig=headrushRig();
  rig.blocks.unshift({id:'tuner',equipmentId:'boss-tu3',name:'Accordage entrée',enabled:true,settings:{mode:'Chromatic'}});
  const exported=await exportHeadrushBinding(rig);
  assert.match(exported.message,/Accordage entrée.*omis/);
  const serialized=JSON.parse(Buffer.from(exported.data).toString('utf8')) as {blocks:unknown[];tone:{summary:string}};
  assert.equal(serialized.blocks.length,1);assert.match(serialized.tone.summary,/Éléments non transférés/);
  fake.override=(action,payload)=>{
    const result=fake.response(action,payload);
    if(action==='preview')(result.preview as Record<string,unknown>).warnings=['Avertissement moteur conservé'];
    return result;
  };
  const preview=await previewHeadrush(rig);
  assert.deepEqual((preview.preview.omittedBlocks as {id:string}[]).map(block=>block.id),['tuner']);
  assert.equal((preview.preview.warnings as string[])[0],'Avertissement moteur conservé');
  assert.match((preview.preview.warnings as string[])[1],/Accordage entrée.*omis/);
  assert.deepEqual(fake.calls.map(call=>call.action),['validate','preview']);
  const forwarded=fake.calls[1].payload.binding as {blocks:unknown[];tone:{summary:string}};
  assert.equal(forwarded.blocks.length,1);assert.match(forwarded.tone.summary,/TU-3/);
});

test('HeadRush embedded preview requires explicit opt-in and fresh confirmation',async()=>{
  const fake=nativeRuntime(),rig=headrushRig(),preview=await previewHeadrush(rig);
  assert.deepEqual(fake.calls.map(call=>call.action),['preview']);
  assert.notEqual(preview.previewId,'worker-preview-1');assert.equal(preview.preview.token,undefined);
  await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:false}),/Confirmation/);
  assert.equal(fake.calls.length,1);
  const applied=await applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true});
  assert.equal(applied.ok,true);assert.match(String(applied.message),/enregistré et contrôlé/);
  assert.deepEqual(fake.calls.map(call=>call.action),['preview','status','apply']);
  assert.equal(fake.calls[2].payload.previewId,'worker-preview-1');assert.equal(fake.calls[2].payload.confirm,true);
  await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
  const readonly=nativeRuntime();readonly.connection.allowWrite=false;
  const readPreview=await previewHeadrush(rig);
  await assert.rejects(applyHeadrush(rig,[],{previewId:readPreview.previewId,confirm:true}),/désactivée/);
  assert.deepEqual(readonly.calls.map(call=>call.action),['preview']);
});

test('HeadRush stale rig or connection consumes preview before any transport write',async()=>{
  for(const mutation of ['rig','revision','host','invalidate']) {
    const fake=nativeRuntime(),rig=headrushRig(),preview=await previewHeadrush(rig);
    if(mutation==='rig')rig.blocks[0].settings.GainA=65;
    if(mutation==='revision')fake.connection.revision++;
    if(mutation==='host')fake.connection.host='192.168.1.37';
    if(mutation==='invalidate')invalidateHeadrushPreviews();
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/modifié|absent ou expiré/);
    assert.deepEqual(fake.calls.map(call=>call.action),['preview']);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
  }
});

test('HeadRush a changed referenced NAM slot invalidates an otherwise identical rig',async()=>{
  const fake=nativeRuntime(),rig=headrushRig(),gear=headrushEquipment().find(g=>g.id==='headrush:Neural Amp Modeler')!;
  const resource:ToneResource={id:'tone3000:9',url:'https://www.tone3000.com/tones/9',name:'Amp',kind:'nam',description:'',metadata:{},retrievedAt:new Date().toISOString(),bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/Amp.nam',confirmed:true}],revision:1};
  rig.blocks=[{id:'nam',equipmentId:gear.id,name:gear.name,enabled:true,settings:{Doubling:false},resourceId:resource.id}];
  const preview=await previewHeadrush(rig,[resource]);
  resource.bindings[0].fileName='Neural Amp Modeler/User/Other.nam';
  await assert.rejects(applyHeadrush(rig,[resource],{previewId:preview.previewId,confirm:true}),/ressources modifiés/);
  assert.deepEqual(fake.calls.map(call=>call.action),['preview']);
});

test('HeadRush unknown, changed, dirty, and unresolved device states refuse before apply',async()=>{
  for(const patch of [
    {loadedDirty:true},{loadedDirty:null},{saveDialogOpen:null},{catalogCompatible:false},{firmwareMatches:false},
    {loadedId:'different-guid'},{loadedRig:'Another rig'},{deviceName:'Another Core'},{uncertainWrite:true},{uncertainWrite:undefined},
  ]) {
    const fake=nativeRuntime(),rig=headrushRig(),preview=await previewHeadrush(rig);
    Object.assign(fake.device,patch);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/État HeadRush changé/);
    assert.deepEqual(fake.calls.map(call=>call.action),['preview','status']);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
  }
});

test('HeadRush uncertain timeout or unsuccessful readback cannot replay or report success',async()=>{
  for(const failure of ['timeout','readback','save','missing-mismatches','mode']) {
    const fake=nativeRuntime(),rig=headrushRig(),preview=await previewHeadrush(rig);
    fake.override=(action,payload)=>{
      if(action!=='apply')return fake.response(action,payload);
      if(failure==='timeout')throw new Error('Simulated embedded engine timeout');
      if(failure==='readback')return {mode:'create',ok:false,saved:false,mismatches:['GainA incorrect']};
      if(failure==='save')return {mode:'update',ok:true,saved:false,mismatches:[]};
      if(failure==='missing-mismatches')return {mode:'create',ok:true,saved:true};
      return {mode:'unknown',ok:true,saved:true,mismatches:[]};
    };
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/Résultat d’écriture HeadRush non confirmé/);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
    assert.equal(fake.calls.filter(call=>call.action==='apply').length,1);assert.equal(isHeadrushWriting(),false);
  }
});

test('HeadRush serializes writes and refuses concurrent preview while a write is in flight',async()=>{
  const fake=nativeRuntime(),rig=headrushRig(),first=await previewHeadrush(rig),second=await previewHeadrush(rig);
  let release:((value:Record<string,unknown>)=>void)|undefined;
  fake.override=(action,payload)=>action==='status'?new Promise(resolve=>{release=resolve;}):fake.response(action,payload);
  const pending=applyHeadrush(rig,[],{previewId:first.previewId,confirm:true});
  assert.equal(isHeadrushWriting(),true);
  await assert.rejects(applyHeadrush(rig,[],{previewId:second.previewId,confirm:true}),/déjà en cours/);
  await assert.rejects(previewHeadrush(rig),/déjà en cours/);
  release!(fake.response('status',{host:fake.connection.host,allowWrite:true}));
  await pending;assert.equal(isHeadrushWriting(),false);
});

test('HeadRush preview rejects expired or malformed results and connection changes during await',async()=>{
  for(const failure of ['expired','shape','mode','configuration','invalidate']) {
    const fake=nativeRuntime();
    fake.override=(action,payload)=>{
      const result=fake.response(action,payload);
      if(failure==='expired')result.expiresAt=new Date(0).toISOString();
      if(failure==='shape')result.preview=[];
      if(failure==='mode')(result.preview as Record<string,unknown>).mode='unexpected';
      if(failure==='configuration')fake.connection.revision++;
      if(failure==='invalidate')invalidateHeadrushPreviews();
      return result;
    };
    await assert.rejects(previewHeadrush(headrushRig()),/invalide|modifiée|non applicable/);
    assert.deepEqual(fake.calls.map(call=>call.action),['preview']);
  }
});

test('HeadRush direct capabilities expose recovery without hiding engine errors',async()=>{
  const fake=nativeRuntime();fake.device.uncertainWrite=true;
  let status=(await probeDevices()).find(device=>device.id==='headrush')!;
  assert.equal(status.recoveryRequired,true);assert.equal(status.write,false);
  fake.override=()=>{throw new Error('Engine executable missing');};
  status=(await probeDevices()).find(device=>device.id==='headrush')!;
  assert.equal(status.read,false);assert.match(status.detail,/Engine executable missing/);
  assert.equal(fake.calls.every(call=>call.action==='status'),true);
});
