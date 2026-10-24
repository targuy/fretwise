import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { REFERENCE_NAM_BANK,buildReferenceNamResources,loadReferenceNamBank,planReferenceNamImport } from '../scripts/reference-nam-bank.js';
import { validateResource } from '../electron/store.js';
import { enrichResources } from '../electron/resource-enrichment.js';
import { buildAIContext } from '../electron/ai-context.js';
import { headrushGenerationEquipment } from '../electron/headrush.js';
import { localDeviceEquipment,composeValetonPrst,decodeValetonPrst,valetonGenerationEquipment,validatePrst } from '../electron/devices.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { assertResourceChain,validateGeneratedResourcePolicy } from '../src/resource-policy.js';
import { makeBlock,newRig } from '../src/domain.js';

test('20 reference cards preserve user names/styles and explicit GP-150 slot declarations without inventing HeadRush paths',()=>{
  const resources=buildReferenceNamResources();
  assert.equal(resources.length,20);assert.equal(new Set(resources.map(resource=>resource.id)).size,20);
  for(const [index,resource] of resources.entries()){
    const entry=REFERENCE_NAM_BANK.entries[index],identity=`user-declared:${REFERENCE_NAM_BANK.id}:${entry.number}`;
    assert.equal(resource.id,`studio:headrush:${createHash('sha256').update(identity).digest('hex').slice(0,32)}`);
    assert.equal(resource.name,entry.name);assert.ok(resource.description.includes(entry.genre));assert.ok(resource.description.includes(entry.amp));assert.ok(resource.description.includes(entry.usage));
    assert.match(resource.description,/privilégiée par l’utilisateur/);assert.equal(resource.role,'amp_cab');assert.equal(resource.aiEnabled,true);
    assert.equal(resource.metadata.identity,identity);assert.equal(resource.metadata.confidence,'user-declared');assert.equal(resource.metadata.roleUserConfirmed,true);
    assert.equal(resource.url,'');assert.equal(resource.localFile,undefined);
    assert.deepEqual(resource.bindings.map(({target,confirmed,slot,fileName})=>({target,confirmed,slot,fileName})),[
      {target:'headrush',confirmed:false,slot:undefined,fileName:undefined},{target:'valeton',confirmed:true,slot:entry.number,fileName:undefined}]);
    assert.ok(resource.description.includes(`Slot NAM GP-150 ${entry.number} confirmé par l’utilisateur`));
    assert.equal((resource.metadata.provenance as Record<string,unknown>).valetonSlotsMatchNumbers,true);
    assert.equal(resource.metadata.installationVerified,false,'No device inspection is claimed');
    assert.deepEqual(validateResource(resource),resource);
  }
  const enriched=enrichResources(resources).resources;
  assert.ok(enriched.every((resource,index)=>resource.role==='amp_cab'&&resource.description===resources[index].description));
});

test('import plan is idempotent and never replaces existing card edits or revisions',()=>{
  const first=planReferenceNamImport(REFERENCE_NAM_BANK,[],{now:'2026-10-24T12:00:00.000Z'});
  assert.equal(first.counts.added,20);assert.equal(first.resourcesToSave.length,20);
  const edited=structuredClone(first.resourcesToSave);Object.assign(edited[0],{name:'Manual correction',role:'amp',aiEnabled:false,revision:8});
  edited[0].bindings=[{target:'valeton',slot:3,confirmed:true,notes:'Manually checked'}];
  const before=structuredClone(edited),again=planReferenceNamImport(REFERENCE_NAM_BANK,edited,{invalidatePreviousValetonNamBindings:true});
  assert.deepEqual(again.resourcesToSave,[]);assert.equal(again.counts.existingPreserved,20);assert.deepEqual(edited,before);
});

test('optional old Valeton NAM invalidation preserves paths, notes, revision, other targets and prior history',()=>{
  const references=buildReferenceNamResources(),old={...references[0],id:'tone3000:123',url:'https://www.tone3000.com/tones/test-123',revision:7,
    bindings:[{target:'headrush' as const,confirmed:true,fileName:'Neural Amp Modeler/User/old.nam',notes:'HeadRush untouched'},
      {target:'valeton' as const,confirmed:true,slot:11,fileName:'Old NAM',notes:'Original notes'}],
    metadata:{source:'tone3000-public-page',referenceNamBankHistory:[{event:'prior-note'}]}};
  const ir={...old,id:'tone3000:124',url:'https://www.tone3000.com/tones/test-124',kind:'ir' as const,role:'cab' as const};
  const pending={...old,id:'tone3000:125',url:'https://www.tone3000.com/tones/test-125',bindings:[{target:'valeton' as const,confirmed:false,slot:4,fileName:'Pending'}]};
  const existing=[...references,old,ir,pending],before=structuredClone(existing);
  assert.equal(planReferenceNamImport(REFERENCE_NAM_BANK,existing).resourcesToSave.length,0);
  const plan=planReferenceNamImport(REFERENCE_NAM_BANK,existing,{now:'2026-10-24T12:00:00.000Z',invalidatePreviousValetonNamBindings:true});
  assert.deepEqual(plan.invalidatedIds,[old.id]);assert.equal(plan.resourcesToSave.length,1);assert.equal(plan.counts.valetonNamBindingsInvalidated,1);
  const updated=plan.resourcesToSave[0];assert.equal(updated.revision,7);assert.deepEqual(updated.bindings[0],old.bindings[0]);
  assert.deepEqual(updated.bindings[1],{...old.bindings[1],confirmed:false});
  const history=updated.metadata.referenceNamBankHistory as Record<string,unknown>[];
  assert.deepEqual(history[0],{event:'prior-note'});assert.deepEqual(history[1].previousBinding,old.bindings[1]);assert.equal(history[1].previousRevision,7);
  assert.deepEqual(existing,before);
  assert.deepEqual(planReferenceNamImport(REFERENCE_NAM_BANK,existing.map(resource=>resource.id===updated.id?updated:resource),{invalidatePreviousValetonNamBindings:true}).resourcesToSave,[]);
});

