import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newRig, type ToneResource } from '../src/domain.js';
import { Store, validateResource, validateRig } from '../electron/store.js';
import { ResourceFileVault, MAX_RESOURCE_FILE_BYTES, mergeToneRefresh } from '../electron/resource-files.js';

const tone=(id=1):ToneResource=>({id:`tone3000:${id}`,url:`https://www.tone3000.com/tones/example-${id}`,
  name:'Capture',kind:'nam',description:'',metadata:{},retrievedAt:new Date().toISOString(),bindings:[],revision:0});
const nam=Buffer.from(JSON.stringify({version:'0.5.4',architecture:'unknown-test-architecture',config:{},weights:[1,2,3]}));
function wave():Buffer {
  const bytes=Buffer.alloc(48);bytes.write('RIFF',0);bytes.writeUInt32LE(40,4);bytes.write('WAVE',8);
  bytes.write('fmt ',12);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(48000,24);bytes.writeUInt32LE(96000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
  bytes.write('data',36);bytes.writeUInt32LE(4,40);return bytes;
}

test('local NAM/WAV import preserves originals and persists hash references without inferring role or installation',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-resources-')),path=join(directory,'library.sqlite');
  let store=new Store(path);
  try {
    const input=join(directory,'originals');await mkdir(input);
    const namPath=join(input,'Marshall-with-cab.nam'),irPath=join(input,'warm-amp.wav');
    await writeFile(namPath,nam);await writeFile(irPath,wave());
    const vault=new ResourceFileVault(join(directory,'vault'));
    const imported=await vault.importFiles([namPath,irPath],[]);assert.equal(imported.length,2);
    for(const item of imported) {
      assert.equal(item.role,'unknown');assert.equal(item.aiEnabled,true);assert.deepEqual(item.bindings,[]);
      assert.equal(item.url,'');assert.equal(item.metadata.compatibilityVerified,false);
      assert.equal(item.metadata.installationVerified,false);assert.ok(!JSON.stringify(item).includes(input));
      assert.equal(item.id,`local:${item.localFile!.sha256}`);
    }
    assert.deepEqual(await readFile(namPath),nam);assert.deepEqual(await readFile(irPath),wave());
    await store.initialize();const saved=store.saveResources(imported);store.close();store=new Store(path);await store.initialize();
    assert.deepEqual(new Set(store.listResources().map(item=>item.id)),new Set(saved.map(item=>item.id)));
    for(const item of store.listResources()) {
      const bytes=await new ResourceFileVault(join(directory,'vault')).read(item.localFile!);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),item.localFile!.sha256);
    }
  } finally {store.close();await rm(directory,{recursive:true,force:true});}
});

