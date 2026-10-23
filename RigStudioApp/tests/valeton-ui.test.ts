import test from 'node:test';
import assert from 'node:assert/strict';
import { isValetonUsableEquipment, valetonUsableModels, valetonChainSummary, valetonExportIssue } from '../src/rig-workflow.js';
import { newRig, type Equipment } from '../src/domain.js';

const model = (id:string,kind:string,usable:boolean,name=kind):Equipment => ({id,name,manufacturer:'Valeton',category:'GP-150',description:'',parameters:[],targets:['valeton'],valetonModel:{kind,usable}});
const none = model('valeton:0:100663299','None',false,'Empty source');
const amp = model('valeton:4:16777216','Amp',true,'UK Amp');
const volume = model('valeton:11:100663299','Volume',true,'Volume');
const unresolved = model('valeton:4:999','Amp',false,'Unqualified Amp');
const equipment = [none,amp,volume,unresolved];

test('GP-150 choices use qualified metadata, never display names or the shared None/Volume UID', () => {
  assert.equal(isValetonUsableEquipment(none),false);
  assert.equal(isValetonUsableEquipment({...none,name:'Real amp'}),false);
  assert.equal(isValetonUsableEquipment(amp),true);
  assert.equal(isValetonUsableEquipment({...amp,name:'None'}),true);
  assert.equal(isValetonUsableEquipment(volume),true);
  assert.equal(isValetonUsableEquipment(unresolved),false);
  assert.equal(isValetonUsableEquipment({...amp,valetonModel:undefined}),false);
  assert.equal(isValetonUsableEquipment({...amp,id:'headrush:Amp'}),false);
});

test('GP-150 bank counts usable unique models and excludes None, unknown and unqualified records', () => {
  assert.deepEqual(valetonUsableModels(equipment,[none.id,amp.id,amp.id,volume.id,unresolved.id,'valeton:9:unknown']).map(item=>item.id),[amp.id,volume.id]);
  assert.deepEqual(valetonUsableModels(equipment,[none.id]),[]);
});

test('empty native chains remain inspectable, cannot export as a designed rig, and donors stay available', () => {
  const rig=newRig();
  rig.native={target:'valeton',profile:'gp150_native_1128_capture_01',dataBase64:'unused UI metadata',sha256:'0'.repeat(64),slot:105};
  rig.blocks=[{id:'empty',equipmentId:none.id,name:'None',enabled:false,settings:{}}];
  const saved=structuredClone(rig);
  assert.deepEqual(valetonChainSummary(rig,equipment),{count:1,usable:0,active:0,empty:1});
  assert.match(valetonExportIssue(rig,equipment)!,/aucun modèle GP-150 utilisable et actif/);
  assert.deepEqual(rig,saved,'Inspection must preserve the original empty block');
  assert.equal(valetonUsableModels(equipment,[amp.id]).length,1,'An empty source does not disqualify donor models');
  rig.blocks.push({id:'amp',equipmentId:amp.id,name:amp.name,enabled:false,settings:{}});
  assert.equal(valetonChainSummary(rig,equipment).usable,1);
  assert.match(valetonExportIssue(rig,equipment)!,/activez-le/);
  rig.blocks[1].enabled=true;
  assert.equal(valetonExportIssue(rig,equipment),undefined);
  assert.deepEqual(valetonChainSummary(rig,equipment),{count:2,usable:1,active:1,empty:1});
});

test('GP-150 volume remains editable but cannot make an otherwise empty chain exportable', () => {
  const rig=newRig();
  rig.native={target:'valeton',profile:'gp150_native_1128_capture_01',dataBase64:'unused UI metadata',sha256:'0'.repeat(64),slot:105};
  rig.blocks=[{id:'empty',equipmentId:none.id,name:'None',enabled:false,settings:{}},
    {id:'volume',equipmentId:volume.id,name:'Volume',enabled:true,settings:{}}];
  assert.equal(isValetonUsableEquipment(volume),true);
  assert.deepEqual(valetonChainSummary(rig,equipment),{count:2,usable:1,active:0,empty:1});
  assert.match(valetonExportIssue(rig,equipment)!,/volume seul ne suffit pas/);
});
