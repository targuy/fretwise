import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import headrush from '../electron/headrush-catalog.json';
import valeton from '../electron/valeton-catalog.json';
import { buildAIContext, packEquipment } from '../electron/ai-context.js';
import { Store, validateRig } from '../electron/store.js';
import { REFERENCE_CATALOG, REFERENCE_MODEL_COVERAGE } from '../src/catalog.js';
import { makeBlock, newRig } from '../src/domain.js';
import type { ReferenceModelSource } from '../src/reference-catalog.js';
import { referenceSourceKey } from '../src/reference-catalog.js';
import persistedIds from '../src/reference-catalog-ids.json';
import { equipmentResourceKind } from '../src/resource-policy.js';

interface ValetonModel {
  module: number;
  uid: number;
  name: string;
  kind: string;
  origin: string;
}
interface HeadRushModel {
  module: string;
  category: string;
  params: { name: string; options?: string[] }[];
}
const valetonModels: ValetonModel[] = valeton.models;
const headrushModels: HeadRushModel[] = headrush.blocks;
const legacyIds = [
  'boss-tu3', 'boss-ns2', 'mxr-dynacomp', 'keeley-compressor-plus', 'dunlop-crybaby',
  'ibanez-ts808', 'boss-bd2', 'klon-centaur', 'proco-rat2', 'boss-ds1', 'ehx-big-muff',
  'dunlop-fuzz-face', 'mxr-phase90', 'ehx-small-clone', 'boss-ce2', 'boss-tr2',
  'mxr-carboncopy', 'boss-dd3', 'strymon-blue-sky', 'boss-ge7', 'fender-twin-reverb',
  'vox-ac30', 'marshall-jcm800', 'soldano-slo100', 'mesa-dual-rectifier',
  'marshall-1960a', 'nam-player', 'ir-loader',
];

test('musical display corrections retain every persisted source-to-reference identity', () => {
  const current = Object.fromEntries(REFERENCE_MODEL_COVERAGE.map(source =>
    [referenceSourceKey(source), source.referenceId]));
  for (const [key, id] of Object.entries(persistedIds)) assert.equal(current[key], id, key);
});

function valetonCoverage(model: ValetonModel): string {
  const id = `valeton:${model.module}:${model.uid}`;
  const matches = REFERENCE_MODEL_COVERAGE.filter(row => row.target === 'valeton' && row.equipmentId === id);
  assert.equal(matches.length, 1, `Exactly one generic representation for ${id} (${model.name})`);
  return matches[0].referenceId;
}

function valetonByName(name: string, module?: number): ValetonModel {
  const model = valetonModels.find(row => row.name === name && (module === undefined || row.module === module));
  assert.ok(model, `Expected source fixture ${name} in module ${module ?? 'any'}`);
  return model;
}

test('musical references preserve every old ID and are independent of native destinations', () => {
  const ids = REFERENCE_CATALOG.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length, 'No duplicated generic equipment IDs');
  assert.ok(ids.length > 250, 'The union includes individual amp/cab models, not only native containers');
  for (const id of legacyIds) assert.ok(ids.includes(id), `Legacy rig remains readable: ${id}`);
  for (const row of REFERENCE_CATALOG) {
    assert.deepEqual(row.targets, [], row.id);
    assert.doesNotMatch(row.id, /^(?:headrush|valeton|tone3000):/);
    assert.ok(row.name.trim(), row.id);
    assert.ok(row.category.trim(), row.id);
  }
  for (const coverage of REFERENCE_MODEL_COVERAGE) {
    assert.ok(ids.includes(coverage.referenceId), `${coverage.equipmentId} points to an available reference`);
  }
});

test('every musical Valeton model is covered while capture slots and empty modules are excluded', () => {
  for (const model of valetonModels) {
    const excluded = model.kind === 'None' || model.module === 3 ||
      model.module === 6 && model.uid >= 0x0a100000 && model.uid <= 0x0a100013;
    const id = `valeton:${model.module}:${model.uid}`;
    if (excluded) {
      assert.ok(!REFERENCE_MODEL_COVERAGE.some(row => row.target === 'valeton' && row.equipmentId === id), id);
    } else {
      valetonCoverage(model);
    }
  }
});

