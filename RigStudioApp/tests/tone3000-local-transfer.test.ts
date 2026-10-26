import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { assertTone3000NamA2 } from '../electron/nam-a2.js';
import { Tone3000LocalTransfers } from '../electron/tone3000-local-transfer.js';
import { ResourceFileVault } from '../electron/resource-files.js';
import { Tone3000AssetVault } from '../electron/tone3000-assets.js';
import { parseTonePreset, getToneProperty, toneEmbeddedDigests } from '../electron/tone-preset.js';
import { decodeTonePresetRig } from '../electron/tone-native.js';
import type { ToneResource } from '../src/domain.js';
import { Store, validateResource } from '../electron/store.js';

function a2(channels = 3): Record<string, unknown> {
  const kernels = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 15, 15, 6, 6, 6, 6, 6, 6, 6];
  return { version: '0.7.0', architecture: 'WaveNet', sample_rate: 48000,
    config: { head: null, head_scale: 0.01, layers: [{ input_size: 1, condition_size: 1,
      channels, bottleneck: channels, head: { out_channels: 1, kernel_size: 16, bias: true },
      layer1x1: { active: true, groups: 1 }, kernel_sizes: kernels,
      dilations: [1, 3, 7, 17, 41, 101, 239, 1, 3, 7, 17, 41, 101, 239, 1, 13, 1, 3, 7, 17, 41, 101, 239],
      activation: kernels.map(() => ({ type: 'LeakyReLU', negative_slope: 0.01 })) }] },
    weights: Array(179 * channels * channels + 86 * channels + 2).fill(0) };
}
const bytes = (): Buffer => Buffer.from(JSON.stringify({ architecture: 'SlimmableContainer', sample_rate: 48000,
  config: { submodels: [{ max_value: 0.5, model: a2(3) }, { max_value: 1, model: a2(8) }] }, weights: [] }));

