import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import catalog from '../electron/valeton-catalog.json';
import manifest from '../src/assets/valeton-models/manifest.json';
import correspondence from '../src/valeton-art-catalog.json';
import { valetonArtwork, valetonModule } from '../src/valeton-art.js';
import { headrushArtKey } from '../src/headrush-art.js';
import { genericArtKey } from '../src/generic-art.js';

test('Valeton illustrations use exact native identities and documented manufacturer origins', () => {
  const seen = new Set<string>();
  let matched = 0;
  for (const [id, mapping] of Object.entries(correspondence.entries)) {
      const key = mapping.key;
      const artwork = manifest.assets[key as keyof typeof manifest.assets];
      assert.ok(artwork, key);
      assert.equal(artwork.kind, 'native-model', key);
      assert.equal(seen.has(id), false, id);
      seen.add(id);
      const model = catalog.models.find(model => id === `valeton:${model.module}:${model.uid}`);
      assert.ok(model, id);
      assert.equal(artwork.module, model.moduleName, key);
      assert.equal(mapping.modelName, model.name, key);
      assert.equal(mapping.origin, model.origin, key);
      assert.equal(artwork.modelName, model.name === 'Mess 2C+ 3' ? 'Mess2C+ 3' : model.name, key);
      assert.equal(valetonArtwork({ id })?.key, key);
      matched++;
  }
  assert.equal(matched, 195);
  assert.equal(new Set(Object.values(correspondence.entries).map(entry => entry.key)).size, 195);
});

test('Valeton images cannot replace generic or HeadRush artwork; unknown/NAM/user IR keep module fallback', () => {
  assert.equal(valetonArtwork({ id: 'headrush:Amp' }), undefined);
  assert.equal(valetonArtwork({ id: 'marshall-jcm800' }), undefined);
  assert.equal(valetonModule({ id: 'headrush:Amp' }), undefined);
  assert.equal(valetonArtwork({ id: 'valeton:4:99999999' }), undefined);
  assert.equal(valetonModule({ id: 'valeton:4:99999999' }), 4);
  for (let slot = 0; slot < 20; slot++) {
    assert.equal(valetonArtwork({ id: `valeton:3:${0x10000000 + slot}` }), undefined);
    assert.equal(valetonArtwork({ id: `valeton:6:${0x0a100000 + slot}` }), undefined);
  }
  assert.equal(headrushArtKey({ id: 'headrush:Amp' }, { Type: '82 Lead 800 100W' }), 'amp:82 Lead 800 100W');
  assert.equal(genericArtKey({ id: 'valeton:4:99999999', category: 'Amplificateur', targets: ['valeton'] }), undefined);
  assert.ok(genericArtKey({ id: 'marshall-jcm800', category: 'Amplificateur', targets: [] }));
});

test('Bundled Valeton crop files preserve their recorded hashes and PNG format', async () => {
  for (const [key, artwork] of Object.entries(manifest.assets)) {
    assert.match(artwork.file, /^[a-zA-Z0-9_-]+\.png$/, key);
    const bytes = await readFile(new URL(`../src/assets/valeton-models/${artwork.file}`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artwork.sha256, key);
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG', key);
    assert.ok(artwork.width > 0 && artwork.height > 0, key);
  }
});
