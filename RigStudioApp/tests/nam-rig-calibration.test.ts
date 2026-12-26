import assert from 'node:assert/strict';
import test from 'node:test';
import type { Block, Equipment, Rig, ToneResource } from '../src/domain.js';
import type { NamCalibration, NamCalibrationField } from '../src/nam-calibration-domain.js';
import { applyNamRigCalibration } from '../src/nam-rig-calibration.js';
import { headrushEquipment } from '../electron/headrush.js';
import { tonePresetEquipment } from '../electron/tone-equipment.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { validateRig } from '../electron/store.js';

const sha = 'a'.repeat(64), fingerprint = 'b'.repeat(64);
const equipment = [...headrushEquipment(), ...tonePresetEquipment(), ...REFERENCE_CATALOG];
function evidence(values: NamCalibration['values'] = { inputLevelDbu: 12 }, source: NamCalibration['evidence'][number]['source'] = 'nam-metadata'): NamCalibration {
  const metadataKey: Record<NamCalibrationField, string> = { inputLevelDbu: 'input_level_dbu', outputLevelDbu: 'output_level_dbu',
    loudnessDb: 'loudness', inputGainDb: 'input_gain_db', outputGainDb: 'output_gain_db' };
  return { schema: 1, sha256: sha, fingerprint, status: 'documented', values,
    evidence: Object.entries(values).map(([field, value]) => ({ source, reference: `sha256:${sha}`,
      ...(source === 'nam-metadata' ? { path: `$.metadata.${metadataKey[field as NamCalibrationField]}` } : source === 'nam-description' ? { path: '$.metadata.description' } : {}),
      field: field as NamCalibrationField, value: value!, unit: field.endsWith('Dbu') ? 'dBu' : 'dB', scope: 'file' })), warnings: [] };
}
function resource(cal: NamCalibration | undefined = evidence(), local = true): ToneResource {
  return { id: `local:${sha}`, name: 'NAM at captured Gain 8', description: '', url: '', kind: 'nam', role: 'amp', retrievedAt: '2026-10-27T10:00:00Z',
    bindings: [{ target: 'headrush', confirmed: true, fileName: 'Neural Amp Modeler/User/Test.nam' }],
    ...(local ? { localFile: { sha256: sha, byteLength: 1200, format: 'nam', fileName: 'Test.nam' } } : {}), metadata: { ...(cal ? { namCalibration: cal } : {}) } };
}
function block(id = 'headrush:Neural Amp Modeler'): Block {
  const model = equipment.find(item => item.id === id)!;
  return { id: 'nam1', equipmentId: id, name: 'Test capture', enabled: true,
    resourceId: `local:${sha}`, settings: Object.fromEntries(model.parameters.map(control => [control.key, control.default])) };
}
function rig(value = block()): Rig {
  return { id: 'rig1', name: 'Calibration test', kind: 'sound', description: '', tags: [], notes: '', revision: 3,
    createdAt: '2026-10-27T10:00:00Z', updatedAt: '2026-10-27T10:00:00Z', blocks: [value] };
}

test('native Core delegates physical calibration at neutral display dB without touching output, EQ or model identity', () => {
  const original = rig(); original.blocks[0].settings.Output = -3;
  assert.equal(original.blocks[0].settings.Input, 0); assert.equal(original.blocks[0].settings.OutputMode, 'Normalize');
  const before = structuredClone(original), result = applyNamRigCalibration(original, [resource()], equipment);
  assert.equal(result.changed, true); assert.equal(result.rig.blocks[0].settings.CalibrateInput, true);
  assert.deepEqual(result.rows[0].changes, { CalibrateInput: { before: false, after: true } });
  assert.deepEqual(original, before);
  const expected = structuredClone(before); expected.blocks[0].settings.CalibrateInput = true;
  delete result.rig.blocks[0].namCalibration;
  assert.deepEqual(result.rig, expected);
});

test('confirmed inventory-only Core delegates to metadata-aware native control without claiming a file hash', () => {
  const r = resource(undefined, false); delete r.metadata.namCalibration;
  const result = applyNamRigCalibration(rig(), [r], equipment), trace = result.rig.blocks[0].namCalibration!;
  assert.equal(result.changed, true); assert.equal(trace.sha256, undefined);
  assert.equal(trace.sourcePath, 'Neural Amp Modeler/User/Test.nam');
  assert.ok(trace.fingerprint.startsWith('headrush-native:v1:'));
  assert.match(result.rows[0].warnings[0], /sans métadonnées.*sans effet/);
  assert.deepEqual(validateRig(result.rig, equipment, [r]).blocks[0].namCalibration, trace);
});

