import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  parseTonePreset, encodeTonePreset, cloneTonePreset, createTonePresetCandidate,
  getToneProperty, setToneProperty, toneEmbeddedDigests, TonePresetError,
  type TonePresetDocument, type ToneValue,
} from '../electron/tone-preset.js';

const ID = '0123456789abcdef0123456789abcdef';
function fixture(): TonePresetDocument {
  const identity = () => [{ name: 'id', value: { type: 'string', value: ID } as ToneValue },
    { name: 'name', value: { type: 'string', value: 'Source' } as ToneValue }];
  return { format: 'T3KH', header: { type: 'T3KPresetHeader', properties: identity(), children: [] },
    root: { type: 'T3KPreset', properties: [...identity(), { name: 'schemaVersion', value: { type: 'int32', value: 1 } }], children: [] },
    trailing: Buffer.alloc(0) };
}
// Independent small wire vectors, following JUCE's documented positive compressed int.
const cstring = (s: string) => Buffer.concat([Buffer.from(s), Buffer.from([0])]);
const legacyRaw = (body: Buffer) => Buffer.concat([Buffer.from('T3KB'), body]);
const minimalRoot = (properties = Buffer.from([0]), children = Buffer.from([0])) =>
  Buffer.concat([cstring('T3KPreset'), properties, children]);

test('reads independent JUCE v1 vector with int32 and string properties', () => {
  const raw = legacyRaw(minimalRoot(Buffer.concat([Buffer.from([1, 2]),
    cstring('schemaVersion'), Buffer.from([1, 5, 1, 1, 0, 0, 0]),
    cstring('name'), Buffer.from([1, 4, 5, 65, 66, 0])])));
  const parsed = parseTonePreset(raw);
  assert.equal(parsed.format, 'T3KB'); assert.equal(getToneProperty(parsed.root, 'schemaVersion'), 1);
  assert.equal(getToneProperty(parsed.root, 'name'), 'AB'); assert.deepEqual(encodeTonePreset(parsed), raw);
});

test('all JUCE primitive and recursive value types preserve bytes, signed numbers and UTF8', () => {
  const doc = fixture();
  const values: ToneValue[] = [
    { type: 'int32', value: -2147483648 }, { type: 'int32', value: 2147483647 },
    { type: 'int64', value: -(1n << 63n) }, { type: 'int64', value: (1n << 63n) - 1n },
    { type: 'double', value: -0 }, { type: 'double', value: 0.01 },
    { type: 'string', value: '\uFEFFClarté 🎸 東京' }, { type: 'boolean', value: true },
    { type: 'boolean', value: false }, { type: 'void' }, { type: 'undefined' },
    { type: 'binary', data: Buffer.from([0, 255, 8, 0, 9]) },
    { type: 'array', values: [{ type: 'array', values: [] }, { type: 'string', value: '' }] },
  ];
  doc.root.properties.push(...values.map((value, i) => ({ name: `value${i}`, value })));
  const bytes = encodeTonePreset(doc), parsed = parseTonePreset(bytes);
  assert.deepEqual(parsed, doc); assert.deepEqual(encodeTonePreset(parsed), bytes);
});

test('unknown variants and nonfinite double bits preserved, never reinterpreted', () => {
  const doc = fixture();
  doc.root.properties.push({ name: 'future', value: { type: 'opaque', marker: 211, data: Buffer.from('custom opaque extension') } },
    { name: 'nanPayload', value: { type: 'opaque', marker: 4, data: Buffer.from('0123456789abf87f', 'hex') } });
  doc.trailing = Buffer.from('opaque trailer');
  const raw = encodeTonePreset(doc), parsed = parseTonePreset(raw);
  assert.deepEqual(encodeTonePreset(parsed), raw); assert.equal(getToneProperty(parsed.root, 'future'), undefined);
  assert.throws(() => setToneProperty(parsed.root, 'future', 3), TonePresetError);
  const digests = toneEmbeddedDigests(parsed);
  assert.equal(digests.length, 2); assert.equal(digests[1].byteLength, 8);
});

