import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ResourceFileVault } from '../electron/resource-files.js';
import { Tone3000AssetVault } from '../electron/tone3000-assets.js';
import { exportToneBundle } from '../electron/tone3000-bundle.js';

test('complete model export preserves exact model, JSON metadata and original image in a new directory', async context => {
  const root = await mkdtemp(join(tmpdir(), 'rigstudio-tone-bundle-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const modelPath = join(root, 'Model.nam'), modelBytes = Buffer.from('{"architecture":"WaveNet"}');
  await writeFile(modelPath, modelBytes);
  const vault = new ResourceFileVault(join(root, 'vault'));
  const [local] = await vault.importFiles([modelPath], []);
  const source = { ...local, url: 'https://www.tone3000.com/tones/42', creator: 'Source creator', license: 't3k',
    image: 'https://api.tone3000.com/storage/v1/object/public/images/example.png' };
  const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
  const assets = new Tone3000AssetVault(join(root, 'assets'));
  const retained = await assets.retain(source, local.localFile!, { fetch: async () => new Response(imageBytes, { headers: { 'content-type': 'image/png' } }) });
  assert.equal(retained.metadata.imageStatus, 'retained');
  const resource = { ...local, metadata: { ...local.metadata, localAssets: retained.metadata } };
  const output = join(root, 'exports'); await mkdir(output);
  const first = await exportToneBundle(resource, vault, assets, output);
  const second = await exportToneBundle(resource, vault, assets, output);
  assert.notEqual(first.path, second.path);
  assert.equal(first.imageExported, true);
  assert.deepEqual((await readdir(first.path)).sort(), ['Model.nam', 'image.png', 'metadata.json']);
  assert.deepEqual(await readFile(join(first.path, 'Model.nam')), modelBytes);
  assert.deepEqual(await readFile(join(first.path, 'image.png')), imageBytes);
  const metadata = JSON.parse(await readFile(join(first.path, 'metadata.json'), 'utf8'));
  assert.equal(metadata.creator, 'Source creator'); assert.equal(metadata.license, 't3k');
  assert.equal(metadata.sourceUrl, source.url);
  await writeFile(join(vault.directory, `${local.localFile!.sha256}.nam`), 'changed');
  await assert.rejects(exportToneBundle(resource, vault, assets, output), /modifi|Empreinte/);
  assert.equal((await readdir(output)).length, 2);
});
