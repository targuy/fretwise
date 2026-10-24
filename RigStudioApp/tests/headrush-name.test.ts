import test from 'node:test';
import assert from 'node:assert/strict';
import { HEADRUSH_NAME_MAX_LENGTH, headrushRigName, headrushPreviewName } from '../src/headrush-name.js';
import { applyHeadrush, headrushBinding, previewHeadrush } from '../electron/headrush.js';
import { configureHeadrushRuntime } from '../electron/headrush-runtime.js';
import { newRig } from '../src/domain.js';

test('HeadRush physical name drops subtitle, keeps year range and normalizes old prefixes', () => {
  const title = 'Punk UK 1977–1982 — sec, nerveux et frontal';
  assert.equal(headrushRigName(title),'#RS Punk UK 1977-1982');
  for (const prefix of ['#RS ', '#RS - ', '#FW - ', '#FW ', '#RS #FW - ', '#rs ']) {
    assert.equal(headrushRigName(prefix+title),'#RS Punk UK 1977-1982');
  }
  assert.equal(headrushRigName('Été électrique – chaleureux et ample'), '#RS Ete electrique');
  assert.equal(headrushRigName('Lead—description'), '#RS Lead');
});

test('HeadRush compact names stay idempotent and bounded with long words or hostile punctuation', () => {
  for (const title of ['A very long guitar preset title for a lot of effects', 'x'.repeat(200), 'A '+ 'x'.repeat(200), '', '#FW - ', '../Lead\\Cab:*?<>|\n', '🍃 été']) {
    const physical=headrushRigName(title);
    assert.ok(physical.length <= HEADRUSH_NAME_MAX_LENGTH);
    assert.match(physical,/^#RS [\x20-\x7e]+$/);
    assert.ok(!/[\\/:*?"<>|]/.test(physical));
    assert.equal(headrushRigName(physical),physical);
  }
  assert.equal(headrushRigName(''), '#RS Rig');
  assert.equal(headrushRigName('A very long guitar preset title for a lot of effects'), '#RS A very long guitar preset');
});

test('Binding changes physical name only, preserving full source title and library identity', () => {
  const rig=newRig(); rig.name='Punk UK 1977–1982 — sec, nerveux et frontal';
  rig.blocks=[{id:'amp',equipmentId:'headrush:Amp',name:'Amp',enabled:true,settings:{Type:'82 Lead 800 100W',Doubling:false,GainA:62}}];
  const before=structuredClone(rig);
  const binding=headrushBinding(rig) as {rig:{name:string};song:{title:string}};
  assert.equal(binding.rig.name,'#RS Punk UK 1977-1982');
  assert.equal(binding.song.title,rig.name);
  assert.deepEqual(rig,before);
});

test('Preview displays authoritative planned name with deterministic fallback before native response', () => {
  assert.equal(headrushPreviewName({rigName:'#RS Native name'},'Long original — subtitle'),'#RS Native name');
  for(const preview of [undefined,{}, {rigName:''}, {rigName:17}]) {
    assert.equal(headrushPreviewName(preview,'Long original — subtitle'),'#RS Long original');
  }
});

test('internal and NAM variants have distinct compact physical names and explicit overrides stay authoritative',()=>{
  for(const title of ['Back in Black — AC/DC', 'x'.repeat(100),'#RS Back in Black NAM','']){
    const internal=headrushRigName(title,'internal'),nam=headrushRigName(title,'nam');
    assert.notEqual(internal,nam);assert.ok(internal.endsWith(' INT'));assert.ok(nam.endsWith(' NAM'));
    for(const value of [internal,nam])assert.ok(value.length<=HEADRUSH_NAME_MAX_LENGTH);
    assert.equal(headrushRigName(internal,'internal'),internal);assert.equal(headrushRigName(nam,'nam'),nam);
  }
  const rig=newRig();rig.name='Back in Black — version interne';
  rig.adaptation={sourceRigId:'original',sourceName:'Back in Black',sourceRevision:1,target:'headrush',adaptedAt:new Date().toISOString(),variant:'internal'};
  rig.blocks=[{id:'amp',equipmentId:'headrush:Amp',name:'Amp',enabled:true,settings:{Type:'82 Lead 800 100W',Doubling:false}}];
  assert.equal((headrushBinding(rig) as {rig:{name:string}}).rig.name,'#RS Back in Black INT');
  assert.equal((headrushBinding(rig,[],'My chosen name') as {rig:{name:string}}).rig.name,'#RS My chosen name');
});

test('changing export name consumes the HeadRush preview before any device write',async()=>{
  const calls:string[]=[],connection={host:'core.test',allowWrite:true,revision:1};
  configureHeadrushRuntime({connection:()=>connection,dataDirectory:'synthetic-name-test',request:async(action,payload)=>{
    calls.push(action);assert.equal(action,'preview');
    return {previewId:'synthetic-preview',expiresAt:new Date(Date.now()+60000).toISOString(),preview:{mode:'create',applicable:true,host:payload.host,
      placements:[{slot:1,module:'Amp'}],steps:[{kind:'routing',path:'/Evil/Engine/Patch/Chain',method:null,payload:{Routing:0}}],
      device:{reachable:true,catalogCompatible:true,firmwareMatches:true,deviceName:'Test Core',appVersion:'5.2.0',loadedRig:'Saved rig'}}};
  }});
  const rig=newRig();rig.name='Back in Black';
  rig.blocks=[{id:'amp',equipmentId:'headrush:Amp',name:'Amp',enabled:true,settings:{Type:'82 Lead 800 100W',Doubling:false}}];
  const preview=await previewHeadrush(rig,[],'Chosen name');
  await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true,exportName:'Different name'}),/modifiés depuis/);
  assert.deepEqual(calls,['preview']);
  await assert.rejects(applyHeadrush(rig,[],{previewId:preview.previewId,confirm:true,exportName:'Chosen name'}),/absent ou expiré/);
});
