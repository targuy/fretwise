import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { loadValetonReferences, VALETON_REFERENCE_MANIFEST_SHA256 } from '../electron/valeton-reference.js';
import { decodeValetonPrst, exportDevice, hasValetonSound, validatePrst, valetonGenerationEquipment, valetonDonorEquipmentIds } from '../electron/devices.js';
import { validateResource } from '../electron/store.js';
import { makeBlock } from '../src/domain.js';
import { equipmentResourceKind } from '../src/resource-policy.js';

const bundled = resolve('resources/valeton-gp150/v1');
const hash = (data:Uint8Array) => createHash('sha256').update(data).digest('hex');
async function copyBundle():Promise<string> {
  const dir=await mkdtemp(join(tmpdir(),'rigstudio-valeton-reference-'));
  await cp(bundled,dir,{recursive:true});
  return dir;
}

test('version-pinned GP150 archive loads 200 sources with exact coverage and an empty slot105 template',async()=>{
  const pack=await loadValetonReferences(bundled);
  assert.equal(pack.version,'2026-10-22.v1');
  assert.equal(pack.manifestSha256,VALETON_REFERENCE_MANIFEST_SHA256);
  assert.equal(pack.donors.length,200);
  assert.deepEqual(pack.donors.map(d=>Buffer.from(d.dataBase64,'base64').readUInt16LE(4)).sort((a,b)=>a-b),Array.from({length:200},(_,i)=>i));
  assert.equal(pack.coverage.catalogModels,347);
  assert.equal(pack.coverage.donorModels,148);
  assert.equal(pack.coverage.usableCatalogModels,236);
  assert.equal(pack.coverage.usableDonorModels,137);
  assert.deepEqual(pack.coverage.donorNamSlots,[4,8]);
  assert.deepEqual(pack.coverage.donorIrSlots,[6,7]);
  const template=decodeValetonPrst(pack.template);
  assert.equal(template.native?.slot,105);
  assert.equal(hasValetonSound(template),false);
  assert.equal(template.blocks.filter(block=>block.enabled).length,1);
  assert.equal(template.blocks.find(block=>block.enabled)?.equipmentId,'valeton:11:100663299');
  const available=valetonGenerationEquipment(pack.template,pack.donors);
  const observed=new Set(valetonDonorEquipmentIds(pack.donors));
  assert.equal(available.filter(item=>observed.has(item.id)).length,pack.coverage.usableDonorModels);
  const selectors=available.filter(item=>!observed.has(item.id));
  assert.equal(selectors.length,36,'18 additional NAM slots and 18 IR slots share qualified donor loaders');
  assert.ok(selectors.every(item=>['nam','ir'].includes(equipmentResourceKind(item)??'')),
    'No unrelated pedal or amplifier becomes available without a real donor');
  for(const [kind,module,base] of [['nam',3,0x10000000],['ir',6,0x0a100000]] as const) {
    assert.deepEqual(available.filter(item=>equipmentResourceKind(item)===kind).map(item=>item.id).sort(),
      Array.from({length:20},(_,index)=>`valeton:${module}:${base+index}`).sort());
  }
  assert.equal(available.length,173);
});

test('historical NAM/IR references stay separate from audio and never assert current installation',async()=>{
  const {inventory,coverage}=await loadValetonReferences(bundled);
  assert.equal(inventory.length,40);
  assert.equal(coverage.namSlots,20);assert.equal(coverage.irSlots,20);
  for(const kind of ['nam','ir']) assert.deepEqual(inventory.filter(item=>item.kind===kind).map(item=>item.bindings[0].slot).sort((a,b)=>a!-b!),Array.from({length:20},(_,i)=>i+1));
  for(const item of inventory){
    const valid=validateResource(item);
    assert.equal(valid.bindings[0].confirmed,false);
    assert.equal(valid.url,'');
    assert.equal(valid.metadata.contentKnown,false);
    assert.equal(valid.metadata.installationVerified,false);
    assert.equal(valid.metadata.audioIncluded,false);
    assert.match(String(valid.metadata.capturedAt),/^2026-10-22T/);
    assert.equal(valid.metadata.source,'studio-valeton-inventory');
    assert.equal(Object.hasOwn(valid.metadata,'dataBase64'),false);
  }
  assert.equal(inventory.find(item=>item.kind==='nam'&&item.bindings[0].slot===19)?.name,'SoldanoSLO100Le');
  // The two IR display names are intentionally ambiguous, never silently expanded.
  assert.equal(inventory.find(item=>item.kind==='ir'&&item.bindings[0].slot===12)?.name,'Marshall19');
  assert.equal(inventory.find(item=>item.kind==='ir'&&item.bindings[0].slot===13)?.name,'Marshall19');
});

