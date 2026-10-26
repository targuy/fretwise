import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HeadRushResourceUploader } from '../electron/headrush-resource-upload.js';
import { ResourceFileVault } from '../electron/resource-files.js';
import type { HeadrushConnection } from '../electron/headrush-connection.js';

const input = 'https://www.tone3000.com/tones/amp-123';
const publicUrl = 'https://api.tone3000.com/storage/v1/object/public/models/amp.nam';
const modelId = '456';
const token = 'fake-test-account-token-only';
function a2(channels: 3 | 8): Record<string, unknown> {
  const kernels = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 15, 15, 6, 6, 6, 6, 6, 6, 6];
  return { architecture: 'WaveNet', version: '0.7.0', sample_rate: 48000,
    config: { head: null, head_scale: 0.01, layers: [{ channels, bottleneck: channels,
      input_size: 1, condition_size: 1, head: { out_channels: 1, kernel_size: 16, bias: true },
      layer1x1: { active: true, groups: 1 }, kernel_sizes: kernels,
      dilations: [1, 3, 7, 17, 41, 101, 239, 1, 3, 7, 17, 41, 101, 239, 1, 13, 1, 3, 7, 17, 41, 101, 239],
      activation: kernels.map(() => ({ type: 'LeakyReLU', negative_slope: 0.01 })) }] },
    weights: Array(179 * channels * channels + 86 * channels + 2).fill(0) };
}
const NAM = Buffer.from(JSON.stringify({ architecture: 'SlimmableContainer', version: '0.7.0', sample_rate: 48000,
  config: { submodels: [{ max_value: 0.5, model: a2(3) }, { max_value: 1, model: a2(8) }] }, weights: [] }));
const DOWNLOAD_META = { argumentsMeta: [{ type: 'integer' }, { type: 'string' }, { type: 'string' }], resultMeta: { type: 'string' } };
const LS_META = { argumentsMeta: [{ type: 'string' }, { type: 'integer' }], resultMeta: { items: { type: 'string' }, type: 'array' } };
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

