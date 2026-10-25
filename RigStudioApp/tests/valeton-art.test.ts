import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import catalog from '../electron/valeton-catalog.json';
import manifest from '../src/assets/valeton-models/manifest.json';
import correspondence from '../src/valeton-art-catalog.json';
import { valetonArtwork, valetonModule } from '../src/valeton-art.js';
import { headrushArtKey } from '../src/headrush-art.js';
import { genericArtKey } from '../src/generic-art.js';

/** Decode bundled RGBA8 PNGs independently of the Electron importer. */
function rgbaPixels(bytes: Buffer): { width: number; height: number; pixels: Buffer } {
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  assert.equal(bytes[24], 8);
  assert.equal(bytes[25], 6, 'Actual alpha channel, not an opaque screenshot crop');
  assert.equal(bytes[28], 0, 'Non-interlaced native source');
  const chunks: Buffer[] = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * 4, pixels = Buffer.alloc(stride * height);
  const paeth = (left: number, up: number, diagonal: number): number => {
    const prediction = left + up - diagonal;
    const a = Math.abs(prediction - left), b = Math.abs(prediction - up);
    const c = Math.abs(prediction - diagonal);
    return a <= b && a <= c ? left : b <= c ? up : diagonal;
  };
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)];
    assert.ok(filter <= 4);
    for (let column = 0; column < stride; column++) {
      const index = row * stride + column;
      const left = column >= 4 ? pixels[index - 4] : 0;
      const up = row ? pixels[index - stride] : 0;
      const diagonal = row && column >= 4 ? pixels[index - stride - 4] : 0;
      const prediction = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, diagonal)][filter];
      pixels[index] = raw[row * (stride + 1) + column + 1] + prediction;
    }
  }
  return { width, height, pixels };
}

test('every displayed Valeton model uses unchanged native artwork with a real transparent background', async () => {
  const assets: Readonly<Record<string, {
    file: string; sourceKind?: string; sourceSha256: string; sha256: string;
    width: number; height: number;
  }>> = manifest.assets;
  const keys = new Set(Object.values(correspondence.entries).map(entry => entry.key));
  assert.equal(keys.size, 195);
  for (const key of keys) {
    const asset = assets[key];
    assert.equal(asset.sourceKind, 'valeton-suite-native-png', key);
    assert.equal(asset.sourceSha256, asset.sha256, `Original source bytes retained: ${key}`);
    const bytes = await readFile(new URL(`../src/assets/valeton-models/${asset.file}`, import.meta.url));
    const { width, height, pixels } = rgbaPixels(bytes);
    assert.equal(width, asset.width, key);
    assert.equal(height, asset.height, key);
    const corners = [0, width - 1, (height - 1) * width, width * height - 1];
    for (const corner of corners) assert.equal(pixels[corner * 4 + 3], 0, `Clear corner: ${key}`);
    let clear = 0, visible = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] === 0) clear++;
      if (pixels[index] > 128) visible++;
    }
    assert.ok(clear > width * height * 0.1, `Background removed: ${key}`);
    assert.ok(visible > width * height * 0.05, `Equipment remains visible: ${key}`);
  }
});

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
