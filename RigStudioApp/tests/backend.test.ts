import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Equipment, Rig, ToneResource } from '../src/domain.js';
import { Store, validateResource, validateRig } from '../electron/store.js';
import { aiStatus, generateRig, parseProviderResponse, readBoundedResponse } from '../electron/ai.js';
import { canonicalToneUrl, importTone, parseToneHtml } from '../electron/tone3000.js';
import { importLegacyResources } from '../electron/legacy-resources.js';

const gear: Equipment[] = [
  { id: 'amp', name: 'Reference amp', manufacturer: 'Reference', category: 'Amplificateur', description: '', targets: [], parameters: [{ key: 'gain', label: 'Gain', default: 5, min: 0, max: 10 }] },
  { id: 'ir', name: 'IR', manufacturer: 'Reference', category: 'IR', description: '', targets: [], parameters: [{ key: 'level', label: 'Niveau', default: 0, min: -24, max: 12 }] },
];
const now = '2026-10-23T10:00:00.000Z';
const resource = (): ToneResource => ({ id: 'tone3000:90311', url: 'https://www.tone3000.com/tones/soldano-slo100-90311', name: 'Soldano Slo100', kind: 'nam', description: '', retrievedAt: now, metadata: {}, bindings: [] });
const rig = (): Rig => ({ id: 'rig-1', name: 'Lead', description: 'Warm lead', kind: 'sound', tags: ['lead'], notes: '', createdAt: now, updatedAt: now, revision: 0, blocks: [{ id: 'block-1', name: 'Amp', equipmentId: 'amp', enabled: true, settings: { gain: 6 } }] });

test('SQLite survives reopen, rejects stale updates and preserves independent documents', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-db-'));
  const path = join(directory, 'library.sqlite');
  const store = new Store(path, gear);
  let reopened: Store | undefined;
  try {
    await store.initialize();
    const tone = store.saveResource(resource());
    assert.equal(tone.revision, 1);
    const item = rig();
    item.blocks[0].resourceId = tone.id;
    const saved = store.saveRig(item);
    assert.equal(saved.revision, 1);
    assert.throws(() => store.saveRig(item), /modifié/);
    assert.throws(() => store.saveResource(resource()), /modifiée/);
    assert.throws(() => store.saveResource({ ...tone, kind: 'ir' }), /incompatible/);
    assert.throws(() => store.saveRig({ ...saved, blocks: [{ ...saved.blocks[0], settings: { gain: 99 } }] }), /hors limites/);
    store.close();
    assert.equal(readFileSync(path).subarray(0, 15).toString(), 'SQLite format 3');
    reopened = new Store(path, gear);
    await reopened.initialize();
    assert.deepEqual(reopened.listRigs(), [saved]);
    assert.deepEqual(reopened.listResources(), [tone]);
    const edited = reopened.saveRig({ ...saved, name: 'New lead' });
    assert.equal(edited.revision, 2);
    reopened.deleteRig(edited.id);
    assert.equal(reopened.listRigs().length, 0);
    assert.equal(reopened.listResources().length, 1);
  } finally { store.close(); reopened?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Failed snapshot publication leaves current memory and disk library intact', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-db-'));
  const path = join(directory, 'library.sqlite');
  const store = new Store(path, gear);
  try {
    await store.initialize();
    const saved = store.saveRig(rig());
    // Point the private publication target at a directory to provoke a real OS error.
    const blocked = join(directory, 'blocked');
    mkdirSync(blocked);
    (store as unknown as { path: string }).path = blocked;
    assert.throws(() => store.saveRig({ ...saved, name: 'Unpublished' }));
    assert.deepEqual(store.listRigs(), [saved]);
    assert.ok(readFileSync(path).byteLength > 0);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Inventory batch fails atomically on one stale revision', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-batch-'));
  const store = new Store(join(directory, 'library.sqlite'), gear);
  try {
    await store.initialize();
    const first = store.saveResource(resource());
    const second = { ...resource(), id: 'tone3000:90312', url: 'https://www.tone3000.com/tones/other-90312', name: 'Second' };
    assert.throws(() => store.saveResources([second, resource()]), /modifiée/);
    assert.deepEqual(store.listResources(), [first]);
    const saved = store.saveResources([second, first]);
    assert.deepEqual(saved.map(item => item.revision), [1, 2]);
    assert.equal(store.listResources().length, 2);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Validation rejects missing resources, invented controls, wrong types and invalid slot semantics', () => {
  assert.throws(() => validateRig({ ...rig(), blocks: [{ ...rig().blocks[0], resourceId: 'tone3000:1' }] }, gear, []), /absente/);
  assert.throws(() => validateRig({ ...rig(), blocks: [{ ...rig().blocks[0], settings: { secret: 3 } }] }, gear, []), /inconnu/);
  assert.throws(() => validateRig({ ...rig(), blocks: [{ ...rig().blocks[0], settings: { gain: '5' } }] }, gear, []), /Type/);
  assert.throws(() => validateResource({ ...resource(), bindings: [{ target: 'valeton', slot: 0, confirmed: true }] }), /1 et 20/);
  assert.throws(() => validateResource({ ...resource(), bindings: [{ target: 'headrush', confirmed: true }] }), /Renseigner/);
  assert.throws(() => validateResource({ ...resource(), bindings: [{ target: 'headrush', fileName: '../escape.nam', confirmed: true }] }), /Chemin/);
  for (const fileName of ['/absolute.nam', 'C:/absolute.nam', 'Neural Amp Modeler\\User\\amp.nam', 'a//b.nam', './a.nam']) assert.throws(() => validateResource({ ...resource(), bindings: [{ target: 'headrush', fileName, confirmed: true }] }), /Chemin/);
  const headrushPath = 'Neural Amp Modeler/User/Soldano.nam';
  assert.equal(validateResource({ ...resource(), bindings: [{ target: 'headrush', fileName: headrushPath, confirmed: true }] }).bindings[0].fileName, headrushPath);
  assert.throws(() => validateResource({ ...resource(), id: 'tone3000:1' }), /incohérente/);
  const valid = validateResource({ ...resource(), bindings: [{ target: 'valeton', slot: 20, confirmed: true }] });
  assert.equal(valid.bindings[0].slot, 20);
});

