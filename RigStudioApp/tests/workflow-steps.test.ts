import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adaptationDraft, inferDesignTarget, valetonExportIssue, valetonPresetSlot } from '../src/rig-workflow.js';
import { newRig, type Equipment } from '../src/domain.js';
import { Store } from '../electron/store.js';

const reference:Equipment={id:'reference-amp',name:'Amplificateur réel',manufacturer:'Reference',description:'',category:'Amplificateur',targets:[],parameters:[{key:'gain',label:'Gain',default:5,min:0,max:10}]};
const headrush:Equipment={...reference,id:'headrush:Fixture',name:'Amplificateur HeadRush',targets:['headrush']};
const valeton:Equipment={...reference,id:'valeton:4:1',name:'Amplificateur GP-150',targets:['valeton'],valetonModel:{kind:'Amp',usable:true}};

test('workflow keeps generic original and adapted copy with persistent provenance across reopening',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-workflow-')),path=join(directory,'library.sqlite');
  let store=new Store(path,[reference,headrush,valeton]);
  try {
    await store.initialize();
    const draft=newRig(); draft.name='Punk UK 1977–1982 — sec et frontal';
    draft.blocks=[{id:'original-amp',equipmentId:reference.id,name:reference.name,enabled:true,settings:{gain:6}}];
    assert.equal(inferDesignTarget(draft),'reference'); assert.equal(draft.native,undefined); assert.equal(draft.adaptation,undefined);
    const original=store.saveRig(draft), copy=adaptationDraft(original,'headrush');
    copy.name='Punk HeadRush'; copy.blocks=[{id:'native-amp',equipmentId:headrush.id,name:headrush.name,enabled:true,settings:{gain:7}}];
    const adapted=store.saveRig(copy);
    assert.notEqual(adapted.id,original.id);
    assert.deepEqual(adapted.adaptation,{sourceRigId:original.id,sourceName:original.name,sourceRevision:1,target:'headrush',adaptedAt:copy.createdAt});
    assert.equal(store.listRigs().length,2); assert.deepEqual(store.listRigs().find(rig=>rig.id===original.id),original);
    const updated=store.saveRig({...adapted,blocks:adapted.blocks.map(block=>({...block,settings:{gain:8}}))});
    assert.deepEqual(store.listRigs().find(rig=>rig.id===original.id),original,'Editing device copy never changes generic original');
    store.close(); store=new Store(path,[reference,headrush,valeton]); await store.initialize();
    assert.deepEqual(store.listRigs().find(rig=>rig.id===updated.id),updated);
    assert.deepEqual(store.listRigs().find(rig=>rig.id===original.id),original);
  } finally {store.close();await rm(directory,{recursive:true,force:true});}
});

test('installed GP-150 references remove source prerequisite but still require an adapted chain',()=>{
  const generic=newRig();generic.blocks=[{id:'amp',equipmentId:reference.id,name:reference.name,enabled:true,settings:{gain:6}}];
  assert.match(valetonExportIssue(generic,[reference,valeton],true)!,/Adaptez d’abord une copie/);
  const adapted=adaptationDraft(generic,'valeton');
  adapted.blocks=[{id:'native-amp',equipmentId:valeton.id,name:valeton.name,enabled:true,settings:{gain:7}}];
  assert.equal(adapted.native,undefined);
  assert.equal(valetonExportIssue(adapted,[reference,valeton],true),undefined);
  assert.match(valetonExportIssue(adapted,[reference,valeton],false)!,/base GP-150 est indisponible/);
});

test('GP-150 destination slot is explicit and bounded; empty input never silently means source slot or zero',()=>{
  assert.equal(valetonPresetSlot('0'),0);assert.equal(valetonPresetSlot('199'),199);assert.equal(valetonPresetSlot(' 105 '),105);
  for(const value of ['',' ','200','-1','1.5','NaN','Infinity','1e2']) assert.equal(valetonPresetSlot(value),undefined,value);
});
