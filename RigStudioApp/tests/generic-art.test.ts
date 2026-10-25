import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { GENERIC_ART_KEYS, genericArtKey, genericArtwork } from '../src/generic-art.js';
import { headrushArtwork } from '../src/headrush-art.js';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import originals from '../src/assets/headrush/manifest.json';
import illustrations from '../src/assets/generic-illustrated/manifest.json';
import brandingCleanupKeys from '../design/generic-illustrated/branding-cleanup/keys.json';
import flatBaseline from '../design/generic-illustrated/flat-colors-v2/baseline-manifest.json';

test('every reference illustration was redrawn in the same reviewed flat-color family', async () => {
  const assets: Readonly<Record<string, {
    file: string; sha256: string; sourceFile: string; flatBatch: string; flatAtlasSha256: string;
  }>> = illustrations.assets;
  const baseline: Readonly<Record<string, { sha256: string }>> = flatBaseline.assets;
  assert.equal(illustrations.style, 'reference-flat-v2');
  assert.deepEqual(Object.keys(assets).sort(), Object.keys(baseline).sort());
  const batches = new Map<string, string>();
  for (const [key, item] of Object.entries(assets)) {
    assert.notEqual(item.sha256, baseline[key].sha256, `Old texture must not survive: ${key}`);
    assert.match(item.flatBatch, /^batch-\d{2}$/);
    if (!batches.has(item.flatBatch)) {
      const bytes = await readFile(new URL(
        `../design/generic-illustrated/flat-colors-v2/${item.flatBatch}/generated.png`, import.meta.url));
      batches.set(item.flatBatch, createHash('sha256').update(bytes).digest('hex'));
    }
    assert.equal(item.flatAtlasSha256, batches.get(item.flatBatch), key);
  }
  assert.equal(batches.size, 12);
  assert.equal(new Set(Object.values(assets).map(item => item.sourceFile)).size, 267);
});

test('reviewed logo removals preserve source aliases and verified editing provenance', async () => {
  const assets: Readonly<Record<string, {
    sourceFile: string; brandingCleanup?: string; brandingCleanupSha256?: string;
  }>> = illustrations.assets;
  const sources = new Set(brandingCleanupKeys.map(key => assets[key].sourceFile));
  assert.equal(sources.size, 76);
  const cleaned = Object.values(assets).filter(item => item.brandingCleanup);
  assert.deepEqual(new Set(cleaned.map(item => item.sourceFile)), sources);
  const atlases = new Map<string, string>();
  for (const item of cleaned) {
    const id = item.brandingCleanup!;
    if (!atlases.has(id)) {
      const bytes = await readFile(new URL(
        `../design/generic-illustrated/branding-cleanup/${id}/generated.png`, import.meta.url));
      atlases.set(id, createHash('sha256').update(bytes).digest('hex'));
    }
    assert.equal(item.brandingCleanupSha256, atlases.get(id));
  }
  assert.equal(atlases.size, 4);
});

