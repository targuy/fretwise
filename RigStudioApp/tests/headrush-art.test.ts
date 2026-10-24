import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import catalog from '../electron/headrush-catalog.json';
import manifest from '../src/assets/headrush/manifest.json';
import { headrushArtKey, headrushArtwork } from '../src/headrush-art.js';

test('HeadRush original artwork covers every native block and amp/cab model selector', () => {
  assert.equal(catalog.blocks.length, 275);
  for (const model of catalog.blocks) {
    const equipment = { id: `headrush:${model.module}` };
    const base = model.module.replace(/ 2$/, '');
    assert.equal(headrushArtKey(equipment), `block:${base}`, model.module);
    assert.ok(headrushArtwork(equipment), model.module);
    for (const parameter of model.params) {
      if (!['Amp', 'ReValver Amp', 'Cab', 'ReValver Cab'].includes(base)) continue;
      if (!['Type', 'CabType'].includes(parameter.name) || !('options' in parameter)) continue;
      for (const option of parameter.options ?? []) {
        const expected = `${parameter.name === 'CabType' ? 'cab' : 'amp'}:${option}`;
        assert.equal(headrushArtKey(equipment, { [parameter.name]: option }), expected);
        assert.ok(headrushArtwork(equipment, { [parameter.name]: option }), expected);
      }
    }
  }
});

test('HeadRush bundled originals match provenance hashes and WebP signatures', async () => {
  assert.equal(manifest.author, 'HeadRush');
  assert.equal(Object.keys(manifest.assets).length, 322);
  for (const [key, asset] of Object.entries(manifest.assets)) {
    assert.match(asset.file, /^[a-f0-9]+\.webp$/);
    assert.ok(asset.sourcePath.startsWith('/files/Evil/Web/Blocks/img/'), key);
    const data = await readFile(new URL(`../src/assets/headrush/${asset.file}`, import.meta.url));
    assert.equal(data.byteLength, asset.bytes, key);
    assert.equal(createHash('sha256').update(data).digest('hex'), asset.sha256, key);
    assert.equal(data.subarray(0, 4).toString(), 'RIFF', key);
    assert.equal(data.subarray(8, 12).toString(), 'WEBP', key);
  }
});

test('HeadRush native identity selects real fuzz and model artwork without translated-name guesses', () => {
  assert.equal(headrushArtKey({ id: 'headrush:Tri Fuzz' }), 'block:Tri Fuzz');
  assert.equal(headrushArtKey({ id: 'headrush:Tri Fuzz 2' }), 'block:Tri Fuzz');
  assert.equal(headrushArtKey({ id: 'headrush:Amp' }, { Type: '82 Lead 800 100W' }), 'amp:82 Lead 800 100W');
  assert.equal(headrushArtKey({ id: 'headrush:Amp 2' }, { Type: '82 Lead 800 100W' }), 'amp:82 Lead 800 100W');
  for (const id of ['headrush:Unknown', 'reference:Tri Fuzz', 'valeton:2:1', 'headrush:Tri Fuzz 22']) {
    assert.equal(headrushArtKey({ id }), undefined);
    assert.equal(headrushArtwork({ id }), undefined);
  }
  assert.equal(headrushArtKey(undefined), undefined);
});