async function setup(context: { after: (fn: () => Promise<unknown>) => void }) {
  const directory = await mkdtemp(join(tmpdir(), 'rigstudio-tone-transfer-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const sourcePath = join(directory, 'JCM800.nam'), source = bytes(); await writeFile(sourcePath, source);
  const vault = new ResourceFileVault(join(directory, 'vault'));
  const [local] = await vault.importFiles([sourcePath], []);
  const assets = new Tone3000AssetVault(join(directory, 'assets'));
  const resource: ToneResource = { ...local, name: 'Marshall JCM800 + V30', description: 'Capture ampli + baffle',
    role: 'amp_cab', creator: 'Creator', license: 't3k',
    metadata: { ...local.metadata, sourceToneUrl: 'https://www.tone3000.com/tones/87735', toneModelId: '741409',
      publicFacts: { tags: [{ name: 'rock' }], makes: [{ name: 'Marshall' }] } } };
  const appDataDirectory = join(directory, 'TONE3000');
  return { directory, vault, assets, resource, appDataDirectory, source };
}

test('new single-model native preset embeds exact NAM and source information without touching existing presets', async context => {
  const state = await setup(context);
  const store = new Store(join(state.directory, 'library.sqlite')); await store.initialize();
  state.resource = store.saveResource(state.resource);
  const transfers = new Tone3000LocalTransfers(state), preview = await transfers.preview(state.resource);
  await assert.rejects(readFile(preview.presetPath), /ENOENT/);
  const result = await transfers.apply(state.resource, { previewId: preview.previewId, confirm: true });
  const installed = await readFile(result.presetPath), preset = parseTonePreset(installed);
  const snapshot = preset.root.children.find(v => v.type === 'ChainSnapshot')!;
  const block = snapshot.children.find(v => v.type === 'ChainBlocks')!.children[0];
  const tone = JSON.parse(String(getToneProperty(block, 'toneJson')));
  assert.equal(tone.title, state.resource.name); assert.equal(tone.description, state.resource.description);
  assert.equal(tone.user.username, 'Creator'); assert.equal(tone.license, 't3k');
  assert.equal(tone.gear, 'amp-cab'); assert.deepEqual(tone.tags, [{ name: 'rock' }]);
  assert.equal(tone.models[0].id, 741409); assert.match(tone.models[0].model_url, /^file:\/\//);
  assert.equal(getToneProperty(block, 'activeModelId'), 741409);
  assert.deepEqual(toneEmbeddedDigests(preset).map(v => v.sha256), [createHash('sha256').update(state.source).digest('hex')]);
  assert.deepEqual(await readFile(result.modelPath), state.source);
  assert.equal(decodeTonePresetRig(installed).blocks.length, 2);
  assert.equal(validateResource(result.resource).bindings.find(v => v.target === 'tone3000')?.fileName, basename(result.presetPath));
  state.resource = store.saveResource(result.resource);
  const reopened = new Store(join(state.directory, 'library.sqlite')); await reopened.initialize();
  assert.equal(reopened.listResources()[0].bindings.find(v => v.target === 'tone3000')?.fileName, basename(result.presetPath));
  assert.equal((reopened.listResources()[0].metadata.tone3000LocalInstallation as Record<string, unknown>).presetPath, result.presetPath);
  assert.equal(result.resource.metadata.tone3000LocalInstallation &&
    (result.resource.metadata.tone3000LocalInstallation as Record<string, unknown>).loadedVerified, false);
  assert.equal(result.requiresReopen, true);
  const other = await transfers.preview(state.resource);
  const second = await transfers.apply(state.resource, { previewId: other.previewId, confirm: true });
  assert.notEqual(second.presetPath, result.presetPath);
  assert.deepEqual(await readFile(result.presetPath), installed);
  assert.equal((await readdir(join(state.appDataDirectory, 'Presets'))).length, 2);
});

test('original image and sanitized sidecar are copied while native image remains a public URL', async context => {
  const state = await setup(context);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
  state.resource.image = 'https://api.tone3000.com/storage/v1/object/public/images/original.png';
  const retained = await state.assets.retain({ ...state.resource, url: String(state.resource.metadata.sourceToneUrl) },
    state.resource.localFile!, { fetch: async () => new Response(image, { headers: { 'Content-Type': 'image/png' } }) });
  state.resource.metadata.localAssets = retained.metadata;
  state.resource.metadata.accessToken = 'do-not-transfer';
  const transfers = new Tone3000LocalTransfers(state), preview = await transfers.preview(state.resource);
  assert.equal(preview.imageCopied, true); assert.equal(preview.imageMode, 'public-url');
  const result = await transfers.apply(state.resource, { previewId: preview.previewId, confirm: true });
  assert.deepEqual(await readFile(join(result.bundlePath, 'image.png')), image);
  assert.doesNotMatch(await readFile(join(result.bundlePath, 'metadata.json'), 'utf8'), /do-not-transfer|accessToken/);
  const preset = parseTonePreset(await readFile(result.presetPath));
  const block = preset.root.children[0].children[0].children[0];
  const tone = JSON.parse(String(getToneProperty(block, 'toneJson')));
  assert.deepEqual(tone.images, [state.resource.image]);
  assert.doesNotMatch(JSON.stringify(tone), /do-not-transfer|accessToken/);
});

test('changed resource, modified source and expired previews cannot publish files or replay a plan', async context => {
  const state = await setup(context); let now = 10_000;
  const transfers = new Tone3000LocalTransfers({ ...state, now: () => now });
  const preview = await transfers.preview(state.resource);
  await assert.rejects(transfers.apply({ ...state.resource, name: 'changed' }, { previewId: preview.previewId, confirm: true }), /modifiée/);
  await assert.rejects(transfers.apply(state.resource, { previewId: preview.previewId, confirm: true }), /absent/);
  const expired = await transfers.preview(state.resource); now += 300_001;
  await assert.rejects(transfers.apply(state.resource, { previewId: expired.previewId, confirm: true }), /expiré/);
  const modified = await transfers.preview(state.resource);
  await writeFile(join(state.vault.directory, `${state.resource.localFile!.sha256}.nam`), 'changed');
  await assert.rejects(transfers.apply(state.resource, { previewId: modified.previewId, confirm: true }), /modifi|Empreinte/);
  await assert.rejects(readFile(modified.presetPath), /ENOENT/);
});

test('pre-existing destination and symlink ancestry are refused without replacing files', async context => {
  const state = await setup(context), transfers = new Tone3000LocalTransfers(state);
  const preview = await transfers.preview(state.resource);
  const fs = await import('node:fs/promises'); await fs.mkdir(join(state.appDataDirectory, 'Presets'), { recursive: true });
  await writeFile(preview.presetPath, 'existing-preset');
  await assert.rejects(transfers.apply(state.resource, { previewId: preview.previewId, confirm: true }), /existe déjà/);
  assert.equal(await readFile(preview.presetPath, 'utf8'), 'existing-preset');
  const link = join(state.directory, 'linked-root');
  await symlink(state.appDataDirectory, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(new Tone3000LocalTransfers({ ...state, appDataDirectory: link }).preview(state.resource), /non régulier/);
});

test('A2 detector rejects legacy architectures and altered kernel, weight and submodel profiles', () => {
  assert.doesNotThrow(() => assertTone3000NamA2(bytes()));
  for (const value of [{ architecture: 'LSTM', sample_rate: 48000 },
    { ...a2(), sample_rate: 44100 }, { ...a2(), weights: [1, 2, 3] },
    { architecture: 'SlimmableContainer', sample_rate: 48000, config: { submodels: [{ max_value: 1, model: { architecture: 'LSTM' } }] } }]) {
    assert.throws(() => assertTone3000NamA2(Buffer.from(JSON.stringify(value))), /non qualifiée/);
  }
  const malformed = a2(); (malformed.config as { layers: { kernel_sizes: number[] }[] }).layers[0].kernel_sizes[0] = 3;
  assert.throws(() => assertTone3000NamA2(Buffer.from(JSON.stringify(malformed))), /non qualifiée/);
});
