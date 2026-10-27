import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { ToneResource } from '../src/domain.js';
import { recoverToneAuditResource } from '../electron/resource-audit-tone.js';
import type { ToneAccessOptions, ToneAccessResult, ToneModelAccess } from '../electron/tone3000.js';

const URL = 'https://www.tone3000.com/tones/jcm800-87735';
const bytes = Buffer.from('{"architecture":"SlimmableContainer","weights":[0]}');
const digest = createHash('sha256').update(bytes).digest('hex');
function resource(overrides: Partial<ToneResource> = {}): ToneResource {
  return { id: 'headrush:observed', url: URL, name: 'User copy.nam', description: 'Existing resource',
    kind: 'nam', metadata: {}, retrievedAt: '2026-10-27T10:00:00Z',
    bindings: [{ target: 'headrush', fileName: 'Neural Amp Modeler/User/User copy.nam', confirmed: true }],
    ...overrides };
}
const model = (id = '741409', name = 'Jcm800', format: 'nam' | 'wav' = 'nam'): ToneModelAccess => ({ id, name, format });
function fixture(models = [model()], config: {
  fail?: 'inspect' | 'download'; fileName?: string; kind?: 'nam' | 'ir'; bytes?: Uint8Array;
} = {}) {
  const options: ToneAccessOptions = { accessToken: async () => 'private-fixture-token',
    refreshAccessToken: async () => 'private-renewed-token' };
  const calls: { action: string; url: string; modelId?: string }[] = [];
  const author = resource({ id: 'tone:87735', name: 'Author title', description: 'Author description',
    creator: 'author', license: 'T3K', image: 'https://api.tone3000.com/storage/v1/object/public/images/amp.jpg',
    kind: config.kind ?? 'nam', bindings: [], metadata: { gearType: 'amp-cab' } });
  return { calls, options, dependencies: {
    inspect: async (url: string, supplied?: ToneAccessOptions): Promise<ToneAccessResult> => {
      assert.equal(supplied, options); calls.push({ action: 'inspect', url });
      if (config.fail === 'inspect') throw new Error('private diagnostic token=credential');
      return { resource: author, models, mode: 'api', authenticated: true, download: 'authenticated-api' };
    },
    download: async (url: string, modelId: string, supplied?: ToneAccessOptions) => {
      assert.equal(supplied, options); calls.push({ action: 'download', url, modelId });
      if (config.fail === 'download') throw new Error('private diagnostic token=credential');
      return { bytes: config.bytes ?? bytes, fileName: config.fileName ?? 'Actual author file.nam', resource: author, modelId };
    },
  } };
}

test('explicit model ID downloads once and retains exact bytes and author provenance without device binding', async () => {
  const original = resource({ metadata: { sourceToneUrl: URL, toneModelId: '741409', retainedFact: true } });
  const before = JSON.stringify(original), mock = fixture();
  const result = await recoverToneAuditResource(original, mock.options, mock.dependencies);
  assert.equal(JSON.stringify(original), before);
  assert.deepEqual(mock.calls, [{ action: 'download', url: URL, modelId: '741409' }]);
  assert.equal(result.exactSelection, true); assert.equal(result.modelId, '741409');
  assert.equal(result.candidate?.bytes, bytes);
  assert.equal(result.candidate?.fileName, 'Actual author file.nam');
  assert.equal(result.candidate?.format, 'nam'); assert.equal(result.candidate?.target, 'disk');
  assert.equal(result.candidate?.location, `${URL}#model=741409`);
  assert.equal(result.candidate?.metadata?.auditRecoveredFor, original.id);
  assert.equal(result.candidate?.metadata?.auditExactSelection, true);
  assert.equal(result.candidate?.metadata?.retainedFact, true);
  assert.equal((result.candidate?.metadata?.tone3000AuthorSnapshot as { creator: string }).creator, 'author');
  assert.equal('bindings' in result.candidate!, false);
});

test('unique compatible model may recover from one existing enrichment source without filename matching', async () => {
  const mock = fixture();
  const result = await recoverToneAuditResource(resource({ url: '', name: 'Unrelated installed name.nam',
    metadata: { enrichment: { sourceLinks: [URL, URL.replace('www.', '')] } } }), mock.options, mock.dependencies);
  assert.equal(result.exactSelection, true);
  assert.deepEqual(mock.calls.map(call => call.action), ['inspect', 'download']);
});

test('multi-model tone requires exact documented file evidence; never choose by basename or package hint', async () => {
  const models = [model('1', 'Same name'), model('2', 'Another name')];
  for (const evidence of [[], [{ field: 'model', scope: 'package', confidence: 'documented', value: 'Same name' }],
    [{ field: 'model', scope: 'file', confidence: 'inferred', value: 'Same name' }],
    [{ field: 'model', scope: 'file', confidence: 'documented', value: 'Same name.nam' }]]) {
    const mock = fixture(models);
    const result = await recoverToneAuditResource(resource({ name: 'Same name.nam',
      localFile: { sha256: digest, byteLength: bytes.length, fileName: 'Same name.nam', format: 'nam' },
      metadata: { enrichment: { classification: { evidence } } } }), mock.options, mock.dependencies);
    assert.equal(result.candidate, undefined); assert.equal(result.exactSelection, false);
    assert.deepEqual(mock.calls.map(call => call.action), ['inspect']);
  }
  const mock = fixture(models);
  const result = await recoverToneAuditResource(resource({ metadata: { enrichment: { classification: { evidence: [
    { field: 'model', scope: 'file', confidence: 'documented', value: 'Another name' },
  ] } } } }), mock.options, mock.dependencies);
  assert.equal(result.modelId, '2'); assert.equal(result.exactSelection, true);
  assert.equal(mock.calls.filter(call => call.action === 'download').length, 1);
});