test('every HeadRush effect and each amp/cab selector choice has a generic representation', () => {
  const captureFamilies = new Set(['IR', 'IR (1024)', 'Neural Amp Modeler', 'Amp Clone', 'Pedal Clone', 'SuperClone', 'C-Verb']);
  const containers = new Map([
    ['Amp', 'Type'], ['ReValver Amp', 'Type'], ['Cab', 'CabType'], ['ReValver Cab', 'CabType'],
  ]);
  for (const model of headrushModels) {
    const base = model.module.replace(/ 2$/, '');
    const id = `headrush:${model.module}`;
    const rows = REFERENCE_MODEL_COVERAGE.filter(row => row.target === 'headrush' && row.equipmentId === id);
    if (captureFamilies.has(base)) {
      assert.deepEqual(rows, [], `No sound reference fabricated from ${model.module}`);
      continue;
    }
    const selector = containers.get(base);
    if (selector) {
      const parameter = model.params.find(row => row.name === selector);
      assert.ok(parameter?.options?.length, `${id} has native model choices`);
      assert.equal(rows.length, parameter.options.length, `All choices covered for ${id}`);
      assert.equal(new Set(rows.map(row => row.referenceId)).size, rows.length, `Distinct ${id} models stay distinct`);
      for (const value of parameter.options) {
        assert.equal(rows.filter(row => row.selector?.key === selector && row.selector.value === value).length, 1,
          `${id}.${selector}=${value}`);
      }
    } else {
      assert.equal(rows.length, 1, `One musical identity for ${id}`);
    }
    if (model.module.endsWith(' 2')) {
      for (const row of rows) {
        const original = REFERENCE_MODEL_COVERAGE.find(candidate => candidate.target === 'headrush' &&
          candidate.equipmentId === `headrush:${base}` &&
          candidate.selector?.key === row.selector?.key && candidate.selector?.value === row.selector?.value);
        assert.ok(original, `Original identity for ${id}`);
        assert.equal(row.referenceId, original.referenceId, `Second native slot does not create a second reference: ${id}`);
      }
    }
  }
});

test('deduplication merges native placement copies without erasing different musical equipment', () => {
  const ts9 = valetonCoverage(valetonByName('OD 9', 0));
  assert.equal(ts9, valetonCoverage(valetonByName('OD 9', 2)), 'The same TS9 in PRE and DST is one reference');
  assert.notEqual(ts9, valetonCoverage(valetonByName('Green OD')), 'TS9 and TS808 remain distinct');
  assert.equal(valetonCoverage(valetonByName('Green OD')), 'ibanez-ts808');
  assert.equal(valetonCoverage(valetonByName('Blues OD', 0)), 'boss-bd2');
  assert.equal(valetonCoverage(valetonByName('Penesas', 0)), 'klon-centaur');
  assert.notEqual(valetonCoverage(valetonByName('COMP4')), 'keeley-compressor-plus',
    'An unspecified Keeley Compressor is not established as Compressor Plus');
  assert.notEqual(valetonCoverage(valetonByName('Darktale')), 'proco-rat2',
    'An LM308 Rat is not silently equated with RAT 2');
  assert.notEqual(valetonCoverage(valetonByName('Gate 2')), valetonCoverage(valetonByName('Gate 3')),
    'The origin Original cannot merge different models');
  assert.notEqual(valetonCoverage(valetonByName('Hold')), valetonCoverage(valetonByName('Freeze')),
    'Missing manufacturer references cannot merge unrelated effects');
  const peavey = (label: string): string => {
    const row = REFERENCE_MODEL_COVERAGE.find(candidate => candidate.equipmentId === 'headrush:ReValver Amp' &&
      candidate.selector?.key === 'Type' && candidate.selector.value === label);
    assert.ok(row, label);
    return row.referenceId;
  };
  for (const channel of ['Clean', 'Crunch', 'Lead']) {
    assert.notEqual(peavey(`05 Peavey 6505 ${channel}`), peavey(`05 Peavey 6505+ ${channel}`),
      `The plus model is a different amplifier in channel ${channel}`);
  }
});

