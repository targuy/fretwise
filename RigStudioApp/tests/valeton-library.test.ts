import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { newRig, type ToneResource } from '../src/domain.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { mergeValetonLibraries, withAutomaticValetonSource, missingValetonReferences,
  restoreValetonReferences, assertOutsideValetonReferences, writeNewValetonPreset } from '../electron/valeton-library.js';
import { crc16, decodeValetonPrst, validatePrst, valetonDonorEquipmentIds, localDeviceEquipment } from '../electron/devices.js';
import { persistDonors, loadDonors } from '../electron/donor-bank.js';
import { Store, validateRig } from '../electron/store.js';

const packPromise=loadValetonReferences(resolve('resources/valeton-gp150/v1'));
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

test('installed 200 references supplement 200 personal presets without changing their persisted bank',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-library-'));
  try {
    const pack=await packPromise;
    const custom=pack.donors.map((donor,index)=>{
      const bytes=Buffer.from(donor.dataBase64,'base64');
      bytes.fill(0,44,52);bytes.write(`USR${String(index).padStart(3,'0')}`,44,'ascii');
      const covered=Buffer.from(bytes.subarray(12,1124));covered.fill(0,2,4);bytes.writeUInt16BE(crc16(covered),14);
      validatePrst(bytes);
      return {...donor,sha256:sha(bytes),dataBase64:bytes.toString('base64'),fileName:`user-${index}.prst`};
    });
    const path=join(directory,'valeton-donors.json');
    const user=await persistDonors(path,[],custom),before=await readFile(path);
    const combined=mergeValetonLibraries(user,pack.donors);
    assert.equal(combined.length,400);assert.deepEqual(combined.slice(0,200),user);
    assert.ok(valetonDonorEquipmentIds(combined).length>100);
    assert.deepEqual(await readFile(path),before);assert.deepEqual(await loadDonors(path),user);
    const duplicate={...pack.donors[0],fileName:'personal-name.prst'};
    assert.equal(mergeValetonLibraries([duplicate],pack.donors).length,200);
    assert.equal(mergeValetonLibraries([duplicate],pack.donors)[0].fileName,'personal-name.prst');
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('automatic source clones installed bytes while preserving design and explicit custom source',async()=>{
  const pack=await packPromise,original=newRig();
  original.description='Punk britannique';original.notes='Référence musicale conservée.';
  original.blocks=[{id:'reference',name:'Ampli réel',equipmentId:'physical:amp',enabled:true,settings:{gain:6}}];
  const before=structuredClone(original),candidate=withAutomaticValetonSource(original,pack.template);
  assert.deepEqual(original,before);assert.deepEqual(candidate.blocks,before.blocks);
  assert.equal(candidate.id,original.id);assert.equal(candidate.native!.sha256,sha(pack.template));
  assert.equal(withAutomaticValetonSource(candidate,pack.template),candidate);
  const explicit=decodeValetonPrst(Buffer.from(pack.donors[50].dataBase64,'base64'));
  assert.equal(withAutomaticValetonSource(explicit,pack.template),explicit);
  assert.equal(withAutomaticValetonSource(undefined,pack.template).blocks.length,0);
});

test('historical inventory does not replace edited IDs or occupied NAM/IR slots',async()=>{
  const pack=await packPromise;
  const edited={...pack.inventory[0],name:'Mon nom corrigé',revision:6,bindings:[{...pack.inventory[0].bindings[0],confirmed:true}]};
  const occupied=pack.inventory[1];
  const custom:ToneResource={id:'tone3000:42',url:'https://www.tone3000.com/tones/custom-42',name:'Mon fichier',
    description:'',kind:occupied.kind,metadata:{},retrievedAt:new Date().toISOString(),revision:3,
    bindings:[{target:'valeton',slot:occupied.bindings[0].slot,confirmed:true}]};
  const original=structuredClone([edited,custom]);
  const additions=missingValetonReferences([edited,custom],pack.inventory);
  assert.equal(additions.length,38);assert.ok(additions.every(item=>item.bindings.every(binding=>!binding.confirmed)));
  assert.ok(additions.every(item=>item.id!==edited.id&&item.id!==occupied.id));
  assert.deepEqual([edited,custom],original);
});

test('reference restoration survives restart and does not resurrect user deletions',async()=>{
  const pack=await packPromise,directory=await mkdtemp(join(tmpdir(),'rigstudio-restore-'));
  let records:ToneResource[]=[];let saves=0;
  try {
    const save=(added:ToneResource[])=>{saves++;records.push(...added);return added;};
    assert.equal(await restoreValetonReferences(directory,pack.manifestSha256,pack.inventory,()=>records,save),40);
    records=records.slice(1);
    assert.equal(await restoreValetonReferences(directory,pack.manifestSha256,pack.inventory,()=>records,save),0);
    assert.equal(records.length,39);assert.equal(saves,1);
    const failed=join(directory,'failed');
    await assert.rejects(restoreValetonReferences(failed,pack.manifestSha256,pack.inventory,()=>[],()=>{throw new Error('disk full');}),/disk full/);
    assert.equal(await restoreValetonReferences(failed,pack.manifestSha256,pack.inventory,()=>[],save),40);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('PRST exports create a new copy and protect installed references and any existing donor',async()=>{
  const pack=await packPromise,directory=await mkdtemp(join(tmpdir(),'rigstudio-export-'));
  try {
    const protectedDir=join(directory,'references'),documents=join(directory,'documents');
    await mkdir(protectedDir);await mkdir(documents);
    const source=join(documents,'source.prst');await writeFile(source,pack.template);
    await assert.rejects(writeNewValetonPreset(source,pack.template,[protectedDir]),/existe|nom/i);
    assert.deepEqual(await readFile(source),pack.template);
    await assert.rejects(writeNewValetonPreset(join(protectedDir,'new.prst'),pack.template,[protectedDir]),/protégés/);
    await assert.rejects(writeNewValetonPreset(join(documents,'bad.json'),pack.template,[protectedDir]),/extension/);
    const output=join(documents,'new.prst');await writeNewValetonPreset(output,pack.template,[protectedDir]);
    assert.deepEqual(await readFile(output),pack.template);
    await assert.rejects(assertOutsideValetonReferences(join(protectedDir,'manual.pdf'),[protectedDir]),/protégés/);
    const alias=join(directory,'alias');await symlink(protectedDir,alias,process.platform==='win32'?'junction':'dir');
    await assert.rejects(assertOutsideValetonReferences(join(alias,'new.prst'),[protectedDir]),/protégés/);
    const protectedFile=join(protectedDir,'donors.json');await writeFile(protectedFile,'reference');
    const hardLink=join(documents,'manual.json');await link(protectedFile,hardLink);
    await assert.rejects(assertOutsideValetonReferences(hardLink,[protectedDir]),/lien physique/);
    assert.equal(await readFile(protectedFile,'utf8'),'reference');
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('export destination file links cannot overwrite protected reference bytes',async(t)=>{
  const pack=await packPromise,directory=await mkdtemp(join(tmpdir(),'rigstudio-link-'));
  try {
    const protectedDir=join(directory,'references');await mkdir(protectedDir);
    const source=join(protectedDir,'source.prst');await writeFile(source,pack.template);
    const alias=join(directory,'manual.pdf');
    try {await symlink(source,alias,'file');}
    catch(error) {if((error as NodeJS.ErrnoException).code==='EPERM'){t.skip('OS lacks file-symlink privilege');return;}throw error;}
    await assert.rejects(assertOutsideValetonReferences(alias,[protectedDir]),/symbolique|protégés/);
    assert.deepEqual(await readFile(source),pack.template);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('adaptation provenance persists across SQLite reopen and rejects malformed lineage',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-lineage-')),path=join(directory,'library.sqlite');
  const equipment=localDeviceEquipment();let store=new Store(path,equipment);
  try {
    await store.initialize();
    const generic=store.saveRig({...newRig(),name:'British punk'});
    const candidate={...newRig(),name:'UKPUNK',adaptation:{sourceRigId:generic.id,sourceName:generic.name,
      sourceRevision:generic.revision,target:'valeton' as const,adaptedAt:new Date().toISOString()}};
    const saved=store.saveRig(candidate);store.close();store=new Store(path,equipment);await store.initialize();
    assert.deepEqual(store.listRigs().find(item=>item.id===saved.id)?.adaptation,candidate.adaptation);
    for(const bad of [{sourceRevision:-1},{target:'unknown'},{sourceName:''},{adaptedAt:'yesterday'},{secret:'unexpected'}]) {
      assert.throws(()=>validateRig({...candidate,adaptation:{...candidate.adaptation,...bad}},equipment,[]),/invalide/);
    }
  } finally {store.close();await rm(directory,{recursive:true,force:true});}
});