test('duplicate model names, conflicting exact evidence and wrong formats refuse recovery', async () => {
  for (const [models, evidence] of [
    [[model('1', 'Same'), model('2', 'Same')], [{ field: 'model', scope: 'file', confidence: 'documented', value: 'Same' }]],
    [[model('1', 'One'), model('2', 'Two')], ['One', 'Two'].map(value => ({ field: 'model', scope: 'file', confidence: 'documented', value }))],
    [[model('1', 'Only', 'wav')], []],
  ] as const) {
    const mock = fixture([...models]);
    const result = await recoverToneAuditResource(resource({ metadata: { enrichment: { classification: { evidence } } } }),
      mock.options, mock.dependencies);
    assert.equal(result.candidate, undefined);
    assert.ok(mock.calls.every(call => call.action === 'inspect'));
  }
});

test('changed expected hash retains a separate variant and preserves original identity and metadata', async () => {
  const previousHash = 'a'.repeat(64), original = resource({ id: `local:${previousHash}`,
    localFile: { sha256: previousHash, byteLength: 99, fileName: 'old.nam', format: 'nam' },
    metadata: { toneModelId: '741409' } });
  const before = JSON.stringify(original), mock = fixture();
  const result = await recoverToneAuditResource(original, mock.options, mock.dependencies);
  assert.ok(result.candidate); assert.equal(result.exactSelection, false);
  assert.match(result.message, /nouvelle variante/);
  assert.equal(result.candidate.metadata?.auditExactSelection, false);
  assert.deepEqual(result.candidate.metadata?.auditExpectedSha256, [previousHash]);
  assert.equal(JSON.stringify(original), before); assert.equal(result.candidate.bytes, bytes);
});

test('matching SHA retains exact selection without replacing the old local file record', async () => {
  const mock = fixture(), original = resource({ id: `local:${digest}`, metadata: { toneModelId: 741409 },
    localFile: { sha256: digest, byteLength: bytes.length, fileName: 'old.nam', format: 'nam' } });
  const result = await recoverToneAuditResource(original, mock.options, mock.dependencies);
  assert.equal(result.exactSelection, true); assert.equal(original.localFile?.fileName, 'old.nam');
});

test('IR recovery preserves original WAV bytes and actual format', async () => {
  const wav = Buffer.alloc(46);
  wav.write('RIFF'); wav.writeUInt32LE(38, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2, 40);
  const mock = fixture([model('1', 'V30', 'wav')], { fileName: 'V30.wav', kind: 'ir', bytes: wav });
  const result = await recoverToneAuditResource(resource({ kind: 'ir' }), mock.options, mock.dependencies);
  assert.equal(result.candidate?.format, 'wav'); assert.equal(result.candidate?.bytes, wav);
  assert.equal(result.exactSelection, true);
});

test('invalid or conflicting source URLs and explicit invalid IDs never perform a network request', async () => {
  for (const original of [resource({ url: 'https://evil.test/tones/fake-87735' }),
    resource({ url: `${URL}?token=secret` }),
    resource({ metadata: { sourceToneUrl: 'https://www.tone3000.com/tones/other-9' } }),
    resource({ url: '', metadata: { enrichment: { sourceLinks: [URL, 'https://www.tone3000.com/tones/other-9'] } } }),
    resource({ metadata: { toneModelId: '0' } }), resource({ metadata: { toneModelId: '2 OR 1' } }),
    resource({ kind: 'unknown' })]) {
    const mock = fixture(), result = await recoverToneAuditResource(original, mock.options, mock.dependencies);
    assert.equal(result.candidate, undefined); assert.equal(mock.calls.length, 0);
    assert.ok(!result.message.includes('secret'));
  }
});

test('network failures return fixed diagnostics and never fall back to another model', async () => {
  for (const fail of ['inspect', 'download'] as const) {
    const mock = fixture([model()], { fail });
    const result = await recoverToneAuditResource(resource(), mock.options, mock.dependencies);
    assert.equal(result.candidate, undefined); assert.equal(result.exactSelection, false);
    assert.ok(!JSON.stringify(result).includes('private'));
    assert.ok(mock.calls.filter(call => call.action === 'download').length <= 1);
  }
});

test('downloaded format or kind drift refuses association after one selected download', async () => {
  for (const config of [{ fileName: 'wrong.wav' }, { kind: 'ir' as const }]) {
    const mock = fixture([model()], config);
    const result = await recoverToneAuditResource(resource({ metadata: { toneModelId: '741409' } }), mock.options, mock.dependencies);
    assert.equal(result.candidate, undefined); assert.equal(result.exactSelection, false);
    assert.equal(mock.calls.length, 1);
  }
});