test('every reference has valid editable defaults and old physical settings remain unchanged', () => {
  for (const equipment of REFERENCE_CATALOG) {
    assert.equal(new Set(equipment.parameters.map(row => row.key)).size, equipment.parameters.length,
      `Unique parameter keys for ${equipment.id}`);
    const rig = { ...newRig(), blocks: [makeBlock(equipment)] };
    assert.deepEqual(validateRig(rig, REFERENCE_CATALOG, []).blocks[0].settings, rig.blocks[0].settings,
      `Defaults validate for ${equipment.id}`);
  }
  assert.deepEqual(makeBlock(REFERENCE_CATALOG.find(row => row.id === 'ibanez-ts808')!).settings,
    { overdrive: 3, tone: 5, level: 5 });
  assert.deepEqual(makeBlock(REFERENCE_CATALOG.find(row => row.id === 'proco-rat2')!).settings,
    { distortion: 5, filter: 5, volume: 5 });
  const revalver = REFERENCE_MODEL_COVERAGE.find(row => row.equipmentId === 'headrush:ReValver Amp')!;
  const amp = REFERENCE_CATALOG.find(row => row.id === revalver.referenceId)!;
  for (const [key, label] of [['level', 'Level'], ['bright', 'Bright'], ['tremolo', 'Tremolo']]) {
    assert.equal(amp.parameters.find(parameter => parameter.key === key)?.label, label,
      'A captured amp label must not be reused for every model');
  }
  for (const [name, brand] of [['Tube Driver', 'B. K. Butler'], ['5-band EQ', 'Mesa/Boogie']]) {
    assert.ok(REFERENCE_CATALOG.some(row => row.name === name && row.manufacturer === brand),
      `Multi-word manufacturer stays complete: ${brand}`);
  }
});

test('packed musical AI context retains the full union with the same models and writable controls', () => {
  const eligible = REFERENCE_CATALOG.filter(row => row.category !== 'Accordeur' && !equipmentResourceKind(row));
  const result = buildAIContext({ description: 'Build a musical design from the full available palette',
    kind: 'sound', target: 'reference', language: 'en', equipment: eligible, resources: [] });
  assert.deepEqual(result.manifest.equipmentIds.slice().sort(), eligible.map(row => row.id).sort());
  const prompt: { equipment: { id: string }[]; stage: string; resources: unknown[] } = JSON.parse(result.prompt);
  assert.equal(prompt.stage, 'musical-design');
  assert.deepEqual(prompt.resources, []);
  assert.deepEqual(prompt.equipment.map(row => row.id).sort(), eligible.map(row => row.id).sort());
  assert.ok(result.manifest.promptBytes < 400 * 1024, 'Full union fits the context ceiling without clipping');
  const packed = packEquipment(eligible);
  for (const equipment of eligible) {
    const row = packed.equipment.find(candidate => candidate.id === equipment.id);
    assert.ok(row, equipment.id);
    assert.deepEqual(row.parameterKeys, equipment.parameters.map(parameter => parameter.key));
    if (equipment.referenceSources) {
      const definitions = packed.catalogueDefinitions;
      const profile = definitions.profiles[row.profileRef];
      const columns = definitions.referenceSourceColumns!;
      // Decode positional rows by column name only: the model reads them the same way.
      const sources = (profile.referenceSources as (string | number)[][]).map(values => {
        const cell = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
        return { target: cell.target, equipmentId: cell.equipmentId, name: cell.name,
          ...(cell.selectorKey === undefined ? {} : { selector: { key: cell.selectorKey, value: cell.selectorValue } }),
          source: definitions.texts[cell.sourceText as number] } as ReferenceModelSource;
      });
      assert.deepEqual(sources, equipment.referenceSources,
        `All source evidence is restored from the shared text table for ${equipment.id}`);
    }
  }
});

test('a newly covered pedal and an old reference retain independent settings through library reopen', async () => {
  const addedId = valetonCoverage(valetonByName('OD 9', 0));
  const old = REFERENCE_CATALOG.find(row => row.id === 'ibanez-ts808')!;
  const added = REFERENCE_CATALOG.find(row => row.id === addedId)!;
  const draft = { ...newRig(), name: 'Reference union regression', blocks: [makeBlock(old), makeBlock(added)] };
  draft.blocks[0].settings.overdrive = 6.2;
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-reference-union-'));
  const path = join(directory, 'library.sqlite');
  let store = new Store(path, REFERENCE_CATALOG);
  try {
    await store.initialize();
    const saved = store.saveRig(draft);
    store.close();
    store = new Store(path, REFERENCE_CATALOG);
    await store.initialize();
    assert.deepEqual(store.listRigs(), [saved]);
    assert.equal(saved.blocks[0].settings.overdrive, 6.2);
    assert.equal(saved.blocks[1].equipmentId, addedId);
    assert.deepEqual(saved.blocks[1].settings, draft.blocks[1].settings);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