test('Legacy import preserves slots/paths and revisions without inventing Tone URLs or installation proof', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-legacy-'));
  const path = join(directory, 'resources.json');
  try {
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, device: 'gp150', revision: 1, updatedAt: now, entries: [{ kind: 'nam', slot: 8, name: 'FenderTwin', role: 'amp', status: 'observed', observedAt: now, provenance: 'Valeton Suite' }] }));
    const first = await importLegacyResources(path, []);
    assert.equal(first.length, 1);
    assert.equal(first[0].url, '');
    assert.equal(first[0].bindings[0].slot, 8);
    assert.equal(first[0].bindings[0].confirmed, false);
    assert.equal(first[0].metadata.gearType, 'amp');
    const edited = { ...first[0], revision: 5, bindings: [{ ...first[0].bindings[0], confirmed: true }, { target: 'tone3000' as const, fileName: 'local.nam', confirmed: true }] };
    const second = await importLegacyResources(path, [edited]);
    assert.equal(second[0].revision, 5);
    assert.equal(second[0].bindings.find(binding => binding.target === 'valeton')?.confirmed, false);
    assert.equal(second[0].bindings.find(binding => binding.target === 'tone3000')?.confirmed, true);
    assert.equal(second[0].id, first[0].id);
    writeFileSync(path, JSON.stringify({ schemaVersion: 'headrush.file-inventory.v1', capturedAt: now, entries: [{ kind: 'file', rootId: 'nam_user', path: 'Neural Amp Modeler/User/Soldano.nam', name: 'Soldano.nam' }, { kind: 'directory', path: 'Impulse Responses', name: 'Impulse Responses' }] }));
    const headrush = await importLegacyResources(path, []);
    assert.equal(headrush.length, 1);
    assert.equal(headrush[0].kind, 'nam');
    assert.equal(headrush[0].bindings[0].fileName, 'Neural Amp Modeler/User/Soldano.nam');
    writeFileSync(path, JSON.stringify({ OPENAI_API_KEY: 'synthetic-irrelevant-test', entries: [] }));
    await assert.rejects(importLegacyResources(path, []), /Choisir un registre/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Native opaque template survives validation and refuses alteration without matching hash', () => {
  const bytes = Buffer.alloc(1128, 32);
  const native = { target: 'valeton' as const, profile: 'gp150_native_1128_capture_01' as const, dataBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), slot: 199 };
  assert.deepEqual(validateRig({ ...rig(), native }, gear, []).native, native);
  assert.throws(() => validateRig({ ...rig(), native: { ...native, sha256: '0'.repeat(64) } }, gear, []), /PRST invalide/);
  assert.throws(() => validateRig({ ...rig(), native: { ...native, slot: 200 } }, gear, []), /PRST invalide/);
  const nativeGear = { ...gear[0], id: 'valeton:3:268435456', category: 'GP-150 N->S' };
  const nativeRig = { ...rig(), blocks: [{ ...rig().blocks[0], equipmentId: nativeGear.id, resourceId: resource().id }] };
  assert.equal(validateRig(nativeRig, [nativeGear], [resource()]).blocks[0].resourceId, resource().id);
  const headrushGear = { ...gear[0], id: 'headrush:Neural Amp Modeler', category: 'HeadRush' };
  assert.equal(validateRig({ ...nativeRig, blocks: [{ ...nativeRig.blocks[0], equipmentId: headrushGear.id }] }, [headrushGear], [resource()]).blocks[0].equipmentId, headrushGear.id);
  for (const model of [nativeGear, headrushGear]) {
    const sparse = validateRig({ ...rig(), blocks: [{ ...rig().blocks[0], equipmentId: model.id, settings: {} }] }, [model], []);
    assert.deepEqual(sparse.blocks[0].settings, {}, 'Missing native controls stay opaque');
  }
  assert.deepEqual(validateRig({ ...rig(), blocks: [{ ...rig().blocks[0], settings: {} }] }, gear, []).blocks[0].settings, { gain: 5 });
});

