import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, newRig } from '../src/domain.js';
import { genericArtwork, GENERIC_ART_CHOICES } from '../src/generic-art.js';
import { Store, validateRig } from '../electron/store.js';

test('explicit illustration persists after SQLite reopen without changing sound settings', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-art-'));
  const equipment = REFERENCE_CATALOG.find(item => item.id === 'marshall-jcm800')!;
  const rig = newRig();
  rig.blocks = [{...makeBlock(equipment), genericArtKey: 'amp:67 Black Duo'}];
  const before = {...rig.blocks[0].settings};
  const store = new Store(join(directory, 'library.sqlite'), REFERENCE_CATALOG);
  let reopened: Store | undefined;
  try {
    await store.initialize(); store.saveRig(rig); store.close();
    reopened = new Store(join(directory, 'library.sqlite'), REFERENCE_CATALOG);
    await reopened.initialize();
    const loaded = reopened.listRigs()[0].blocks[0];
    assert.equal(loaded.genericArtKey, 'amp:67 Black Duo');
    assert.equal(loaded.equipmentId, equipment.id);
    assert.deepEqual(loaded.settings, before);
    assert.equal(genericArtwork(equipment, loaded.genericArtKey)?.key, loaded.genericArtKey);
    assert.throws(() => validateRig({...rig, blocks: [{...loaded, genericArtKey: '../../other.png'}]}, REFERENCE_CATALOG, []), /Illustration/);
  } finally { store.close(); reopened?.close(); rmSync(directory, {recursive: true, force: true}); }
});

test('visual overrides cannot replace native device artwork or models', () => {
  const reference = REFERENCE_CATALOG[0];
  for (const prefix of ['headrush', 'valeton', 'tone3000']) {
    const equipment = {...reference, id: `${prefix}:fixture`, targets: [prefix]};
    const rig = newRig();
    rig.blocks = [{...makeBlock(equipment), genericArtKey: 'block:Tri Fuzz'}];
    assert.equal(validateRig(rig, [equipment], []).blocks[0].genericArtKey, undefined);
    assert.equal(genericArtwork(equipment, 'block:Tri Fuzz'), undefined);
  }
  assert.ok(GENERIC_ART_CHOICES.some(item => item.key === 'block:Tri Fuzz'));
});