test('local reimport deduplicates hash and retains editable role, AI opt-out and explicit installation',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-dedup-'));
  try {
    const path=join(directory,'source.nam'),alias=join(directory,'renamed.nam');await writeFile(path,nam);await writeFile(alias,nam);
    const vault=new ResourceFileVault(join(directory,'vault'));
    const first=(await vault.importFiles([path,alias],[]))[0];
    const edited=validateResource({...first,name:'Nom choisi',description:'Notes personnelles',role:'amp_cab',aiEnabled:false,revision:9,
      bindings:[{target:'valeton',slot:8,confirmed:true},{target:'headrush',fileName:'Neural Amp Modeler/User/personal.nam',confirmed:true}]});
    assert.deepEqual(await vault.importFiles([alias,path],[edited]),[edited]);
    assert.deepEqual(await readFile(path),nam);
    const copied=join(directory,'vault',`${first.localFile!.sha256}.nam`);
    const corrupted=Buffer.alloc(nam.length,32);await writeFile(copied,corrupted);
    await assert.rejects(vault.read(first.localFile!),/Empreinte/);
    const repaired=await Promise.all([vault.importFiles([path],[edited]),new ResourceFileVault(join(directory,'vault')).importFiles([alias],[edited])]);
    assert.deepEqual(repaired,[[edited],[edited]]);assert.deepEqual(await vault.read(first.localFile!),nam);
    const quarantined=await readdir(join(directory,'vault','quarantine'));assert.equal(quarantined.length,1);
    assert.deepEqual(await readFile(join(directory,'vault','quarantine',quarantined[0])),corrupted);
    assert.deepEqual(await readFile(path),nam);assert.deepEqual(await readFile(alias),nam);
    await writeFile(copied,Buffer.from('truncated'));
    await assert.rejects(vault.read(first.localFile!),/modifiée/);
    await vault.importFiles([path],[edited]);assert.deepEqual(await vault.read(first.localFile!),nam);
    assert.equal((await readdir(join(directory,'vault','quarantine'))).length,2);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('NAM/WAV validation rejects truncation, malformed chunks, oversize files and invalid JSON',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-file-guards-'));
  try {
    const vault=new ResourceFileVault(join(directory,'vault'));
    for(const [file,bytes] of [['invalid.nam',Buffer.from('[]')],['bad.nam',Buffer.from('{')],
      ['short.wav',Buffer.from('RIFF\0\0\0\0WAVE')],['truncated.wav',wave().subarray(0,47)],
      ['missing-data.wav',(()=>{const bytes=wave();bytes.write('JUNK',36);return bytes;})()],
      ['bad-chunk.wav',(()=>{const bytes=wave();bytes.writeUInt32LE(0xffffffff,40);return bytes;})()]] as [string,Buffer][]) {
      const path=join(directory,file);await writeFile(path,bytes);await assert.rejects(vault.importFiles([path],[]));
    }
    const huge=join(directory,'huge.nam');await writeFile(huge,'x');await truncate(huge,MAX_RESOURCE_FILE_BYTES+1);
    await assert.rejects(vault.importFiles([huge],[]),/64 Mio/);
    await assert.rejects(vault.importFiles(Array(21).fill(huge),[]),/20 fichiers/);
    await assert.rejects(vault.read({sha256:'../escape',byteLength:1,fileName:'a.nam',format:'nam'}),/invalide/);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('resource validation normalizes legacy roles and AI defaults while rejecting forged file metadata',()=>{
  assert.equal(validateResource({...tone(),metadata:{gearType:'amp_cab'}}).role,'amp_cab');
  assert.equal(validateResource(tone()).role,'unknown');assert.equal(validateResource(tone()).aiEnabled,true);
  assert.equal(validateResource({...tone(),role:'unknown',metadata:{gearType:'amp'}}).role,'unknown');
  for(const patch of [{role:'guess'},{role:['amp']},{aiEnabled:'false'},{localFile:{sha256:'a'.repeat(64),byteLength:8,fileName:'../file.nam',format:'nam'}},
    {id:`local:${'a'.repeat(64)}`,url:''}])assert.throws(()=>validateResource({...tone(),...patch}),/invalide|incohérente/);
});

test('installed slots are explicit and exclusive by NAM/IR family; revocation keeps catalogue entry',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-slots-'));const store=new Store(join(directory,'library.sqlite'));
  try {
    await store.initialize();
    const first=store.saveResource({...tone(1),role:'amp',aiEnabled:false,bindings:[{target:'valeton',slot:4,confirmed:true}]});
    const observed=store.saveResource({...tone(2),bindings:[{target:'valeton',slot:4,confirmed:false}]});
    assert.throws(()=>store.saveResource({...observed,bindings:[{target:'valeton',slot:4,confirmed:true}]}),/déjà confirmé/);
    assert.equal(store.listResources().find(item=>item.id===observed.id)!.revision,1);
    store.saveResource({...tone(3),kind:'ir',bindings:[{target:'valeton',slot:4,confirmed:true}]});
    const revoked=store.saveResource({...first,bindings:[{target:'valeton',slot:4,confirmed:false}]});
    assert.equal(revoked.aiEnabled,false);assert.equal(revoked.role,'amp');
    store.saveResource({...observed,bindings:[{target:'valeton',slot:4,confirmed:true}]});
    assert.equal(store.listResources().length,3);assert.equal(store.listResources().find(item=>item.id===first.id)!.bindings[0].confirmed,false);
  } finally {store.close();await rm(directory,{recursive:true,force:true});}
});

test('Tone refresh preserves user role, AI eligibility, local copy and confirmed installation',()=>{
  const localFile={sha256:'a'.repeat(64),byteLength:128,fileName:'capture.nam',format:'nam' as const};
  const previous=validateResource({...tone(),name:'Nom personnalisé',description:'Notes utilisateur',role:'amp_cab',aiEnabled:false,localFile,revision:7,
    bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/capture.nam',confirmed:true}]});
  const refreshed=mergeToneRefresh({...tone(),metadata:{gearType:'amp'},name:'Refreshed title'},previous);
  assert.equal(refreshed.role,'amp_cab');assert.equal(refreshed.aiEnabled,false);assert.equal(refreshed.revision,7);
  assert.equal(refreshed.name,previous.name);assert.equal(refreshed.description,previous.description);
  assert.deepEqual(refreshed.localFile,localFile);assert.deepEqual(refreshed.bindings,previous.bindings);
});

test('second native NAM and IR players accept their own file kind during persistence',()=>{
  const equipment=['headrush:Neural Amp Modeler 2','headrush:IR 2'].map(id=>({id,name:id,category:'Native',manufacturer:'HeadRush',description:'',parameters:[],targets:['headrush']}));
  const resources=[tone(1),{...tone(2),kind:'ir' as const}];
  const rig={...newRig(),blocks:equipment.map((model,index)=>({id:`block-${index}`,equipmentId:model.id,name:model.name,enabled:true,settings:{},resourceId:resources[index].id}))};
  assert.equal(validateRig(rig,equipment,resources).blocks.length,2);
  assert.throws(()=>validateRig({...rig,blocks:[{...rig.blocks[0],resourceId:resources[1].id}]},equipment,resources),/incompatible/);
});
