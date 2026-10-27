import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectNamCalibration, inspectToneCalibration, calibrateNamResource } from '../electron/nam-calibration.js';
import { ResourceFileVault } from '../electron/resource-files.js';
import type { Equipment, Rig, ToneResource } from '../src/domain.js';
import { applyNamRigCalibration } from '../src/nam-rig-calibration.js';

const url = 'https://www.tone3000.com/tones/test-capture-42';
const nam = (metadata: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({
  version: '0.7.0', architecture: 'WaveNet', metadata, weights: ['private-model-weights-never-in-summary'], ...patch,
}));
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const container = (models: unknown[], metadata: Record<string, unknown> = {}) => nam(metadata, { architecture: 'SlimmableContainer', config: { submodels: models.map(model => ({ max_value: 1, model })) } });
const model = (metadata: Record<string, unknown> = {}) => ({ architecture: 'WaveNet', metadata, weights: ['opaque'] });
const resource = (bytes: Uint8Array, patch: Partial<ToneResource> = {}): ToneResource => ({
  id: `local:${hash(bytes)}`, url: '', name: 'User name', description: 'Manual user description', kind: 'nam',
  role: 'amp_cab', aiEnabled: false, bindings: [{ target: 'valeton', slot: 8, confirmed: true }], metadata: { source: 'local-file', roleUserConfirmed: true },
  localFile: { sha256: hash(bytes), byteLength: bytes.byteLength, fileName: 'capture.nam', format: 'nam' },
  retrievedAt: '2026-10-27T00:00:00Z', revision: 7, ...patch,
});

test('scalar NAM calibration preserves zero, units and raw-byte provenance without exposing weights', () => {
  const bytes = nam({ input_level_dbu: 0, output_level_dbu: 18, loudness: -20, input_gain_db: -3, output_gain_db: 2.5 });
  const result = inspectNamCalibration(bytes);
  assert.equal(result.status, 'documented'); assert.equal(result.sha256, hash(bytes));
  assert.deepEqual(result.values, { inputLevelDbu: 0, outputLevelDbu: 18, loudnessDb: -20, inputGainDb: -3, outputGainDb: 2.5 });
  assert.equal(result.evidence.length, 5); assert.equal(result.evidence[0].path, '$.metadata.input_level_dbu');
  assert.equal(result.evidence[0].reference, `sha256:${hash(bytes)}`); assert.equal(result.evidence[0].unit, 'dBu'); assert.equal(result.evidence[2].unit, 'dB');
  assert.ok(result.evidence.every(item => item.scope === 'file' && item.source === 'nam-metadata'));
  assert.ok(!JSON.stringify(result).includes('private-model-weights')); assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(inspectNamCalibration(bytes), result);
});

test('missing and null levels remain unknown; numeric strings, nonfinite and excessive values require review', () => {
  for (const metadata of [{}, { input_level_dbu: null, loudness: null }]) {
    const result = inspectNamCalibration(nam(metadata)); assert.equal(result.status, 'unknown'); assert.deepEqual(result.values, {});
  }
  for (const metadata of [{ input_level_dbu: '18' }, { output_level_dbu: 999 }, { loudness: -500 }, { input_gain_db: true }]) {
    const result = inspectNamCalibration(nam(metadata)); assert.equal(result.status, 'incomplete'); assert.deepEqual(result.values, {}); assert.ok(result.warnings.length);
  }
  const nonfinite = inspectNamCalibration(Buffer.from('{"metadata":{"input_level_dbu":1e999}}'));
  assert.equal(nonfinite.status, 'incomplete'); assert.deepEqual(nonfinite.values, {});
});

test('A2 submodel declarations remain context and never supply missing root metadata', () => {
  const equal = inspectNamCalibration(container([model({ input_level_dbu: 18 }), model({ input_level_dbu: 18 })]));
  assert.equal(equal.status, 'incomplete'); assert.equal(equal.values.inputLevelDbu, undefined); assert.equal(equal.evidence.length, 2);
  assert.equal(equal.evidence[1].path, '$.config.submodels[1].model.metadata.input_level_dbu');
  const conflict = inspectNamCalibration(container([model({ input_level_dbu: 18 }), model({ input_level_dbu: 20 })]));
  assert.equal(conflict.status, 'incomplete'); assert.equal(conflict.values.inputLevelDbu, undefined); assert.equal(conflict.evidence.length, 2);
  const partial = inspectNamCalibration(container([model({ input_level_dbu: 18 }), model()]));
  assert.equal(partial.status, 'incomplete'); assert.equal(partial.values.inputLevelDbu, undefined);
});

