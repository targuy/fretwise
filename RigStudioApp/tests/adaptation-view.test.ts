import assert from 'node:assert/strict';
import test from 'node:test';
import { editableRigIssues, equipmentInsertIssue, nativeBlockName, nativeResourceLocation, navigateHistory, recordEdit, valetonPresetName, visibleBlockParameters } from '../src/adaptation-view';
import { makeBlock, newRig } from '../src/domain';
import type { Equipment, Rig, ToneResource } from '../src/domain';

const amp: Equipment = {id:'headrush:Amp',name:'HeadRush Amp',category:'Amplificateur',manufacturer:'HeadRush',description:'',targets:['headrush'],parameters:[
  {key:'Type',label:'Type',default:'59 Tweed',required:true,options:['59 Tweed','82 Lead 800']},
  {key:'Gain',label:'Gain',default:50,min:0,max:100},
  {key:'Unused',label:'Unused',default:50,min:0,max:100},
  {key:'TweedOnly',label:'Tweed only',default:2,visibleWhen:{key:'Type',values:['59 Tweed']}},
]};
const nam: Equipment={id:'headrush:Neural Amp Modeler',name:'NAM',category:'Capture NAM',manufacturer:'HeadRush',description:'',targets:['headrush'],parameters:[]};
const cab: Equipment={...amp,id:'headrush:Cab',name:'Cab',category:'Baffle',parameters:[]};
const slot8: Equipment={...amp,id:'valeton:3:268435463',name:'GP-150 NAM8',targets:['valeton'],parameters:[],valetonModel:{kind:'NAM8',usable:true}};
const capture: ToneResource={id:'jcm800',name:'JCM800 AMP+CAB',kind:'nam',url:'',description:'',retrievedAt:'',role:'amp_cab',metadata:{},bindings:[{target:'headrush',confirmed:true,fileName:'Neural Amp Modeler/User/Marshall Jcm800 + V30 1960 - Jcm800.nam'},{target:'valeton',confirmed:true,slot:8}]};

test('GP-150 native name suggestions are valid and distinguish variants',()=>{
  assert.equal(valetonPresetName('Back in Black — AC/DC','internal'),'BIBINT');
  assert.equal(valetonPresetName('Back in Black — AC/DC','nam'),'BIBNAM');
  for(const name of ['Été électrique très intense','NAM','纯净声音','#RS Back in Black']){
    assert.match(valetonPresetName(name,'internal'),/^[A-Z0-9]{1,8}$/);
    assert.notEqual(valetonPresetName(name,'internal'),valetonPresetName(name,'nam'));
  }
});

test('native identity uses required selected model rather than user nickname or first default',()=>{
  const block={...makeBlock(amp),name:'Crunch Marshall',settings:{Type:'82 Lead 800',Gain:32}};
  assert.equal(nativeBlockName(block,amp),'82 Lead 800');
  assert.deepEqual(visibleBlockParameters(block,amp).map(item=>item.key),['Type','Gain']);
  assert.deepEqual(visibleBlockParameters(block,amp,true).map(item=>item.key),['Type','Gain','Unused']);
  assert.equal(nativeResourceLocation(capture,'headrush'),capture.bindings[0].fileName);
  assert.equal(nativeResourceLocation(capture,'valeton'),'NAM/IR · 8');
});

test('editing constraints enforce target, capacity and unique GP-150 module even for replacement',()=>{
  const gp={...newRig(),blocks:[makeBlock(slot8)]};
  assert.equal(equipmentInsertIssue(gp,slot8),'Ce module GP-150 existe déjà. Remplacez son modèle dans le bloc existant.');
  assert.equal(equipmentInsertIssue(gp,slot8,gp.blocks[0].id),undefined);
  assert.equal(equipmentInsertIssue(gp,amp),'Choisissez un modèle du catalogue de cet appareil.');
  const hr={...newRig(),blocks:Array.from({length:14},()=>makeBlock(amp))};
  assert.equal(equipmentInsertIssue(hr,amp),'Le HeadRush accepte au maximum 14 blocs.');
  assert.equal(equipmentInsertIssue(hr,amp,hr.blocks[0].id),undefined);
  assert.equal(equipmentInsertIssue({...newRig(),toneNative:{profile:'tone3000-preset-v1',sha256:'',byteLength:1,fileName:'x.t3kpreset'}},amp),'La chaîne TONE3000 se modifie dans le preset source du plugin.');
});

test('NAM AMP+CAB warns about actual active duplicate stages, permits bypass and flags missing install',()=>{
  const block={...makeBlock(nam),resourceId:capture.id};
  const rig:Rig={...newRig(),blocks:[block],adaptation:{target:'headrush',variant:'nam',sourceRigId:'source',sourceName:'Back in Black',sourceRevision:1,adaptedAt:''}};
  assert.deepEqual(editableRigIssues(rig,[nam,cab,amp],[capture]),[]);
  assert.ok(editableRigIssues({...rig,blocks:[block,makeBlock(cab)]},[nam,cab,amp],[capture]).some(issue=>issue.includes('baffle')));
  assert.ok(editableRigIssues({...rig,blocks:[block,makeBlock(amp)]},[nam,cab,amp],[capture]).some(issue=>issue.includes('amplificateur')));
  assert.deepEqual(editableRigIssues({...rig,blocks:[block,{...makeBlock(cab),enabled:false}]},[nam,cab],[capture]),[]);
  assert.ok(editableRigIssues(rig,[nam],[]).some(issue=>issue.includes('installé')));
  assert.match(equipmentInsertIssue(rig,amp)??'',/capture comme ampli/);
  assert.match(equipmentInsertIssue(rig,cab,undefined,[capture])??'',/AMP\+CAB/);
  assert.match(equipmentInsertIssue({...rig,adaptation:{...rig.adaptation!,variant:'internal'}},nam)??'',/modèles internes/);
});

test('undo and redo retain current database revision, clone states and reject a different rig',()=>{
  const original={...newRig(),name:'Back in Black',revision:1,blocks:[makeBlock(amp)]};
  const changed={...structuredClone(original),name:'Changed',revision:2};
  const history=recordEdit({past:[],future:[]},original);
  original.name='External mutation';
  const undo=navigateHistory(history,changed,'undo')!;
  assert.equal(undo.rig.name,'Back in Black');assert.equal(undo.rig.revision,2);
  const redo=navigateHistory(undo.history,undo.rig,'redo')!;
  assert.equal(redo.rig.name,'Changed');
  assert.equal(navigateHistory(history,{...changed,id:'another'},'undo'),undefined);
  assert.deepEqual(recordEdit(undo.history,undo.rig).future,[]);
});
