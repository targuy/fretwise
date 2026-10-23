import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { composeValetonPrst, crc16, decodeValetonPrst, exportDevice, localDeviceEquipment, validatePrst, importValetonDonors, valetonDonorEquipmentIds } from '../electron/devices.js';
import { headrushBinding, headrushEquipment, previewHeadrush, applyHeadrush } from '../electron/headrush.js';
import { validateRig } from '../electron/store.js';
import type { Rig, ToneResource } from '../src/domain.js';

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
test('TONE3000 fallback explicitly marks manual transfer and carries bindings',async()=>{
  const result=await exportDevice(decodeValetonPrst(fixture()),'tone3000');
  assert.match(result.fileName,/transfert.json$/);assert.equal(JSON.parse(Buffer.from(result.data).toString()).nativePreset,false);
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
  rig.blocks=[{id:'amp',name:'Amp',equipmentId:gear.id,enabled:true,settings:{Type:'82 Lead 800 100W',GainA:62,Bass:55,Mid:60,Treble:65}}];
  return rig;
}
test('HeadRush binding uses native enums and display values with firmware pin',()=>{
  const binding=headrushBinding(headrushRig()) as {schemaVersion:string;device:{appVersion:string};blocks:{params:Record<string,unknown>}[]};
  assert.equal(binding.schemaVersion,'fretwise.device.binding.v2');assert.equal(binding.device.appVersion,'5.2.0.2a405ee');
  assert.equal(binding.blocks[0].params.GainA,62);assert.equal(binding.blocks[0].params.Type,'82 Lead 800 100W');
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
  rig.blocks=[{id:'nam',equipmentId:gear.id,name:'NAM',enabled:true,settings:{},resourceId:'n'}];
  const resource:ToneResource={id:'n',url:'https://www.tone3000.com/tones/sample-1',name:'NAM',kind:'nam',
    description:'',metadata:{},retrievedAt:new Date().toISOString(),bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/Amp.nam',confirmed:true}]};
  const binding=headrushBinding(rig,[resource]) as {blocks:{files:Record<string,string>}[]};
  assert.equal(Object.values(binding.blocks[0].files)[0],'Neural Amp Modeler/User/Amp.nam');
  resource.bindings[0].fileName='Amp.nam';assert.throws(()=>headrushBinding(rig,[resource]),/chemin complet/);
});

test('HeadRush preview stages local binding and cannot apply without explicit fresh confirmation',async()=>{
  const previous=globalThis.fetch, calls:{path:string;body:Record<string,unknown>|undefined}[]=[];
  const device={reachable:true,catalogCompatible:true,firmwareMatches:true,loadedDirty:false,saveDialogOpen:false,
    appVersion:'5.2.0.2a405ee',deviceName:'HeadRush Test',loadedRig:'Original'};
  globalThis.fetch=async(input,init)=>{
    const path=String(input),body=init?.body?JSON.parse(String(init.body)):undefined; calls.push({path,body});
    return new Response(JSON.stringify(path.endsWith('/status')?{...device,host:'192.168.1.36',writeEnabled:true}:
      path.endsWith('/ingest')?{saved:'local.json'}:body?.apply?{mode:'create',ok:true,saved:true,rigName:'#FW - TEST',verified:8,mismatches:[]}:
        {applicable:true,token:'server-plan-token',device,host:'192.168.1.36',writeEnabled:true}),{status:200});
  };
  try {
    const rig=headrushRig(), preview=await previewHeadrush(rig);
    assert.equal(calls.length,2);assert.equal(calls[0].body?.save,true);assert.equal(calls[1].body?.apply,undefined);
    assert.equal(preview.preview.token,undefined);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:false}),/Confirmation/);
    rig.blocks[0].settings.GainA=64;
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/modifiés/);
    assert.equal(calls.length,2);rig.blocks[0].settings.GainA=62;
    const applied=await applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true});
    assert.equal(applied.ok,true);assert.match(String(applied.message),/enregistré et contrôlé/);
    assert.equal(calls[3].body?.apply,true);assert.equal(calls[3].body?.confirm,true);assert.equal(calls[3].body?.token,'server-plan-token');
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
  } finally {globalThis.fetch=previous;}
});
test('HeadRush dirty device refuses apply before hardware call and consumes preview',async()=>{
  const previous=globalThis.fetch;let applied=false;
  const device={reachable:true,catalogCompatible:true,firmwareMatches:true,appVersion:'5.2.0.2a405ee',deviceName:'Test',loadedRig:'Original'};
  globalThis.fetch=async(input,init)=>{
    const path=String(input),body=init?.body?JSON.parse(String(init.body)):undefined;
    if(body?.apply) applied=true;
    return new Response(JSON.stringify(path.endsWith('/status')?{...device,loadedDirty:true,saveDialogOpen:false,host:'local',writeEnabled:true}:
      path.endsWith('/ingest')?{}:{applicable:true,token:'token',device,host:'local'}));
  };
  try {
    const rig=headrushRig(),preview=await previewHeadrush(rig);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/État HeadRush changé/);
    assert.equal(applied,false);
    await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
  } finally {globalThis.fetch=previous;}
});
test('HeadRush uncertain timeout or unsuccessful readback never reports success and cannot replay',async()=>{
  const previous=globalThis.fetch;
  const device={reachable:true,catalogCompatible:true,firmwareMatches:true,appVersion:'5.2.0.2a405ee',deviceName:'Test',loadedRig:'Original',loadedDirty:false,saveDialogOpen:false};
  try {
    for(const failure of ['timeout','readback']) {
      let applyCalls=0;
      globalThis.fetch=async(input,init)=>{
        const path=String(input),body=init?.body?JSON.parse(String(init.body)):undefined;
        if(body?.apply) {
          applyCalls++;
          if(failure==='timeout')throw new DOMException('Simulated timeout','TimeoutError');
          return new Response(JSON.stringify({mode:'create',ok:false,saved:false,mismatches:['GainA incorrect']}));
        }
        return new Response(JSON.stringify(path.endsWith('/status')?{...device,host:'local',writeEnabled:true}:
          path.endsWith('/ingest')?{}:{applicable:true,token:'token',device,host:'local'}));
      };
      const rig=headrushRig(),preview=await previewHeadrush(rig);
      await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/Résultat d’écriture HeadRush non confirmé/);
      await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true}),/absent ou expiré/);
      assert.equal(applyCalls,1);
    }
  } finally {globalThis.fetch=previous;}
});
test('HeadRush local Studio responses are bounded before JSON parsing',async()=>{
  const previous=globalThis.fetch;
  try {
    globalThis.fetch=async()=>new Response(new Uint8Array(2*1024*1024+1));
    await assert.rejects(previewHeadrush(headrushRig()),/Réponse du Studio trop volumineuse/);
    globalThis.fetch=async()=>new Response('{}',{headers:{'content-length':String(2*1024*1024+1)}});
    await assert.rejects(previewHeadrush(headrushRig()),/Réponse du Studio trop volumineuse/);
  } finally {globalThis.fetch=previous;}
});
