import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { headrushEquipment, prepareHeadrushBinding } from '../electron/headrush.js';
import { Store, validateRig } from '../electron/store.js';
import { newRig } from '../src/domain.js';
import type { Equipment } from '../src/domain.js';
import { headrushArtKey } from '../src/headrush-art.js';
import { catalogueEntries, makeCatalogueBlock } from '../src/headrush-catalogue.js';

const equipment = headrushEquipment();
const entries = catalogueEntries(equipment);
const ampIds = ['headrush:Amp', 'headrush:ReValver Amp'];
const cabIds = ['headrush:Cab', 'headrush:ReValver Cab'];

test('native catalogue contains every individual amp and cabinet rather than four collection headers', () => {
  assert.equal(entries.length, 318);
  assert.equal(new Set(entries.map(entry => entry.key)).size, entries.length);
  assert.equal(entries.filter(entry => ampIds.includes(entry.equipment.id)).length, 101);
  assert.equal(entries.filter(entry => cabIds.includes(entry.equipment.id)).length, 82);
  for (const id of [...ampIds, ...cabIds]) {
    const source = equipment.find(model => model.id === id)!;
    const selectorKey = ampIds.includes(id) ? 'Type' : 'CabType';
    const options = source.parameters.find(parameter => parameter.key === selectorKey)!.options!;
    const projected = entries.filter(entry => entry.equipment.id === id);
    assert.deepEqual(projected.map(entry => entry.label), options);
    assert.ok(!projected.some(entry => entry.label === source.name), id);
    for (const entry of projected) {
      assert.equal(entry.equipment, source);
      assert.equal(entry.collection, source.name);
      assert.equal(entry.kind, 'model');
      assert.equal(entry.settings[selectorKey], entry.label);
      if (source.parameters.some(parameter => parameter.key === 'Doubling')) assert.equal(entry.settings.Doubling, false);
    }
  }
});

test('model cards use each selected native illustration including nondefault amps and cabinets', () => {
  for (const entry of entries.filter(value => [...ampIds, ...cabIds].includes(value.equipment.id))) {
    const prefix = ampIds.includes(entry.equipment.id) ? 'amp' : 'cab';
    assert.equal(headrushArtKey(entry.equipment, entry.settings), `${prefix}:${entry.label}`);
  }
  const normal = entries.find(entry => entry.label === '05 Peavey 6505 Clean')!;
  const plus = entries.find(entry => entry.label === '05 Peavey 6505+ Clean')!;
  assert.ok(normal && plus);
  assert.notEqual(normal.key, plus.key);
});

test('duplicate module instances disappear without erasing original names or orphaned second instances', () => {
  const ids = new Set(equipment.map(model => model.id));
  assert.ok(!entries.some(entry => entry.equipment.id.endsWith(' 2') && ids.has(entry.equipment.id.slice(0, -2))));
  for (const id of ['headrush:Anxiety OD V2', 'headrush:12 String']) {
    assert.equal(entries.find(entry => entry.equipment.id === id)!.label, equipment.find(model => model.id === id)!.name);
  }
  const orphan = { id: 'headrush:Orphan 2', name: 'Orphan 2', category: 'HeadRush Effect',
    manufacturer: 'HeadRush', description: '', parameters: [], targets: ['headrush'] };
  assert.equal(catalogueEntries([orphan])[0].equipment.id, orphan.id);
});

test('file selectors expose primary file collections without creating resource identities or file settings', () => {
  assert.equal(entries.filter(entry => entry.kind === 'files').length, 7);
  for (const [id, root, type] of [
    ['headrush:IR', 'Impulse Responses', 2], ['headrush:IR (1024)', 'Impulse Responses', 2],
    ['headrush:Neural Amp Modeler', 'Neural Amp Modeler', 9],
    ['headrush:Amp Clone', 'Amp Clones', 7], ['headrush:Pedal Clone', 'Amp Clones', 7],
    ['headrush:SuperClone', 'SuperClones', 8], ['headrush:C-Verb', 'Reverbs', 12],
  ] as const) {
    const matches = entries.filter(entry => entry.equipment.id === id);
    assert.equal(matches.length, 1, id);
    assert.equal(matches[0].kind, 'files', id);
    assert.equal(matches[0].fileSelector?.root, root, id);
    assert.equal(matches[0].fileSelector?.fileType, type, id);
  }
  const model: Equipment = { id: 'headrush:IR', name: 'HeadRush IR', category: 'HeadRush Cab',
    manufacturer: 'HeadRush', description: 'IR loader', targets: ['headrush'],
    parameters: [{ key: 'Doubling', label: 'Doubling', default: true }],
    fileSelectors: [{ key: 'IR', label: 'Impulse response', root: 'Impulse Responses', fileType: 2 },
      { key: 'IR2', label: 'Second response', root: 'Impulse Responses', fileType: 2 }] };
  const [entry, ...other] = catalogueEntries([model]);
  assert.deepEqual(other, []);
  assert.equal(entry.kind, 'files');
  assert.equal(entry.fileSelector?.key, 'IR');
  assert.equal(entry.fileSelector?.root, 'Impulse Responses');
  const block = makeCatalogueBlock(entry);
  assert.equal(block.equipmentId, model.id);
  assert.equal(block.resourceId, undefined);
  assert.deepEqual(block.settings, { Doubling: false });
  const orphan = { ...model, fileSelectors: [model.fileSelectors![1]] };
  assert.equal(catalogueEntries([orphan])[0].fileSelector?.key, 'IR2');
});

test('explicit model selection validates, compiles and survives save/reopen without inheriting the first choice', async () => {
  const selected = [
    entries.find(entry => entry.equipment.id === 'headrush:Amp' && entry.label === '82 Lead 800 100W')!,
    entries.find(entry => entry.equipment.id === 'headrush:Cab' && entry.label === '8x10 Blue Line')!,
  ];
  for (const entry of selected) {
    const selector = ampIds.includes(entry.equipment.id) ? 'Type' : 'CabType';
    assert.notEqual(entry.settings[selector], entry.equipment.parameters.find(parameter => parameter.key === selector)!.default);
  }
  const rig = { ...newRig(), name: 'Selected native models', blocks: selected.map(makeCatalogueBlock) };
  const validated = validateRig(rig, equipment, []);
  assert.deepEqual(validated.blocks.map(block => block.equipmentId), ['headrush:Amp', 'headrush:Cab']);
  assert.equal(validated.blocks[0].settings.Type, '82 Lead 800 100W');
  assert.equal(validated.blocks[1].settings.CabType, '8x10 Blue Line');
  assert.doesNotThrow(() => prepareHeadrushBinding(validated));
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-native-catalogue-'));
  const path = join(directory, 'library.sqlite');
  let store = new Store(path, equipment);
  try {
    await store.initialize();
    const saved = store.saveRig(validated);
    store.close(); store = new Store(path, equipment); await store.initialize();
    assert.deepEqual(store.listRigs(), [saved]);
    assert.equal(store.listRigs()[0].blocks[0].settings.Type, selected[0].label);
    assert.equal(store.listRigs()[0].blocks[1].settings.CabType, selected[1].label);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('projection and block materialization leave source equipment and entry settings unchanged', () => {
  const before = structuredClone(equipment);
  const projected = catalogueEntries(equipment);
  const entry = projected.find(value => value.equipment.id === 'headrush:Amp')!;
  const first = makeCatalogueBlock(entry), second = makeCatalogueBlock(entry);
  first.settings.Type = 'Not a source mutation';
  assert.equal(second.settings.Type, entry.label);
  assert.equal(entry.settings.Type, entry.label);
  assert.deepEqual(equipment, before);
});
