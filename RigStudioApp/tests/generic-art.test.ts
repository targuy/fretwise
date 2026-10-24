import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { GENERIC_ART_KEYS, genericArtKey, genericArtwork } from '../src/generic-art.js';
import { headrushArtwork } from '../src/headrush-art.js';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import originals from '../src/assets/headrush/manifest.json';
import cartoons from '../src/assets/generic-cartoon/manifest.json';

test('every cartoon copy preserves its exact source and has no external image dependency', async () => {
  assert.deepEqual(Object.keys(cartoons.assets), Object.keys(originals.assets));
  assert.equal(cartoons.style, 'cartoon-flat-v2');
  for (const key of Object.keys(cartoons.assets) as (keyof typeof cartoons.assets)[]) {
    const item = cartoons.assets[key], original = originals.assets[key];
    assert.equal(item.sourceSha256, original.sha256);
    assert.equal(item.sourceFile, original.file);
    const data = await readFile(new URL(`../src/assets/generic-cartoon/${item.file}`, import.meta.url));
    assert.equal(createHash('sha256').update(data).digest('hex'), item.sha256);
    const svg = data.toString('utf8');
    assert.match(svg, /filter="url\(#cartoon\)"/);
    assert.doesNotMatch(svg, /<feBlend|<linearGradient|<radialGradient/);
    assert.ok(item.palette.length >= 2 && item.palette.length <= 3, 'Only solid enclosure, ink and optional faceplate colors');
    assert.doesNotMatch(svg, /<script|<foreignObject|href="(?:https?:|file:)/i);
    const source = /href="data:image\/webp;base64,([A-Za-z0-9+/=]+)"/.exec(svg);
    assert.ok(source, key);
    assert.equal(createHash('sha256').update(Buffer.from(source[1], 'base64')).digest('hex'), original.sha256);
  }
});

test('all supported generic references use explicit cartoon copies, including distinct fuzz and amps', () => {
  for (const equipment of REFERENCE_CATALOG) {
    if (equipment.id === 'boss-tu3') {
      assert.equal(genericArtwork(equipment), undefined);
      continue;
    }
    assert.equal(genericArtKey(equipment), GENERIC_ART_KEYS[equipment.id], equipment.id);
    assert.match(genericArtwork(equipment)!.file, /^[a-f0-9]+\.svg$/);
    assert.equal(genericArtKey({ ...equipment, category: 'translated category' }), GENERIC_ART_KEYS[equipment.id]);
  }
  assert.notEqual(GENERIC_ART_KEYS['ehx-big-muff'], GENERIC_ART_KEYS['dunlop-fuzz-face']);
  assert.equal(GENERIC_ART_KEYS['ehx-small-clone'], 'block:Chorus');
  assert.notEqual(GENERIC_ART_KEYS['marshall-jcm800'], GENERIC_ART_KEYS['fender-twin-reverb']);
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