test('20 combo declarations are generic and GP-150 candidates, remain unavailable for HeadRush and cannot stack a cabinet or IR',()=>{
  const resources=buildReferenceNamResources(),context=(target:'reference'|'headrush'|'valeton')=>buildAIContext({description:'User reference bank',kind:'sound',target,language:'fr',resources,
    equipment:target==='reference'?REFERENCE_CATALOG:target==='headrush'?headrushGenerationEquipment():localDeviceEquipment()});
  assert.equal(context('reference').manifest.resources.filter(resource=>resource.eligible).length,20);
  assert.equal(context('headrush').manifest.resources.filter(resource=>resource.eligible).length,0);
  assert.equal(context('valeton').manifest.resources.filter(resource=>resource.eligible).length,20);
  const nam={...makeBlock(REFERENCE_CATALOG.find(model=>model.id==='nam-player')!),resourceId:resources[0].id},rig={...newRig(),blocks:[nam]};
  assert.doesNotThrow(()=>validateGeneratedResourcePolicy(rig,resources,REFERENCE_CATALOG,'reference',[]));
  for(const model of [REFERENCE_CATALOG.find(model=>model.id==='ir-loader')!,REFERENCE_CATALOG.find(model=>model.category==='Baffle')!])
    assert.throws(()=>assertResourceChain({...rig,blocks:[nam,makeBlock(model)]},resources,REFERENCE_CATALOG),/contient déjà le baffle/);
});

test('table indices never become slots without the explicit slot confirmation flag',()=>{
  const {valetonSlotsMatchNumbers:_confirmed,...unconfirmedBank}=REFERENCE_NAM_BANK;
  for(const bank of [unconfirmedBank,{...unconfirmedBank,valetonSlotsMatchNumbers:false}]){
    const resources=buildReferenceNamResources(bank);
    assert.ok(resources.every(resource=>resource.bindings.every(binding=>binding.confirmed===false&&binding.slot===undefined&&binding.fileName===undefined)));
    const context=buildAIContext({description:'Unconfirmed index',kind:'sound',target:'valeton',language:'fr',equipment:localDeviceEquipment(),resources});
    assert.equal(context.manifest.resources.filter(resource=>resource.eligible).length,0);
  }
});

test('all 20 declared slots compile offline to exact NAM UIDs while preset105 and cabinet bypass stay distinct',async()=>{
  const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const resources=buildReferenceNamResources(),equipment=valetonGenerationEquipment(pack.template,pack.donors);
  const model=equipment.find(item=>item.id.startsWith('valeton:3:'))!;
  assert.ok(model,'A qualified NAM source record is available in the shipped bank');
  const sourceHash=createHash('sha256').update(pack.template).digest('hex');
  const donors=pack.donors.map(donor=>Buffer.from(donor.dataBase64,'base64'));
  const donorHashes=donors.map(data=>createHash('sha256').update(data).digest('hex'));
  for(const [index,resource] of resources.entries()){
    const rig={...decodeValetonPrst(pack.template),name:`NAM${index+1}`,blocks:[{...makeBlock(model),resourceId:resource.id}]};
    const output=composeValetonPrst(rig,pack.template,{name:rig.name,slot:105,resources},donors);
    const decoded=decodeValetonPrst(validatePrst(output)),nam=decoded.blocks.find(block=>block.equipmentId.startsWith('valeton:3:'))!;
    assert.equal(nam.equipmentId,`valeton:3:${0x10000000+index}`);assert.equal(nam.enabled,true);
    assert.equal(output.readUInt32LE(132+68*3+4),0x10000000+index);
    assert.equal(decoded.native?.slot,105);assert.equal(output.readUInt16LE(4),105);
    assert.equal(decoded.blocks.find(block=>block.equipmentId.startsWith('valeton:6:'))!.enabled,false);
    assert.equal(decoded.blocks.filter(block=>block.enabled).length,1);
  }
  assert.equal(createHash('sha256').update(pack.template).digest('hex'),sourceHash);
  assert.deepEqual(donors.map(data=>createHash('sha256').update(data).digest('hex')),donorHashes);
});

test('malformed bank identities and duplicate indices fail before constructing any import',()=>{
  assert.throws(()=>loadReferenceNamBank({...REFERENCE_NAM_BANK,entries:REFERENCE_NAM_BANK.entries.slice(1)}),/exactement 20/);
  assert.throws(()=>loadReferenceNamBank({...REFERENCE_NAM_BANK,entries:REFERENCE_NAM_BANK.entries.map(entry=>({...entry,number:1}))}),/dupliqué/);
  assert.throws(()=>loadReferenceNamBank({...REFERENCE_NAM_BANK,declaredAt:'2026-02-30'}),/date/);
  assert.throws(()=>loadReferenceNamBank({...REFERENCE_NAM_BANK,role:'amp'}),/rôle/);
  assert.throws(()=>loadReferenceNamBank({...REFERENCE_NAM_BANK,valetonSlotsMatchNumbers:'true'}),/Confirmation/);
  assert.throws(()=>buildReferenceNamResources(REFERENCE_NAM_BANK,'invalid timestamp'));
});