test('effective root metadata remains authoritative when variant declarations differ or are invalid', () => {
  const global = inspectNamCalibration(container([model(), model()], { input_level_dbu: 18 }));
  assert.equal(global.status, 'documented'); assert.equal(global.values.inputLevelDbu, 18);
  const different = inspectNamCalibration(container([model({ input_level_dbu: 20 }), model()], { input_level_dbu: 18 }));
  assert.equal(different.status, 'documented'); assert.equal(different.values.inputLevelDbu, 18); assert.equal(different.evidence.length, 2);
  const invalid = inspectNamCalibration(container([model({ input_level_dbu: 'unusable' })], { input_level_dbu: 18 }));
  assert.equal(invalid.status, 'documented'); assert.equal(invalid.values.inputLevelDbu, 18);
});

test('A2 JTM45 and Neve root loudness stay documented despite normal Full and Lite variant differences', () => {
  const jtm = inspectNamCalibration(container([model({ loudness: -18.230968 }), model({ loudness: -17.879728 })],
    { input_level_dbu: 15, output_level_dbu: 14, loudness: -17.879728 }));
  assert.equal(jtm.status, 'documented'); assert.deepEqual(jtm.values, { inputLevelDbu: 15, outputLevelDbu: 14, loudnessDb: -17.879728 });
  assert.equal(jtm.evidence.filter(item => item.field === 'loudnessDb').length, 3);
  const neve = inspectNamCalibration(container([model({ loudness: -15.302807 }), model({ loudness: -14.887267 })], { loudness: -14.887267 }));
  assert.equal(neve.status, 'documented'); assert.deepEqual(neve.values, { loudnessDb: -14.887267 });
});

test('root descriptions and author declarations participate in conflicts while child descriptions remain context', () => {
  const root = inspectNamCalibration(container([model({ description: 'Input gain: -6 dB' })], { description: 'Input gain: -3 dB' }));
  assert.equal(root.status, 'documented'); assert.equal(root.values.inputGainDb, -3); assert.equal(root.evidence.length, 2);
  const childOnly = inspectNamCalibration(container([model({ description: 'Input gain: -6 dB' })]));
  assert.equal(childOnly.status, 'incomplete'); assert.equal(childOnly.values.inputGainDb, undefined);
  const author = inspectNamCalibration(container([model({ input_level_dbu: 20 })], { input_level_dbu: 18 }), { description: 'Input calibration: 19 dBu', url });
  assert.equal(author.status, 'conflict'); assert.equal(author.values.inputLevelDbu, undefined);
});

test('invalid files and bounded submodel traversal cannot produce automatic calibration', () => {
  for (const bytes of [Buffer.from('[]'), Buffer.from('null'), Buffer.from('{'), Buffer.from([0xff, 0xfe])]) assert.throws(() => inspectNamCalibration(bytes), /Calibration NAM/);
  assert.throws(() => inspectNamCalibration(Buffer.alloc(64 * 1024 * 1024 + 1)), /64 Mio/);
  const tooMany = inspectNamCalibration(container(Array.from({ length: 9 }, () => model({ input_level_dbu: 18 }))));
  assert.equal(tooMany.status, 'incomplete'); assert.deepEqual(tooMany.values, {});
  let nested: unknown = model({ input_level_dbu: 18 });
  for (let n = 0; n < 6; n++) nested = { architecture: 'SlimmableContainer', config: { submodels: [{ model: nested }] } };
  const deep = inspectNamCalibration(Buffer.from(JSON.stringify(nested))); assert.equal(deep.status, 'incomplete'); assert.deepEqual(deep.values, {});
});

test('raw NAM hash includes original encoding and weights even when scalar calibration is unchanged', () => {
  const first = nam({ input_level_dbu: 18 }), second = nam({ input_level_dbu: 18 }, { weights: [1, 2] });
  assert.deepEqual(inspectNamCalibration(first).values, inspectNamCalibration(second).values);
  assert.notEqual(inspectNamCalibration(first).fingerprint, inspectNamCalibration(second).fingerprint);
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), first]);
  assert.equal(inspectNamCalibration(bom).sha256, hash(bom)); assert.notEqual(inspectNamCalibration(bom).sha256, hash(first));
});