async function fixture(context: { after: (cleanup: () => Promise<void>) => void }) {
  const directory = await mkdtemp(join(tmpdir(), 'headrush-wifi-test-'));
  context.after(async () => { await rm(directory, { recursive: true, force: true }); });
  const source = join(directory, 'Amp.nam'); await writeFile(source, NAM);
  const vault = new ResourceFileVault(join(directory, 'files'));
  const imported = (await vault.importFiles([source], []))[0];
  const resource = { ...imported, name: 'User preserved title', role: 'amp_cab' as const, aiEnabled: false,
    metadata: { ...imported.metadata, sourceToneUrl: input, toneModelId: modelId, userNote: 'keep' },
    bindings: [{ target: 'valeton' as const, slot: 3, confirmed: true }] };
  let now = 10_000;
  const connection: HeadrushConnection = { host: '192.168.1.36', allowWrite: true, revision: 1 };
  const state = { files: ['Already.nam'], patchValue: 0.5, version: '5.2.0.2a405ee', device: 'HeadRush Core_3570',
    modelUrl: publicUrl, bytes: NAM, signature: DOWNLOAD_META as unknown, nativeSuccess: true,
    mutationError: false, addBeforeError: false, omitImportedFile: false, reflectSecret: false,
    rigName: 'Original', reportedFiles: undefined as string[] | undefined };
  const calls: { url: string; method: string; args?: unknown[]; authorization: string | null }[] = [];
  const fetcher = (async (target, init) => {
    const url = String(target), method = init?.method ?? 'GET';
    const args = init?.body ? JSON.parse(String(init.body)).arguments : undefined;
    const authorization = new Headers(init?.headers).get('authorization');
    calls.push({ url, method, args, authorization });
    if (url.startsWith('http://')) {
      assert.equal(authorization, null); assert.equal(init?.redirect, 'error');
      if (url.endsWith('object-properties/Evil/Gui')) return json({ AppVersion: state.version, DeviceName: state.device });
      if (url.endsWith('object-properties/Evil/API/Rigs')) return json({ AllRigIds: ['original-id'], AllRigNames: ['Original'], loadedID: 'original-id', loadedName: state.rigName, dirty: false, product: 'HV01' });
      if (url.endsWith('subtree/Evil/Engine/Patch')) return json({ '/Evil/Engine/Patch/Neural_Amp_Modeler': { value: { Input: state.patchValue, On: true } } });
      if (url.endsWith('object-meta/Evil/API/Tone3000')) return json({ 'x-methods': { downloadModelToDevice: state.signature } });
      if (url.endsWith('object-meta/Evil/API/FileAccess')) return json({ 'x-methods': { ls: LS_META } });
      if (url.endsWith('object-method/Evil/API/FileAccess/ls')) {
        assert.deepEqual(args, ['Neural Amp Modeler/Tone 3000', 9]);
        return json({ methodReturnValue: state.reportedFiles ?? state.files });
      }
      if (url.endsWith('object-method/Evil/API/Tone3000/downloadModelToDevice')) {
        assert.equal(args[0], 456); assert.equal(args[1], publicUrl);
        if ((!state.mutationError || state.addBeforeError) && !state.omitImportedFile) state.files.push(`${args[2]}.nam`);
        if (state.mutationError) throw new Error('SECRET INTERNAL TRANSPORT ERROR');
        return json({ methodReturnValue: JSON.stringify({ success: state.nativeSuccess, errorMessage: state.reflectSecret ? token : '' }) });
      }
      throw new Error(`Unexpected HeadRush request ${url}`);
    }
    if (url.includes('/api/v1/tones/')) { assert.equal(authorization, `Bearer ${token}`); return json({ id: 123, name: 'Amp', platform: 'nam', gear: 'amp-cab' }); }
    if (url.includes('/api/v1/models?')) return json({ data: [{ id: 456, name: 'Amp', model_url: state.modelUrl, architecture_version: '2' }], total_pages: 1 });
    if (url === publicUrl) { assert.equal(authorization, null); assert.equal(init?.redirect, 'error'); return new Response(state.bytes); }
    throw new Error(`Unexpected remote request ${url}`);
  }) as typeof fetch;
  const options = { vault, connection: () => ({ ...connection }), journalDirectory: directory,
    accessToken: async () => token, fetch: fetcher, now: () => now };
  const uploader = new HeadRushResourceUploader(options);
  const mutations = () => calls.filter(call => call.url.endsWith('downloadModelToDevice'));
  return { directory, source, vault, resource, uploader, options, state, calls, connection, mutations,
    advance: () => { now += 6 * 60_000; } };
}

test('Wi-Fi preview verifies local A2, exact remote bytes and native contract without changing the pedal', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource, 'Stage Amp');
  assert.equal(preview.path, 'Neural Amp Modeler/Tone 3000/Stage Amp.nam');
  assert.equal(preview.sha256, createHash('sha256').update(NAM).digest('hex'));
  assert.equal(preview.byteLength, NAM.length); assert.equal(f.mutations().length, 0);
  assert.equal(JSON.stringify(preview).includes(publicUrl), false);
  assert.equal(JSON.stringify(preview).includes(token), false);
  assert.equal(await f.uploader.pending(), undefined);
});