test('fresh references restore offline design without the original PRST or personal donor bank',async()=>{
  const before=await readFile(join(bundled,'donors.json'));
  const pack=await loadValetonReferences(bundled);
  const equipment=valetonGenerationEquipment(pack.template,pack.donors);
  const amp=equipment.find(item=>item.id==='valeton:4:117440565')!;
  const cab=equipment.find(item=>item.id==='valeton:6:436207904')!;
  assert.ok(amp);assert.ok(cab);
  const rig=decodeValetonPrst(pack.template);rig.name='REF QA';rig.blocks=[makeBlock(amp),makeBlock(cab)];
  const output=await exportDevice(rig,'valeton',{name:'REF QA',slot:0,donors:pack.donors});
  const decoded=decodeValetonPrst(validatePrst(output.data));
  assert.equal(decoded.name,'REF QA');assert.equal(decoded.native?.slot,0);
  assert.equal(decoded.blocks.filter(block=>block.enabled).length,2);
  assert.equal(hasValetonSound(decoded),true);
  assert.deepEqual(await readFile(join(bundled,'donors.json')),before);
  assert.deepEqual(await readFile(join(bundled,'template.prst')),pack.template);
});

test('loaded copies never mutate installed snapshots and reload restores their identities',async()=>{
  const pack=await loadValetonReferences(bundled), originalHash=hash(pack.template), name=pack.inventory[0].name;
  pack.template.fill(0);pack.donors[0].dataBase64='modified';pack.inventory[0].name='User edit';pack.coverage.missingModelIds.length=0;
  const next=await loadValetonReferences(bundled);
  assert.equal(hash(next.template),originalHash);assert.notEqual(next.donors[0].dataBase64,'modified');
  assert.equal(next.inventory[0].name,name);assert.ok(next.coverage.missingModelIds.length>0);
});

test('modified file and forged manifest fail closed without rewriting or repairing anything',async()=>{
  const dir=await copyBundle();
  try{
    const file=join(dir,'donors.json'), data=await readFile(file);data[data.length-2]^=1;await writeFile(file,data);
    await assert.rejects(loadValetonReferences(dir),/Référence altérée : donors.json/);
    assert.deepEqual(await readFile(file),data);
    const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
    manifest.files[0].sha256=hash(data);await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest));
    await assert.rejects(loadValetonReferences(dir),/Empreinte du manifeste incorrecte/);
    assert.deepEqual((await readdir(dir)).sort(),['LISEZMOI.txt','donors.json','inventory.json','manifest.json','template.prst'].sort());
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('oversized, missing and truncated reference payloads produce actionable failure',async()=>{
  const dir=await copyBundle();
  try{
    await writeFile(join(dir,'inventory.json'),Buffer.alloc(256*1024+1));
    await assert.rejects(loadValetonReferences(dir),/Réinstaller RigStudio.*trop volumineux/);
    await rm(join(dir,'inventory.json'));
    await assert.rejects(loadValetonReferences(dir),/Réinstaller RigStudio/);
    await cp(join(bundled,'inventory.json'),join(dir,'inventory.json'));
    await writeFile(join(dir,'template.prst'),Buffer.alloc(1127));
    await assert.rejects(loadValetonReferences(dir),/Référence altérée : template.prst/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('reference plus personal donor banks remain bounded at 400 sources',async()=>{
  const {template,donors}=await loadValetonReferences(bundled);
  const combined=[...donors,...donors];
  assert.equal(valetonDonorEquipmentIds(combined).length,148);
  const available=valetonGenerationEquipment(template,combined);
  assert.equal(available.length,173);
  assert.deepEqual(available,valetonGenerationEquipment(template,donors),
    'Duplicating the bank must not duplicate selector entries or change qualified donor defaults');
  const observed=new Set(valetonDonorEquipmentIds(combined));
  assert.equal(available.filter(item=>observed.has(item.id)).length,137);
  assert.equal(available.filter(item=>!observed.has(item.id)).length,36);
  assert.throws(()=>valetonDonorEquipmentIds([...combined,donors[0]]),/400 sources/);
  assert.throws(()=>valetonGenerationEquipment(template,[...combined,donors[0]]),/400 sources/);
});