test('author trims require explicit input/output gain and dB, with bounded excerpts and canonical source', () => {
  const result = inspectToneCalibration('**Input gain:** -3 dB. Output gain: +2.5 dB.', url);
  assert.equal(result.status, 'documented'); assert.deepEqual(result.values, { inputGainDb: -3, outputGainDb: 2.5 }); assert.equal(result.sha256, undefined);
  assert.ok(result.evidence.every(item => item.source === 'tone3000-description' && item.scope === 'package' && item.reference === url && item.unit === 'dB' && item.excerpt));
  const french = inspectToneCalibration("Gain d'entrée : -3,5 dB. Gain de sortie : 0 dB.", url);
  assert.deepEqual(french.values, { inputGainDb: -3.5, outputGainDb: 0 });
});

test('explicit input/output dBu references and global 0 dBFS calibration never become trim gains', () => {
  for (const description of ['Input calibration: 18 dBu', 'All captures calibrated to 18 dBu', '0 dBFS = 18 dBu', 'Input calibration: 0 dBFS = 18 dBu']) {
    const result = inspectToneCalibration(description, url); assert.equal(result.status, 'documented', description);
    assert.equal(result.values.inputGainDb, undefined); assert.deepEqual(result.values, { inputLevelDbu: 18 });
  }
  assert.deepEqual(inspectToneCalibration('Output calibration: 12 dBu', url).values, { outputLevelDbu: 12 });
  const output = inspectToneCalibration('Output: 0 dBFS = 18 dBu', url);
  assert.equal(output.values.inputLevelDbu, undefined); assert.equal(output.status, 'incomplete');
});

test('gain knobs, master volume, unknown units and plain loudness never imply correction', () => {
  for (const description of ['Amp gain: 6. Master: 8.', 'The cabinet was loud at -6 dB.', 'Calibrated and sounds great.']) {
    const result = inspectToneCalibration(description, url); assert.deepEqual(result.values, {}); assert.equal(result.status, 'unknown');
  }
  for (const description of ['Input gain: 18 dBu', 'Input calibration: -3 dB', 'Input gain is at knob 3', 'Output gain: 999 dB']) {
    const result = inspectToneCalibration(description, url); assert.deepEqual(result.values, {}); assert.equal(result.status, 'incomplete', description);
  }
});

test('negation, range, conditional and model-specific author instructions remain manual review', () => {
  for (const description of ['Do not set input gain to -3 dB', 'Input gain: -3 dB to -6 dB', 'Input gain: -3 dB or -6 dB',
    'Model 1 input gain: -3 dB', 'Clean: input gain -3 dB', 'Input gain: -3 dB for Scarlett', 'If needed input gain: -3 dB',
    'No input calibration: 18 dBu', 'All captures calibrated to 18–20 dBu', 'Input gain: -3 dB, +6 dB',
    'Input gain: -3 dB. Applies to model 1.', 'Input gain: -3 dB. Do not apply this setting.']) {
    const result = inspectToneCalibration(description, url); assert.equal(result.status, 'incomplete', description); assert.deepEqual(result.values, {}, description); assert.ok(result.warnings.length);
  }
});

test('conflicting global author declarations and file-author disagreement are explicit conflicts', () => {
  const text = inspectToneCalibration('Input gain: -3 dB; Input gain: -6 dB', url);
  assert.equal(text.status, 'conflict'); assert.equal(text.values.inputGainDb, undefined); assert.equal(text.evidence.length, 2);
  const combined = inspectNamCalibration(nam({ input_level_dbu: 18 }), { description: 'Input calibration: 20 dBu', url });
  assert.equal(combined.status, 'conflict'); assert.equal(combined.values.inputLevelDbu, undefined);
  assert.deepEqual(new Set(combined.evidence.map(item => item.scope)), new Set(['file', 'package']));
});

test('NAM description evidence stays tied to its exact file and conflicting metadata is not preferred silently', () => {
  const bytes = nam({ description: 'Input gain: -2 dB. Output gain: 0 dB.' });
  const result = inspectNamCalibration(bytes); assert.deepEqual(result.values, { inputGainDb: -2, outputGainDb: 0 });
  assert.ok(result.evidence.every(item => item.source === 'nam-description' && item.reference === `sha256:${hash(bytes)}` && item.path === '$.metadata.description'));
  const conflict = inspectNamCalibration(nam({ input_gain_db: -3, description: 'Input gain: -2 dB' }));
  assert.equal(conflict.status, 'conflict'); assert.equal(conflict.values.inputGainDb, undefined);
});

