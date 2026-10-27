import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { inspectEmbeddedNamCalibration } from '../electron/tone-nam-calibration.js';
import { encodeTonePreset, setToneProperty, type ToneTree } from '../electron/tone-preset.js';

function tree(type: string, values: Record<string, string | number> = {}, children: ToneTree[] = []): ToneTree {
  const node: ToneTree = { type, properties: [], children };
  for (const [key, value] of Object.entries(values)) setToneProperty(node, key, value);
  return node;
}
function fixture(active: number, duplicate = false): { preset: Buffer; expected: Buffer } {
  const expected = Buffer.from(JSON.stringify({ metadata: { input_level_dbu: 18 }, weights: [0.5] }));
  const cached = (id: number, data: Buffer) => {
    const node = tree('CachedModel', { modelId: id }); node.properties.push({ name: 'data', value: { type: 'binary', data } }); return node;
  };
  const model = cached(123, expected);
  const block = tree('ChainBlock', { id: 'actual-block-id', type: 'nam', activeModelId: active,
    toneJson: JSON.stringify({ title: 'Amp', description: 'Gain knob 7.5', url: 'https://www.tone3000.com/tones/456' }) },
    [tree('ModelCache', {}, [cached(999, Buffer.from(JSON.stringify({ metadata: { input_level_dbu: -99 } }))), model, ...(duplicate ? [model] : [])])]);
  const root = tree('T3KPreset', { schemaVersion: 1, name: 'Preset', id: 'preset-id' }, [tree('ChainSnapshot', {}, [tree('ChainBlocks', {}, [block])])]);
  return { preset: encodeTonePreset({ format: 'T3KH', root, header: tree('T3KPresetHeader', { name: 'Preset', id: 'preset-id' }), trailing: Buffer.alloc(0) }), expected };
}

test('embedded facts use the selected model ID and exact binary, not another cached NAM', () => {
  const { preset, expected } = fixture(123), original = Buffer.from(preset);
  const result = inspectEmbeddedNamCalibration(preset);
  assert.equal(result.length, 1);
  assert.equal(result[0].resource.localFile!.sha256, createHash('sha256').update(expected).digest('hex'));
  assert.equal((result[0].resource.metadata.namCalibration as { values: { inputLevelDbu: number } }).values.inputLevelDbu, 18);
  assert.equal(JSON.stringify(result).includes('weights'), false);
  assert.deepEqual(preset, original);
});

test('absent or ambiguous active model never silently selects a cached alternative', () => {
  assert.deepEqual(inspectEmbeddedNamCalibration(fixture(321).preset), []);
  assert.deepEqual(inspectEmbeddedNamCalibration(fixture(123, true).preset), []);
});