test('candidate changes identity and name coherently and preserves all embedded/trailing bytes', () => {
  const doc = fixture();
  doc.root.children.push({ type: 'EmbeddedModels', properties: [
    { name: 'namData', value: { type: 'binary', data: gzipSync(Buffer.alloc(4 * 1024 * 1024, 65)) } },
    { name: 'sourceModelPath', value: { type: 'string', value: 'C:\\Private\\source.nam' } },
  ], children: [] });
  doc.trailing = Buffer.from([99, 0, 7]);
  const source = encodeTonePreset(doc), saved = Buffer.from(source), candidate = createTonePresetCandidate(source, { name: 'Nouveau son 🎸' });
  const parsed = parseTonePreset(candidate);
  assert.deepEqual(source, saved); assert.notEqual(getToneProperty(parsed.root, 'id'), ID);
  assert.equal(getToneProperty(parsed.root, 'id'), getToneProperty(parsed.header!, 'id'));
  assert.equal(getToneProperty(parsed.root, 'name'), 'Nouveau son 🎸');
  assert.equal(getToneProperty(parsed.header!, 'name'), 'Nouveau son 🎸');
  assert.deepEqual(toneEmbeddedDigests(parsed), toneEmbeddedDigests(doc));
  assert.deepEqual(parsed.root.children, doc.root.children); assert.deepEqual(parsed.trailing, doc.trailing);
});

test('v1 source remains v1, missing legacy id gains unique identity', () => {
  const raw = legacyRaw(minimalRoot());
  const parsed = parseTonePreset(createTonePresetCandidate(raw, { name: 'Legacy copy' }));
  assert.equal(parsed.format, 'T3KB'); assert.equal(parsed.header, undefined);
  assert.match(getToneProperty(parsed.root, 'id') as string, /^[a-f\d]{32}$/);
});

test('type-aware edits preserve numeric wire format and cannot overwrite embedded bytes', () => {
  const doc = fixture();
  doc.root.properties.push({ name: 'mix', value: { type: 'double', value: 0.3 } },
    { name: 'data', value: { type: 'binary', data: Buffer.from([1]) } });
  setToneProperty(doc.root, 'mix', 1);
  assert.equal(doc.root.properties.find(p => p.name === 'mix')!.value.type, 'double');
  assert.throws(() => setToneProperty(doc.root, 'schemaVersion', 1.5), TonePresetError);
  assert.throws(() => setToneProperty(doc.root, 'mix', '1'), TonePresetError);
  assert.throws(() => setToneProperty(doc.root, 'data', 1), TonePresetError);
  assert.throws(() => setToneProperty(doc.root, 'mix', Infinity), TonePresetError);
  const copy = cloneTonePreset(doc); setToneProperty(copy.root, 'mix', 0.5);
  assert.equal(getToneProperty(doc.root, 'mix'), 1);
});

test('malformed magic/header sizes/header-body mismatch/truncation rejected', () => {
  const valid = encodeTonePreset(fixture());
  for (const size of [-1, 0, 65537, 0x7fffffff]) {
    const bad = Buffer.from(valid); bad.writeInt32LE(size, 4);
    assert.throws(() => parseTonePreset(bad), TonePresetError);
  }
  for (const length of [0, 3, 7, 15, valid.length - 1]) assert.throws(() => parseTonePreset(valid.subarray(0, length)), TonePresetError);
  const magic = Buffer.from(valid); magic.write('T3KX'); assert.throws(() => parseTonePreset(magic), TonePresetError);
  const mismatch = fixture(); setToneProperty(mismatch.header!, 'name', 'Wrong');
  assert.throws(() => encodeTonePreset(mismatch), TonePresetError);
  const mismatchWire = Buffer.from(valid); mismatchWire[mismatchWire.indexOf(Buffer.from('Source'))] = 88;
  assert.throws(() => parseTonePreset(mismatchWire), TonePresetError);
});