test('Wi-Fi import links exact indexed path and preserves user metadata and other destination bindings', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource, 'Stage Amp');
  const result = await f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true });
  assert.equal(f.mutations().length, 1); assert.equal(result.verificationLevel, 'name-index');
  assert.equal(result.contentVerified, false); assert.equal(result.audioQualified, false);
  assert.equal(result.resource.name, 'User preserved title'); assert.equal(result.resource.aiEnabled, false);
  assert.equal(result.resource.role, 'amp_cab'); assert.equal(result.resource.metadata.userNote, 'keep');
  assert.deepEqual(result.resource.bindings[0], f.resource.bindings[0]);
  assert.equal(result.resource.bindings[1].fileName, preview.path); assert.equal(result.resource.bindings[1].confirmed, true);
  assert.equal((await f.uploader.pending())?.status, 'verified');
  await f.uploader.complete(result.resource); assert.equal(await f.uploader.pending(), undefined);
  await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), /absent ou expiré/);
  assert.equal(f.mutations().length, 1);
});

test('disabled writing, arbitrary local files and unsupported architecture fail before an import', async t => {
  const f = await fixture(t); f.connection.allowWrite = false;
  await assert.rejects(f.uploader.preview(f.resource), /désactivée/);
  f.connection.allowWrite = true;
  await assert.rejects(f.uploader.preview({ ...f.resource, metadata: {} }));
  const legacy = Buffer.from(JSON.stringify({ architecture: 'WaveNet' }));
  await writeFile(f.source, legacy);
  const imported = (await f.vault.importFiles([f.source], []))[0];
  await assert.rejects(f.uploader.preview({ ...imported, metadata: f.resource.metadata }), /A2 SlimmableContainer/);
  assert.equal(f.mutations().length, 0);
});

test('container label alone cannot qualify incomplete, malformed or unsupported A2 data', async t => {
  const f = await fixture(t);
  const documents: unknown[] = [
    { architecture: 'SlimmableContainer', sample_rate: 48000 },
    { architecture: 'SlimmableContainer', sample_rate: 44100, config: { submodels: [{ max_value: 1, model: a2(3) }] } },
    { architecture: 'SlimmableContainer', sample_rate: 48000, config: { submodels: [{ max_value: 1, model: { ...a2(3), weights: [0] } }] } },
  ];
  const altered = a2(3);
  (altered.config as { layers: { kernel_sizes: number[] }[] }).layers[0].kernel_sizes[0] = 3;
  documents.push({ architecture: 'SlimmableContainer', sample_rate: 48000, config: { submodels: [{ max_value: 1, model: altered }] } });
  for (const document of documents) {
    await writeFile(f.source, JSON.stringify(document));
    const imported = (await f.vault.importFiles([f.source], []))[0];
    await assert.rejects(f.uploader.preview({ ...imported, metadata: f.resource.metadata }), /non qualifiée/);
  }
  assert.equal(f.calls.length, 0); assert.equal(f.mutations().length, 0);
});

test('remote model mismatch and untrusted model routes cannot be sent to HeadRush', async t => {
  const f = await fixture(t); f.state.bytes = Buffer.from(JSON.stringify({ architecture: 'SlimmableContainer', changed: true }));
  await assert.rejects(f.uploader.preview(f.resource), /ne correspond plus/);
  f.state.bytes = NAM;
  for (const url of ['http://192.168.1.1/file.nam', 'https://evil.test/file.nam', publicUrl + '?token=secret', publicUrl.replace('/public/', '/private/')]) {
    f.state.modelUrl = url; await assert.rejects(f.uploader.preview(f.resource));
  }
  assert.equal(f.mutations().length, 0);
});

test('path traversal, duplicate filenames and changed native method metadata fail before import', async t => {
  const f = await fixture(t);
  for (const name of ['../User/amp', 'x\\amp', 'bad:name', 'x'.repeat(151), 'a.']) await assert.rejects(f.uploader.preview(f.resource, name));
  f.state.files.push('AMP.NAM'); await assert.rejects(f.uploader.preview(f.resource, 'Amp'), /existe déjà/);
  f.state.files.pop(); f.state.signature = { argumentsMeta: [{ type: 'string' }] };
  await assert.rejects(f.uploader.preview(f.resource, 'Amp'), /Contrat/);
  assert.equal(f.mutations().length, 0);
});