test('invalid author source or excessive description supplies no inferred value', () => {
  for (const source of ['https://evil.test/tones/42', `${url}?token=secret`, 'file:///C:/private.nam']) {
    const result = inspectToneCalibration('Input gain: -3 dB', source); assert.equal(result.status, 'unknown'); assert.deepEqual(result.values, {}); assert.ok(!JSON.stringify(result).includes('secret'));
  }
  const result = inspectToneCalibration('Input gain: -3 dB' + 'x'.repeat(20000), url);
  assert.equal(result.status, 'incomplete'); assert.deepEqual(result.values, {});
});

test('resource enrichment keeps manual fields while preferring immutable author-description snapshot', () => {
  const bytes = nam({ input_level_dbu: 18 });
  const original = resource(bytes, { description: 'Input gain: 99 dB', metadata: { source: 'local-file', sourceToneUrl: url,
    descriptionUserConfirmed: true, tone3000Description: { description: 'Input gain: -3 dB', url }, calibrationUserChoice: 'keep' } });
  const before = structuredClone(original), result = calibrateNamResource(original, bytes);
  assert.deepEqual(original, before); assert.equal(result.description, original.description); assert.equal(result.role, original.role); assert.deepEqual(result.bindings, original.bindings);
  assert.equal(result.revision, 7); assert.equal(result.metadata.calibrationUserChoice, 'keep');
  const calibration = result.metadata.namCalibration as ReturnType<typeof inspectNamCalibration>;
  assert.equal(calibration.sha256, original.localFile!.sha256); assert.deepEqual(calibration.values, { inputLevelDbu: 18, inputGainDb: -3 });
  assert.deepEqual(calibrateNamResource(result, bytes), result);
});

test('legacy non-edited TONE3000 description is eligible, while edited or local descriptions are not', () => {
  const bytes = nam();
  for (const confirmed of [false, true]) {
    const value = resource(bytes, { url, description: 'Input gain: -3 dB', metadata: { source: 'tone3000-api-v1', descriptionUserConfirmed: confirmed } });
    const summary = calibrateNamResource(value, bytes).metadata.namCalibration as ReturnType<typeof inspectNamCalibration>;
    assert.equal(summary.values.inputGainDb, confirmed ? undefined : -3);
  }
  const local = resource(bytes, { description: 'Input gain: -3 dB' });
  assert.equal((calibrateNamResource(local, bytes).metadata.namCalibration as ReturnType<typeof inspectNamCalibration>).values.inputGainDb, undefined);
  assert.throws(() => calibrateNamResource({ ...local, localFile: { ...local.localFile!, sha256: '0'.repeat(64) } }, bytes), /empreinte/);
});

test('author text stays package scoped by default and explicit file scope remains tied to the exact NAM hash', () => {
  const bytes = nam(), author = { description: 'Input gain: -3 dB', url };
  const pack = inspectNamCalibration(bytes, author), single = inspectNamCalibration(bytes, { ...author, fileScoped: true });
  assert.equal(pack.evidence[0].scope, 'package'); assert.equal(single.evidence[0].scope, 'file'); assert.equal(single.sha256, hash(bytes));
  assert.notEqual(single.fingerprint, pack.fingerprint); assert.equal(single.evidence[0].reference, url);
  assert.equal(inspectToneCalibration(author.description, author.url).evidence[0].scope, 'package');
});

test('only a canonical single-model snapshot with selected model identity is promoted to file evidence', () => {
  const bytes = nam(), metadata = { source: 'local-file', sourceToneUrl: url, toneModelId: '123', publicFacts: { modelsCount: 1 },
    tone3000Description: { description: 'Input gain: -3 dB', url, modelId: '123', sha256: hash(bytes) } };
  const summary = (patch: Record<string, unknown>) => calibrateNamResource(resource(bytes, { metadata: { ...metadata, ...patch } }), bytes).metadata.namCalibration as ReturnType<typeof inspectNamCalibration>;
  assert.equal(summary({}).evidence[0].scope, 'file'); assert.equal(summary({ publicFacts: { modelsCount: '1' } }).evidence[0].scope, 'file');
  for (const patch of [{ publicFacts: { modelsCount: 2 } }, { publicFacts: {} }, { publicFacts: { modelsCount: true } },
    { toneModelId: undefined }, { toneModelId: 123 }, { toneModelId: '' }, { toneModelId: '../123' },
    { sourceToneUrl: 'https://www.tone3000.com/tones/other-99' },
    { tone3000Description: { ...metadata.tone3000Description, modelId: undefined } },
    { tone3000Description: { ...metadata.tone3000Description, modelId: '456' } },
    { tone3000Description: { ...metadata.tone3000Description, sha256: undefined } },
    { tone3000Description: { ...metadata.tone3000Description, sha256: 'f'.repeat(64) } },
    { tone3000Description: 'Input gain: -3 dB' }]) {
    assert.equal(summary(patch).evidence[0].scope, 'package');
  }
});

