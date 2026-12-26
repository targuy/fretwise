import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ResourceFileVault } from '../electron/resource-files.js';
import { retainToneModel } from '../electron/tone3000-library.js';
import type { ToneResource } from '../src/domain.js';

const source: ToneResource = {
  id: 'tone3000:42', url: 'https://www.tone3000.com/tones/example-42',
  name: 'Source tone', description: 'Source description', kind: 'nam',
  creator: 'Example creator', license: 'Creator license', metadata: { source: 'tone3000-api-v1' },
  retrievedAt: '2026-10-26T00:00:00Z', bindings: [], role: 'unknown', aiEnabled: true,
};

test('download retention preserves provenance and user choices, validates bytes and removes staging files', async context => {
  const root = await mkdtemp(join(tmpdir(), 'rigstudio-tone-library-test-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from(JSON.stringify({ version: '0.7.0', architecture: 'WaveNet' }));
  const vault = new ResourceFileVault(join(root, 'vault'));
  const download = async () => ({ bytes, fileName: 'Example.nam', resource: source, modelId: '17' });
  const [first] = await retainToneModel(source.url, '17', vault, [], root, {}, download);
  assert.equal(first.creator, source.creator);
  assert.equal(first.license, source.license);
  assert.equal(first.metadata.toneModelId, '17');
  assert.equal(first.metadata.sourceToneUrl, source.url);
  assert.equal(first.url, '');
  assert.equal(first.localFile?.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(await vault.read(first.localFile!), bytes);
  assert.deepEqual((await readdir(root)).sort(), ['vault']);
  const existing = { ...first, name: 'My label', role: 'amp' as const, aiEnabled: false,
    bindings: [{ target: 'valeton' as const, slot: 2, confirmed: true }] };
  const [second] = await retainToneModel(source.url, '17', vault, [existing], root, {}, download);
  assert.equal(second.id, first.id);
  assert.equal(second.name, 'My label');
  assert.equal(second.role, 'amp');
  assert.equal(second.aiEnabled, false);
  assert.deepEqual(second.bindings, existing.bindings);
  assert.deepEqual((await readdir(root)).sort(), ['vault']);
});

test('invalid downloaded bytes never become a library resource and leave no temporary file', async context => {
  const root = await mkdtemp(join(tmpdir(), 'rigstudio-tone-library-test-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const download = async () => ({ bytes: Buffer.from('<html>login</html>'), fileName: 'Bad.nam', resource: source, modelId: '17' });
  await assert.rejects(retainToneModel(source.url, '17', new ResourceFileVault(join(root, 'vault')), [], root, {}, download), /JSON/);
  assert.deepEqual(await readdir(root), []);
});