test('unqualified firmware and device identities are refused', async t => {
  const f = await fixture(t); f.state.version = '5.3.0';
  await assert.rejects(f.uploader.preview(f.resource), /qualifié uniquement/);
  f.state.version = '5.2.0.2a405ee'; f.state.device = 'Other device';
  await assert.rejects(f.uploader.preview(f.resource), /qualifié uniquement/);
  assert.equal(f.mutations().length, 0);
});

test('changed resource, connection, loaded patch and inventory invalidate one-use previews', async t => {
  for (const change of ['resource', 'connection', 'patch', 'files', 'name'] as const) {
    const f = await fixture(t), preview = await f.uploader.preview(f.resource);
    if (change === 'resource') f.resource.name = 'Changed title';
    if (change === 'connection') f.connection.revision++;
    if (change === 'patch') f.state.patchValue = 0.7;
    if (change === 'files') f.state.files.push('Elsewhere.nam');
    if (change === 'name') f.state.rigName = 'Changed rig';
    await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), /modifi/);
    assert.equal(f.mutations().length, 0); assert.equal(await f.uploader.pending(), undefined);
  }
});

test('confirmation, expiration and explicit invalidation prevent writes', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource);
  await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: false }), /Confirmation/);
  f.advance(); await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), /expiré/);
  const fresh = await f.uploader.preview(f.resource); f.uploader.invalidate();
  await assert.rejects(f.uploader.apply(f.resource, { previewId: fresh.previewId, confirm: true }), /absent/);
  assert.equal(f.mutations().length, 0);
});

test('an ambiguous network result remains durably blocked and never replays automatically', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource); f.state.mutationError = true;
  await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), error => error instanceof Error && /non confirmé/.test(error.message) && !error.message.includes('SECRET'));
  const restarted = new HeadRushResourceUploader(f.options);
  assert.equal((await restarted.pending())?.status, 'sent');
  await assert.rejects(restarted.preview(f.resource), /attend une vérification/);
  await assert.rejects(restarted.recover(f.resource), /toujours non confirmé/);
  assert.equal(f.mutations().length, 1);
});

test('inventory recovery after uncertain success attaches the exact file without sending it twice', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource);
  f.state.mutationError = true; f.state.addBeforeError = true;
  await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), /non confirmé/);
  const restarted = new HeadRushResourceUploader(f.options), recovered = await restarted.recover(f.resource);
  assert.equal(recovered.path, preview.path); assert.equal(recovered.resource.bindings[1].confirmed, true);
  await restarted.complete(recovered.resource); assert.equal(await restarted.pending(), undefined);
  assert.equal(f.mutations().length, 1);
});

test('failed catalogue persistence retains the verified import and only permits recovery', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource);
  await f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true });
  await assert.rejects(f.uploader.complete(f.resource), /non enregistrée/);
  const restarted = new HeadRushResourceUploader(f.options), recovered = await restarted.recover(f.resource);
  assert.equal(recovered.path, preview.path); assert.equal(f.mutations().length, 1);
  await restarted.complete(recovered.resource); assert.equal(await restarted.pending(), undefined);
});

test('success without indexed file cannot produce a confirmed binding', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource); f.state.omitImportedFile = true;
  await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), /non confirmé/);
  assert.equal((await f.uploader.pending())?.status, 'sent');
  assert.deepEqual(f.resource.bindings, [{ target: 'valeton', slot: 3, confirmed: true }]);
});

test('native provider diagnostics cannot expose account token or turn failure into success', async t => {
  const f = await fixture(t), preview = await f.uploader.preview(f.resource);
  f.state.nativeSuccess = false; f.state.reflectSecret = true;
  await assert.rejects(f.uploader.apply(f.resource, { previewId: preview.previewId, confirm: true }), error => error instanceof Error && !error.message.includes(token));
  assert.equal(JSON.stringify(await f.uploader.pending()).includes(token), false);
});