test('every bundled illustration has verified HeadRush provenance and a transparent-capable PNG', async () => {
  const expectedKeys = Object.keys(originals.assets).sort();
  assert.deepEqual(Object.keys(illustrations.assets).sort(), expectedKeys);
  assert.equal(expectedKeys.length, 322, 'Entire extracted HeadRush catalogue');
  assert.equal(new Set(Object.values(illustrations.assets).map(item => item.file)).size, 267);
  assert.equal(illustrations.schema, 1);
  assert.equal(illustrations.style, 'reference-flat-v2');
  for (const key of Object.keys(illustrations.assets) as (keyof typeof illustrations.assets)[]) {
    const item = illustrations.assets[key], original = originals.assets[key];
    assert.equal(item.sourceSha256, original.sha256);
    assert.equal(item.sourceFile, original.file);
    const source = await readFile(new URL(`../src/assets/headrush/${original.file}`, import.meta.url));
    assert.equal(createHash('sha256').update(source).digest('hex'), item.sourceSha256);
    assert.match(item.file, /^[a-f0-9]+\.png$/);
    const data = await readFile(new URL(`../src/assets/generic-illustrated/${item.file}`, import.meta.url));
    assert.equal(createHash('sha256').update(data).digest('hex'), item.sha256);
    assert.deepEqual(data.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(data.toString('ascii', 12, 16), 'IHDR');
    assert.equal(item.width, 256);
    assert.equal(item.height, 256);
    assert.equal(data.readUInt32BE(16), item.width);
    assert.equal(data.readUInt32BE(20), item.height);
    assert.equal(data[24], 8, '8-bit channels');
    assert.equal(data[25], 6, 'RGBA preserves the transparent background');
  }
});

test('source aliases share artwork while every distinct source retains its own illustration', () => {
  const bySource = new Map<string, string>();
  for (const item of Object.values(illustrations.assets)) {
    const previous = bySource.get(item.sourceFile);
    if (previous) assert.equal(item.file, previous, 'An identical source reuses its redraw');
    bySource.set(item.sourceFile, item.file);
  }
  assert.equal(new Set(bySource.values()).size, bySource.size, 'No distinct original replaced by a reused generic icon');
});

test('all supported generic references use explicit illustrations, including distinct fuzz and amps', () => {
  for (const equipment of REFERENCE_CATALOG) {
    if (equipment.id === 'boss-tu3') {
      assert.equal(genericArtwork(equipment), undefined);
      continue;
    }
    assert.equal(genericArtKey(equipment), GENERIC_ART_KEYS[equipment.id], equipment.id);
    assert.match(genericArtwork(equipment)!.file, /^[a-f0-9]+\.png$/);
    assert.equal(genericArtKey({ ...equipment, category: 'translated category' }), GENERIC_ART_KEYS[equipment.id]);
  }
  assert.notEqual(GENERIC_ART_KEYS['ehx-big-muff'], GENERIC_ART_KEYS['dunlop-fuzz-face']);
  assert.equal(GENERIC_ART_KEYS['ehx-small-clone'], 'block:Chorus');
  assert.notEqual(GENERIC_ART_KEYS['marshall-jcm800'], GENERIC_ART_KEYS['fender-twin-reverb']);
});

test('every supported generic category has a bundled illustration fallback', () => {
  const categories = new Set(REFERENCE_CATALOG.filter(item => item.id !== 'boss-tu3').map(item => item.category));
  for (const category of categories) {
    assert.ok(genericArtwork({ id: 'custom-reference', category, targets: [] }), category);
  }
  for (const [category, key] of Object.entries({
    'Réverbération': 'block:Eleven Reverb', Amplificateur: 'block:Amp', Baffle: 'block:Cab',
  })) {
    assert.equal(genericArtKey({ id: 'custom-reference', category, targets: [] }), key);
  }
});

test('generic category fallback never replaces HeadRush, Valeton or TONE3000 native artwork', () => {
  const reference = { id: 'custom-fuzz', category: 'Fuzz', targets: [] };
  assert.equal(genericArtKey(reference), 'block:Tri Fuzz');
  assert.equal(genericArtKey({ ...reference, id: 'reference:custom-fuzz' }), 'block:Tri Fuzz');
  for (const id of ['headrush:Tri Fuzz', 'valeton:2:1', 'tone3000:amp', 'tone-native:amp', 'reference:headrush:Tri Fuzz']) {
    assert.equal(genericArtwork({ ...reference, id }), undefined, id);
  }
  for (const target of ['headrush', 'valeton', 'tone3000']) {
    assert.equal(genericArtwork({ ...reference, targets: [target] }), undefined, target);
  }
  assert.equal(genericArtwork(undefined), undefined);
  assert.equal(genericArtwork({ ...reference, category: 'unsupported' }), undefined);
  assert.match(headrushArtwork({ id: 'headrush:Tri Fuzz' })!.file, /\.webp$/);
  assert.equal(headrushArtwork({ id: 'ehx-big-muff' }), undefined);
});