test('an existing rig accepts exact single-model author trim once while pack advice and manual edits stay unchanged', () => {
  const bytes = nam(), metadata = { source: 'local-file', sourceToneUrl: url, toneModelId: '123', publicFacts: { modelsCount: 1 },
    tone3000Description: { description: 'Input gain: -3 dB. Output gain: -2 dB.', url, modelId: '123', sha256: hash(bytes) } };
  const local = calibrateNamResource(resource(bytes, { metadata }), bytes);
  const equipment: Equipment[] = [{ id: 'nam-player', name: 'NAM', manufacturer: 'Test', category: 'amp', description: '', targets: [], parameters: [
    { key: 'inputGain', label: 'Input', min: -24, max: 24, step: 0.1, unit: 'dB', default: 0 },
    { key: 'outputGain', label: 'Output', min: -24, max: 24, step: 0.1, unit: 'dB', default: 0 },
    { key: 'normalize', label: 'Normalize', default: false },
  ] }];
  const rig: Rig = { id: 'existing', name: 'Saved rig', description: '', kind: 'sound', notes: '', tags: [], revision: 3,
    createdAt: '2026-10-27T00:00:00Z', updatedAt: '2026-10-27T00:00:00Z', blocks: [{ id: 'nam', equipmentId: 'nam-player', name: 'Capture', enabled: true,
      resourceId: local.id, settings: { inputGain: 0, outputGain: 0, normalize: false } }] };
  const first = applyNamRigCalibration(rig, [local], equipment); assert.equal(first.changed, true);
  assert.equal(first.rig.blocks[0].settings.inputGain, -3); assert.equal(first.rig.blocks[0].settings.outputGain, -2);
  assert.equal(applyNamRigCalibration(first.rig, [local], equipment).changed, false);
  first.rig.blocks[0].settings.inputGain = 4;
  const edited = applyNamRigCalibration(first.rig, [local], equipment); assert.equal(edited.changed, false); assert.equal(edited.rows[0].status, 'manual-preserved');
  const pack = calibrateNamResource(resource(bytes, { metadata: { ...metadata, publicFacts: { modelsCount: 2 } } }), bytes);
  assert.equal(applyNamRigCalibration(rig, [pack], equipment).changed, false);
  const refreshed = calibrateNamResource(resource(bytes, { metadata: { ...metadata,
    tone3000Description: { description: 'Input gain: -6 dB', url } } }), bytes);
  const page = refreshed.metadata.namCalibration as ReturnType<typeof inspectNamCalibration>;
  assert.equal(page.sha256, hash(bytes)); assert.equal(page.evidence[0].scope, 'package');
  assert.equal(applyNamRigCalibration(rig, [refreshed], equipment).changed, false);
});

test('resource-file import persists exact-file extraction and reimport preserves manual resource choices', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rigstudio-nam-calibration-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = nam({ input_level_dbu: 18, loudness: -20 }), path = join(directory, 'original.nam'); await writeFile(path, bytes);
  const vault = new ResourceFileVault(join(directory, 'vault')), imported = (await vault.importFiles([path], []))[0];
  const first = imported.metadata.namCalibration as ReturnType<typeof inspectNamCalibration>;
  assert.equal(first.sha256, imported.localFile!.sha256); assert.equal(first.values.inputLevelDbu, 18); assert.deepEqual(await readFile(path), bytes);
  const edited = { ...imported, name: 'My manual name', role: 'amp_cab' as const, metadata: { ...imported.metadata, roleUserConfirmed: true } };
  const repeated = (await vault.importFiles([path], [edited]))[0]; assert.equal(repeated.name, edited.name); assert.equal(repeated.role, 'amp_cab');
  assert.deepEqual(repeated.metadata.namCalibration, first); assert.deepEqual(await vault.read(repeated.localFile!), bytes);
});