test('Only canonical TONE3000 single-tone URLs accepted before network access', () => {
  assert.deepEqual(canonicalToneUrl('https://tone3000.com/tones/soldano-slo100-90311/'), { url: resource().url, id: '90311' });
  for (const value of ['http://www.tone3000.com/tones/foo-1', 'https://tone3000.com.evil.test/tones/foo-1', 'https://user@tone3000.com/tones/foo-1', 'https://tone3000.com/tones/foo-1?url=http://localhost', 'https://tone3000.com:8443/tones/foo-1', 'https://tone3000.com/tones/%2e%2e/api', 'https://tone3000.com/tones/foo', 'https://127.0.0.1/tones/foo-1']) assert.throws(() => canonicalToneUrl(value));
});

const html = `<meta property="og:title" content="Soldano Slo100 NAM Profiles by @mskneon"><meta property="og:url" content="${resource().url}"><meta property="og:image" content="https://api.tone3000.com/storage/example.jpg"><meta property="og:description" content="Warm &amp; rich"><script type="application/ld+json">{"@type":"Product","name":"Soldano Slo100","url":"${resource().url}","manufacturer":{"name":"mskneon"}}</script><script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[{"name":"NAM"},{"name":"Amp + Cab"}]}</script><p>License: T3K</p>`;

test('Page parser records exact identity, amp/cab nature and creator without claiming installation', () => {
  const result = parseToneHtml(html, resource().url);
  assert.equal(result.name, 'Soldano Slo100');
  assert.equal(result.creator, 'mskneon');
  assert.equal(result.kind, 'nam');
  assert.equal(result.metadata.gearType, 'amp_cab');
  assert.equal(result.metadata.installationVerified, false);
  assert.equal(result.license, 'T3K');
  assert.equal(result.description, 'Warm & rich');
  assert.deepEqual(result.bindings, []);
  assert.throws(() => parseToneHtml(html, 'https://www.tone3000.com/tones/other-42'), /correspond/);
});