test('local absent calibration, unconfirmed inventory, wrong hash and package advice never authorize changes', () => {
  const noLevels = evidence({}); noLevels.status = 'unknown';
  const badHash = evidence(); badHash.sha256 = 'c'.repeat(64);
  const packageAdvice = evidence({ inputGainDb: -6 }, 'tone3000-description'); packageAdvice.evidence[0].scope = 'package';
  const unconfirmed = resource(undefined, false); delete unconfirmed.metadata.namCalibration; unconfirmed.bindings[0].confirmed = false;
  for (const r of [resource(noLevels), resource(badHash), resource(packageAdvice), unconfirmed]) {
    assert.equal(applyNamRigCalibration(rig(), [r], equipment).changed, false);
  }
});

test('root-unknown metadata cannot borrow matching child evidence or forged field paths', () => {
  for (const path of ['$.config.submodels[0].model.metadata.input_level_dbu', '$.metadata.output_level_dbu', 'metadata', undefined]) {
    const cal = evidence(); cal.status = 'incomplete'; cal.evidence[0].path = path;
    // The scalar is intentionally forged: no root evidence exists despite the matching child value.
    const candidate = rig(), result = applyNamRigCalibration(candidate, [resource(cal)], equipment);
    assert.equal(result.changed, false); assert.deepEqual(result.rig, candidate);
  }
});

test('only exact root metadata and root description paths authorize NAM author trims', () => {
  for (const source of ['nam-metadata', 'nam-description'] as const) {
    const root = evidence({ inputGainDb: -6 }, source), candidate = rig(block('nam-player'));
    assert.equal(applyNamRigCalibration(candidate, [resource(root)], equipment).rig.blocks[0].settings.inputGain, -6);
    for (const path of [source === 'nam-metadata' ? '$.config.submodels[0].model.metadata.input_gain_db' : '$.config.submodels[0].model.metadata.description',
      source === 'nam-metadata' ? '$.metadata.output_gain_db' : '$.metadata.notes', undefined]) {
      const child = structuredClone(root); child.evidence[0].path = path;
      const result = applyNamRigCalibration(candidate, [resource(child)], equipment);
      assert.equal(result.changed, false); assert.deepEqual(result.rig, candidate);
    }
  }
});

test('nonzero manual input, opaque controls, doubling, secondary NAM and multiple active NAM readers are preserved', () => {
  const manual = rig(); manual.blocks[0].settings.Input = 4;
  const opaque = rig(); delete opaque.blocks[0].settings.CalibrateInput;
  const doubling = rig(); doubling.blocks[0].settings.Doubling = true;
  const opaqueDoubling = rig(); delete opaqueDoubling.blocks[0].settings.Doubling;
  const secondary = rig(block('headrush:Neural Amp Modeler 2'));
  const multiple = rig(); multiple.blocks.push({ ...block(), id: 'nam2' });
  for (const candidate of [manual, opaque, doubling, opaqueDoubling, secondary, multiple]) {
    const before = structuredClone(candidate), result = applyNamRigCalibration(candidate, [resource()], equipment);
    assert.equal(result.changed, false); assert.deepEqual(result.rig, before);
  }
});

test('conflicting sources and disabled blocks remain unchanged', () => {
  const conflict = evidence(); conflict.status = 'conflict';
  const candidate = rig(); candidate.blocks[0].enabled = false;
  assert.equal(applyNamRigCalibration(rig(), [resource(conflict)], equipment).rows[0].status, 'conflict');
  assert.equal(applyNamRigCalibration(candidate, [resource()], equipment).changed, false);
});

test('source fingerprints prevent accumulation and protect manual edits after application', () => {
  const first = applyNamRigCalibration(rig(), [resource()], equipment);
  const second = applyNamRigCalibration(first.rig, [resource()], equipment);
  assert.equal(second.changed, false); assert.equal(second.rows[0].status, 'unchanged');
  const edited = structuredClone(first.rig); edited.blocks[0].settings.CalibrateInput = false;
  const manual = applyNamRigCalibration(edited, [resource()], equipment);
  assert.equal(manual.changed, false); assert.equal(manual.rows[0].status, 'manual-preserved');
  assert.equal(validateRig(manual.rig, equipment, [resource()]).blocks[0].settings.CalibrateInput, false);
  const newFacts = evidence(); newFacts.fingerprint = 'c'.repeat(64);
  const changedSource = applyNamRigCalibration(first.rig, [resource(newFacts)], equipment);
  assert.equal(changedSource.changed, false); assert.equal(changedSource.rows[0].status, 'source-changed');
});

