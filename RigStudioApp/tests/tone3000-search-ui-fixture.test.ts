import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import { ResourceFileVault } from '../electron/resource-files.js';
import { dispatchToneSearchFixture } from '../electron/tone3000-search-ui-fixture.js';

test('development search fixture retains validated bytes and attribution only in its isolated vault', async context => {
  const temporary = await mkdtemp(join(tmpdir(), 'rigstudio-search-fixture-'));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const root = join(temporary, 'artifacts', 'session'); await mkdir(root, { recursive: true });
  const vault = new ResourceFileVault(join(root, 'resource-files'));
  let resources: ToneResource[] = [];
  const runtime = { vault, temporaryRoot: root, resources: () => resources,
    saveResources: (rows: ToneResource[]) => { resources = rows; return rows; } };
  const unrelated = await dispatchToneSearchFixture('tone3000Search', { query: 'real user query', format: 'nam', page: 1 }, runtime);
  assert.equal(unrelated.handled, false);
  assert.equal(resources.length, 0);
  const downloaded = await dispatchToneSearchFixture('tone3000Download', {
    url: 'https://www.tone3000.com/tones/424242', modelId: '42424202',
  }, runtime);
  const saved = resources[0];
  assert.deepEqual(downloaded, { handled: true, value: { count: 1, resourceId: saved.id } });
  assert.equal(saved.creator, 'RigStudio QA'); assert.equal(saved.license, 'CC0-1.0');
  assert.equal(saved.metadata.sourceToneUrl, 'https://www.tone3000.com/tones/424242');
  assert.equal(saved.metadata.toneModelId, '42424202');
  assert.equal(saved.metadata.installationVerified, false);
  assert.equal(saved.aiEnabled, false);
  assert.ok(saved.localFile);
  const localAssets = saved.metadata.localAssets as { metadataSha256: string; imageStatus: string };
  assert.match(localAssets.metadataSha256, /^[a-f0-9]{64}$/);
  assert.equal(localAssets.imageStatus, 'absent');
  const bytes = await vault.read(saved.localFile);
  assert.equal(JSON.parse(bytes.toString('utf8')).metadata.fixture, true);
  const exported = await dispatchToneSearchFixture('exportToneResourceBundle', { id: saved.id }, runtime);
  assert.equal(exported.handled, true);
  const result = exported.value as { path: string; message: string };
  assert.equal(result.message, 'Fichier et fiche exportés. Aucune image locale disponible.');
  assert.deepEqual((await readdir(result.path)).sort(), [saved.localFile.fileName, 'metadata.json'].sort());
  assert.deepEqual(await readFile(join(result.path, saved.localFile.fileName)), bytes);
  const metadata = JSON.parse(await readFile(join(result.path, 'metadata.json'), 'utf8'));
  assert.equal(metadata.creator, 'RigStudio QA'); assert.equal(metadata.license, 'CC0-1.0');
  assert.deepEqual(await dispatchToneSearchFixture('exportToneResourceBundle', { id: 'local:unrelated' }, runtime), { handled: false });
});

test('development search fixture refuses a personal directory before touching its vault', async () => {
  const runtime = { vault: new ResourceFileVault(join(tmpdir(), 'personal-library', 'resource-files')),
    temporaryRoot: join(tmpdir(), 'personal-library'), resources: () => [],
    saveResources: () => { throw new Error('Personal library must never be written.'); } };
  await assert.rejects(dispatchToneSearchFixture('tone3000Download', {
    url: 'https://www.tone3000.com/tones/424242', modelId: '42424202',
  }, runtime), /isolated artifacts vault/);
  assert.deepEqual(await dispatchToneSearchFixture('tone3000Inspect', {
    url: 'https://www.tone3000.com/tones/424243',
  }, runtime), { handled: false });
});