test('invalid, oversized and noncanonical compressed counts rejected before allocation', () => {
  for (const raw of [[0x81, 1], [5, 1, 2, 3, 4, 5], [2, 1, 0], [4, 255, 255, 255, 127], [3, 161, 134, 1]]) {
    assert.throws(() => parseTonePreset(legacyRaw(minimalRoot(Buffer.from(raw)))), TonePresetError);
  }
  // Declared >128MiB embedded binary payload and tiny underlying file.
  const huge = legacyRaw(minimalRoot(Buffer.concat([Buffer.from([1, 1]), cstring('data'), Buffer.from([4, 1, 0, 0, 8, 8])])));
  assert.throws(() => parseTonePreset(huge), TonePresetError);
});

test('known variant length mismatch and invalid UTF8 rejected', () => {
  for (const value of [[1, 2, 2, 99], [1, 2, 1, 0], [1, 3, 5, 255, 0], [1, 3, 7, 1, 2]]) {
    const raw = legacyRaw(minimalRoot(Buffer.concat([Buffer.from([1, 1]), cstring('x'), Buffer.from(value)])));
    assert.throws(() => parseTonePreset(raw), TonePresetError);
  }
  const opaque = fixture(); opaque.root.properties.push({ name: 'x', value: { type: 'opaque', marker: 1, data: Buffer.alloc(1) } });
  assert.throws(() => encodeTonePreset(opaque), TonePresetError);
});

test('duplicate properties, excessive tree depth and cycles rejected', () => {
  const duplicate = fixture(); duplicate.root.properties.push(duplicate.root.properties[0]);
  assert.throws(() => encodeTonePreset(duplicate), TonePresetError);
  const duplicateRaw = legacyRaw(minimalRoot(Buffer.concat([Buffer.from([1, 2]), cstring('x'), Buffer.from([0]), cstring('x'), Buffer.from([0])])));
  assert.throws(() => parseTonePreset(duplicateRaw), TonePresetError);
  let nested = Buffer.from([88, 0, 0, 0]);
  for (let i = 0; i < 66; i++) nested = Buffer.concat([Buffer.from([88, 0, 0, 1, 1]), nested]);
  assert.throws(() => parseTonePreset(legacyRaw(minimalRoot(Buffer.from([0]), Buffer.concat([Buffer.from([1, 1]), nested])))), TonePresetError);
  const cycle = fixture(); cycle.root.children.push(cycle.root);
  assert.throws(() => encodeTonePreset(cycle), TonePresetError);
  assert.throws(() => toneEmbeddedDigests(cycle), TonePresetError);
  const array: ToneValue = { type: 'array', values: [] }; array.values.push(array);
  const arrayDoc = fixture(); arrayDoc.root.properties.push({ name: 'cycle', value: array });
  assert.throws(() => encodeTonePreset(arrayDoc), TonePresetError);
});

test('candidate rejects unchanged ID and unsafe or invalid names', () => {
  const source = encodeTonePreset(fixture());
  assert.throws(() => createTonePresetCandidate(source, { name: 'Copy', id: ID }), TonePresetError);
  for (const name of ['', ' leading', 'trailing ', 'bad\0name', 'bad\nname', '🎸'.repeat(65)]) {
    assert.throws(() => createTonePresetCandidate(source, { name }), TonePresetError);
  }
});

const factory = process.env.TONE3000_FACTORY_DIR ?? 'C:/ProgramData/TONE3000/Presets/Factory';
test('installed factory corpus byte-exact roundtrip and candidates preserve embedded NAM/IR', { skip: !existsSync(factory) }, () => {
  const files = readdirSync(factory).filter(name => name.endsWith('.t3kpreset'));
  assert.ok(files.length);
  for (const file of files) {
    const bytes = readFileSync(join(factory, file)), parsed = parseTonePreset(bytes);
    assert.deepEqual(encodeTonePreset(parsed), bytes, `${file}: unchanged roundtrip`);
    const candidate = parseTonePreset(createTonePresetCandidate(bytes, { name: `RigStudio QA ${getToneProperty(parsed.root, 'name')}` }));
    assert.deepEqual(toneEmbeddedDigests(candidate), toneEmbeddedDigests(parsed), `${file}: embedded hashes`);
    assert.deepEqual(candidate.root.children, parsed.root.children, `${file}: all chain/model data unchanged`);
    assert.notEqual(getToneProperty(candidate.root, 'id'), getToneProperty(parsed.root, 'id'));
  }
});