test('explicit file-scoped author dB trims apply once to neutral Raw Core controls only', () => {
  const cal = evidence({ inputGainDb: -6, outputGainDb: -3 }, 'tone3000-description');
  const candidate = rig(); candidate.blocks[0].settings.OutputMode = 'Raw';
  const result = applyNamRigCalibration(candidate, [resource(cal)], equipment);
  assert.equal(result.changed, true); assert.equal(result.rig.blocks[0].settings.Input, -6); assert.equal(result.rig.blocks[0].settings.Output, -3);
  assert.equal(result.rig.blocks[0].settings.CalibrateInput, false);
  assert.deepEqual(result.rig.blocks[0].namCalibration?.settingsBefore, { Input: 0, Output: 0 });
  assert.equal(applyNamRigCalibration(result.rig, [resource(cal)], equipment).changed, false);
  assert.ok(validateRig(result.rig, equipment, [resource(cal)]).blocks[0].namCalibration);
});

test('native input calibration wins over author trims and never adds a manual dBu correction', () => {
  const cal = evidence({ inputLevelDbu: 18 });
  cal.values.inputGainDb = -6; cal.values.outputGainDb = -3;
  cal.evidence.push(...evidence({ inputGainDb: -6, outputGainDb: -3 }, 'tone3000-description').evidence);
  const candidate = rig(); candidate.blocks[0].settings.OutputMode = 'Raw';
  const result = applyNamRigCalibration(candidate, [resource(cal)], equipment);
  assert.equal(result.rig.blocks[0].settings.CalibrateInput, true);
  assert.equal(result.rig.blocks[0].settings.Input, 0); assert.equal(result.rig.blocks[0].settings.Output, 0);
});

test('generic dB input trim works while normalization uncertainty and manual values block other corrections', () => {
  const cal = evidence({ inputGainDb: -6, outputGainDb: -3 }, 'tone3000-description');
  const candidate = rig(block('nam-player'));
  const result = applyNamRigCalibration(candidate, [resource(cal)], equipment);
  assert.equal(result.rig.blocks[0].settings.inputGain, -6); assert.equal(result.rig.blocks[0].settings.outputGain, 0);
  const manual = rig(block('nam-player')); manual.blocks[0].settings.inputGain = 3;
  assert.equal(applyNamRigCalibration(manual, [resource(cal)], equipment).changed, false);
  const huge = evidence({ inputGainDb: 100 }, 'tone3000-description');
  assert.equal(applyNamRigCalibration(candidate, [resource(huge)], equipment).changed, false);
  const numericMetadata = evidence({ inputGainDb: -6 });
  assert.equal(applyNamRigCalibration(candidate, [resource(numericMetadata)], equipment).rig.blocks[0].settings.inputGain, -6);
});

test('GP-150 raw units and opaque TONE3000 machine calibration never receive invented conversions', () => {
  const cal = evidence({ inputGainDb: -6, outputGainDb: -3 }, 'tone3000-description');
  const raw: Equipment = { id: 'valeton:3:268435456', name: 'A2 Lite', manufacturer: 'Valeton', category: 'NAM', description: '', targets: ['valeton'],
    parameters: [{ key: '0', label: 'Gain', default: 50, min: 0, max: 100, unit: 'brut GP-150' }] };
  const valeton = rig({ ...block(), equipmentId: raw.id, settings: { '0': 50 } });
  assert.equal(applyNamRigCalibration(valeton, [resource(cal)], [...equipment, raw]).rows[0].status, 'unsupported');
  const tone = rig(block('tone3000:nam')); tone.blocks[0].settings.normalize = false;
  assert.equal(applyNamRigCalibration(tone, [resource(cal)], equipment).changed, false);
});

test('store rejects forged calibration traces but permits later manual edits with original provenance', () => {
  const r = resource(), result = applyNamRigCalibration(rig(), [r], equipment).rig;
  assert.ok(validateRig(result, equipment, [r]).blocks[0].namCalibration);
  for (const change of [
    { fingerprint: 'forged' }, { sha256: 'invalid' }, { arbitrary: true },
    { settingsBefore: { CalibrateInput: true } }, { applied: { CalibrateInput: false } },
    { settingsBefore: { Bass: 0 }, applied: { Bass: 3 } },
  ]) {
    const forged = structuredClone(result); Object.assign(forged.blocks[0].namCalibration!, change);
    assert.throws(() => validateRig(forged, equipment, [r]), /calibration|Empreinte/);
  }
  const inventory = resource(undefined, false); delete inventory.metadata.namCalibration;
  const delegated = applyNamRigCalibration(rig(), [inventory], equipment).rig;
  delegated.blocks[0].namCalibration!.sourcePath = 'Neural Amp Modeler/User/../Foreign.nam';
  assert.throws(() => validateRig(delegated, equipment, [inventory]), /calibration/);
});