test('Provider parsers refuse incomplete output, missing research and preserve real citations', () => {
  const envelope = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"name":"A"}' }] }] };
  assert.throws(() => parseProviderResponse('openai', { ...envelope, status: 'incomplete' }, false), /incomplète/);
  assert.throws(() => parseProviderResponse('openai', envelope, true), /effectué/);
  assert.equal(parseProviderResponse('openai', envelope, false).text, '{"name":"A"}');
  const researched = { status: 'completed', output: [{ type: 'web_search_call', status: 'completed', action: { sources: [{ url: 'https://example.com/source' }, { url: 'javascript:evil' }] } }, ...envelope.output] };
  assert.deepEqual(parseProviderResponse('openai', researched, true).sources, ['https://example.com/source']);
  assert.throws(() => parseProviderResponse('anthropic', { stop_reason: 'max_tokens', content: [] }, false), /incomplète/);
});

test('Streaming response is bounded even without Content-Length', async () => {
  await assert.rejects(readBoundedResponse(new Response('12345'), 4), /volumineuse/);
});

test('AI mock call reuses selected key privately, validates full rig and never leaks provider errors', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-ai-'));
  const original = { config: process.env.FRETWISE_CONFIG_DIR, secrets: process.env.FRETWISE_RIG_AI_SECRETS_FILE, key: process.env.OPENAI_API_KEY, fetch: globalThis.fetch };
  const key = 'synthetic-test-key-not-real-123';
  try {
    process.env.FRETWISE_CONFIG_DIR = directory;
    process.env.FRETWISE_RIG_AI_SECRETS_FILE = join(directory, 'secret.json');
    delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory, 'rig-ai.json'), JSON.stringify({ mode: 'openai', openai_model: 'fixture-model', web_search: false }));
    writeFileSync(join(directory, 'secret.json'), JSON.stringify({ OPENAI_API_KEY: key }));
    assert.equal(aiStatus().configured, true);
    assert.ok(!JSON.stringify(aiStatus()).includes(key));
    let calls = 0;
    globalThis.fetch = (async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(options?.redirect, 'error');
      assert.equal(new Headers(options?.headers).get('authorization'), `Bearer ${key}`);
      const request = JSON.parse(String(options?.body));
      assert.ok(!request.input[0].content.includes(key));
      assert.ok(request.input[0].content.includes('Reference amp'));
      assert.ok(!request.input[0].content.includes('Native fixture hidden'));
      assert.equal(JSON.parse(request.input[0].content).resources[0].gearType, 'amp_cab');
      assert.ok(!request.input[0].content.includes('unnecessary-provenance-hash'));
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(rig()) }] }] }));
    }) as typeof fetch;
    const generated = await generateRig({ description: 'Warm lead', kind: 'sound' }, [{ ...resource(), metadata: { gearType: 'amp_cab', sourceHash: 'unnecessary-provenance-hash' } }], [...gear, { ...gear[0], id: 'native-only', name: 'Native fixture hidden', targets: ['valeton'] }]);
    assert.equal(generated.blocks[0].settings.gain, 6);
    assert.equal(generated.revision, 0);
    assert.equal(calls, 1);
    const headrushGear = { ...gear[0], id: 'headrush:Native Amp', targets: ['headrush'] };
    const headrushRig = { ...rig(), blocks: [{ ...rig().blocks[0], equipmentId: headrushGear.id }] };
    globalThis.fetch = (async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      const prompt = JSON.parse(request.input[0].content);
      assert.deepEqual(prompt.equipment.map((model: Equipment) => model.id), [headrushGear.id]);
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(headrushRig) }] }] }));
    }) as typeof fetch;
    const edited = await generateRig({ description: 'More gain', kind: 'sound', rig: headrushRig }, [], [...gear, headrushGear]);
    assert.equal(edited.blocks[0].equipmentId, headrushGear.id);
    const nativeCreated = await generateRig({ description: 'HeadRush clean', kind: 'sound', target: 'headrush' }, [], [...gear, headrushGear]);
    assert.equal(nativeCreated.blocks[0].equipmentId, headrushGear.id);
    await assert.rejects(generateRig({ description: 'Valeton clean', kind: 'sound', target: 'valeton' }, [], gear), /Importer un preset/);
    const valetonGear = { ...gear[0], id: 'valeton:5:1', targets: ['valeton'], parameters: [...gear[0].parameters, { key: 'time', label: 'Synced Time', default: 500, min: 1, max: 1000 }] };
    const bytes = Buffer.alloc(1128, 32);
    const native = { target: 'valeton' as const, profile: 'gp150_native_1128_capture_01' as const, dataBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), slot: 19 };
    const valetonRig = { ...rig(), name: 'CLEAN', native, blocks: [{ ...rig().blocks[0], equipmentId: valetonGear.id }] };
    let nativeCandidate: unknown = valetonRig;
    globalThis.fetch = (async (_url, options) => {
      const request = JSON.parse(String(options?.body));
      const prompt = JSON.parse(request.input[0].content);
      assert.equal(prompt.target, 'valeton');
      assert.equal(prompt.rig.native.dataBase64, undefined);
      assert.deepEqual(prompt.equipment[0].parameters.map((parameter: { key: string }) => parameter.key), ['gain']);
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(nativeCandidate) }] }] }));
    }) as typeof fetch;
    const nativeEdited = await generateRig({ description: 'More gain', kind: 'sound', rig: valetonRig, target: 'valeton' }, [], [valetonGear]);
    assert.deepEqual(nativeEdited.blocks[0].settings, { gain: 6 });
    assert.deepEqual(nativeEdited.native, native);
    nativeCandidate = { ...valetonRig, blocks: [{ ...valetonRig.blocks[0], settings: { gain: 6, time: 500 } }] };
    await assert.rejects(generateRig({ description: 'More gain', kind: 'sound', rig: valetonRig }, [], [valetonGear]), /inconnu/);
    nativeCandidate = { ...valetonRig, name: 'TOO LONG NAME' };
    await assert.rejects(generateRig({ description: 'More gain', kind: 'sound', rig: valetonRig }, [], [valetonGear]), /Nom IA GP-150/);
    globalThis.fetch = (async () => new Response(key, { status: 401 })) as typeof fetch;
    await assert.rejects(generateRig({ description: 'Lead', kind: 'sound' }, [], gear), error => error instanceof Error && !error.message.includes(key) && /Clé refusée/.test(error.message));
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'completed', secret: key }))) as typeof fetch;
    await assert.rejects(generateRig({ description: 'Lead', kind: 'sound' }, [], gear), /refusée/);
  } finally {
    globalThis.fetch = original.fetch;
    for (const [name, value] of [['FRETWISE_CONFIG_DIR', original.config], ['FRETWISE_RIG_AI_SECRETS_FILE', original.secrets], ['OPENAI_API_KEY', original.key]]) if (value === undefined) delete process.env[name!]; else process.env[name!] = value;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Tone import uses only requested public page with no credential or download; refuses redirect', async () => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.FRETWISE_TONE3000_TOKEN_FILE;
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-tone-'));
  try {
    process.env.FRETWISE_TONE3000_TOKEN_FILE = join(directory, 'absent.json');
    let calls = 0;
    globalThis.fetch = (async (url, options) => {
      calls++;
      assert.equal(url, resource().url);
      assert.equal(options?.redirect, 'manual');
      assert.equal(new Headers(options?.headers).get('authorization'), null);
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    assert.equal((await importTone(resource().url)).id, 'tone3000:90311');
    assert.equal(calls, 1);
    globalThis.fetch = (async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } })) as typeof fetch;
    await assert.rejects(importTone(resource().url), /impossible/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.FRETWISE_TONE3000_TOKEN_FILE; else process.env.FRETWISE_TONE3000_TOKEN_FILE = originalToken;
    rmSync(directory, { recursive: true, force: true });
  }
});
