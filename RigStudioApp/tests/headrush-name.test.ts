import test from 'node:test';
import assert from 'node:assert/strict';
import { HEADRUSH_NAME_MAX_LENGTH, headrushRigName, headrushPreviewName } from '../src/headrush-name.js';
import { headrushBinding } from '../electron/headrush.js';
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
