import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Rig, ToneResource } from '../src/domain.js';
import { headrushEquipment } from '../electron/headrush.js';
import { NamCalibrationService, backupNamLibrary, namSourceUrl } from '../electron/nam-calibration-service.js';

const equipment = headrushEquipment(), timestamp = '2026-10-27T08:00:00Z';
const bytes = Buffer.from(JSON.stringify({ metadata: { input_level_dbu: 18, loudness: -23 }, weights: [0.2] }));
const sha = createHash('sha256').update(bytes).digest('hex');
function resource(id = `local:${sha}`, local = true): ToneResource {
  return { id, name: 'NAM', description: '', url: '', kind: 'nam', revision: 0,
    ...(local ? { localFile: { sha256: sha, byteLength: bytes.length, fileName: 'Test.nam', format: 'nam' as const } } : {}),
    metadata: {}, retrievedAt: timestamp,
    bindings: [{ target: 'headrush', confirmed: true, fileName: 'Neural Amp Modeler/User/Test.nam' }] };
}
function rig(): Rig {
  const model = equipment.find(item => item.id === 'headrush:Neural Amp Modeler')!;
  return { id: 'rig', name: 'Existing NAM', description: '', notes: '', tags: [], kind: 'sound', revision: 2,
    createdAt: timestamp, updatedAt: timestamp, blocks: [{ id: 'nam', name: 'Capture', enabled: true,
      equipmentId: model.id, resourceId: `local:${sha}`,
      settings: { ...Object.fromEntries(model.parameters.map(p => [p.key, p.default])), Output: -3 } }] };
}
function memory(resources: ToneResource[], rigs: Rig[]) {
  const writes: string[] = [];
  return { resources, rigs, writes,
    listResources() { return structuredClone(this.resources); },
    listRigs() { return structuredClone(this.rigs); },
    saveResources(rows: ToneResource[]) {
      writes.push('resources');
      this.resources = this.resources.map(old => rows.find(row => row.id === old.id) ?? old);
      return rows;
    },
    saveRig(row: Rig) { writes.push('rig'); this.rigs = this.rigs.map(old => old.id === row.id ? row : old); return row; },
  };
}

test('existing local NAM is read before backup, native calibration changes once, manual edits survive refresh', async () => {
  const store = memory([resource()], [rig()]); let backups = 0, reads = 0;
  const service = new NamCalibrationService({ store, equipment,
    read: async () => { reads++; return bytes; }, backup: async () => { backups++; store.writes.push('backup'); } });
  const first = await service.run();
  assert.equal(first.resourcesUpdated, 1); assert.equal(first.rigsUpdated, 1); assert.equal(first.blocksUpdated, 1);
  assert.deepEqual(store.writes, ['backup', 'resources', 'rig']);
  assert.equal(store.rigs[0].blocks[0].settings.CalibrateInput, true);
  assert.equal(store.rigs[0].blocks[0].settings.Output, -3);
  const second = await service.run();
  assert.equal(second.resourcesUpdated, 0); assert.equal(second.rigsUpdated, 0); assert.equal(backups, 1);
  store.rigs[0].blocks[0].settings.CalibrateInput = false;
  const third = await service.run();
  assert.equal(third.rigsUpdated, 0); assert.equal(third.items[0].status, 'manual-preserved');
  assert.equal(store.rigs[0].blocks[0].settings.CalibrateInput, false); assert.equal(reads, 3);
});

test('author retrieval follows existing canonical URLs once per tone and never guesses by the model name', async () => {
  const a = resource('one', false), b = resource('two', false), c = resource('unlinked', false);
  a.metadata.sourceToneUrl = 'https://www.tone3000.com/tones/test-123';
  b.url = a.metadata.sourceToneUrl as string;
  c.metadata.sourceToneUrl = 'https://example.com/tones/test-123';
  const store = memory([a, b, c], []); let requests = 0;
  const service = new NamCalibrationService({ store, equipment, read: async () => bytes, backup: async () => undefined,
    author: async url => { requests++; assert.equal(url, b.url); return { description: 'All captures calibrated to 18 dBu.', url }; } });
  await service.run(); assert.equal(requests, 0);
  const result = await service.run(true);
  assert.equal(requests, 1); assert.equal(result.resourcesScanned, 3); assert.equal(result.resourcesUpdated, 2);
  assert.equal(namSourceUrl(c), undefined);
  assert.equal((store.resources[0].metadata.namCalibration as { sha256?: string }).sha256, undefined);
});

test('unreadable local bytes cannot lend stale stored evidence to the rig', async () => {
  const store = memory([resource()], [rig()]);
  const first = new NamCalibrationService({ store, equipment, read: async () => bytes, backup: async () => undefined });
  await first.run(); delete store.rigs[0].blocks[0].namCalibration; store.rigs[0].blocks[0].settings.CalibrateInput = false;
  const broken = new NamCalibrationService({ store, equipment, read: async () => { throw new Error('changed'); }, backup: async () => { assert.fail('No write expected'); } });
  const result = await broken.run();
  assert.equal(result.rigsUpdated, 0); assert.equal(result.resourcesUpdated, 0);
  assert.equal(store.rigs[0].blocks[0].settings.CalibrateInput, false); assert.ok(result.warnings.length);
});

test('backup refusal prevents all metadata and rig writes; concurrent checks share one operation', async () => {
  const store = memory([resource()], [rig()]); let reads = 0;
  const service = new NamCalibrationService({ store, equipment, read: async () => { reads++; return bytes; },
    backup: async () => { throw new Error('Backup refused'); } });
  const one = service.run(), two = service.run(); assert.equal(one, two);
  await assert.rejects(one, /Backup refused/); assert.equal(reads, 1); assert.deepEqual(store.writes, []);
  assert.match(service.status()!.warnings.at(-1)!, /interrompue/);
});

test('an open draft and metadata-only download maintenance never stale the saved rig revision', async () => {
  const store = memory([resource()], [rig()]);
  const service = new NamCalibrationService({ store, equipment, read: async () => bytes, backup: async () => undefined });
  const draft = await service.run(false, { excludeRigIds: ['rig'] });
  assert.equal(draft.resourcesUpdated, 1); assert.equal(draft.rigsUpdated, 0);
  assert.equal(store.rigs[0].revision, 2); assert.equal(store.rigs[0].blocks[0].settings.CalibrateInput, false);
  const imported = await service.run(false, { applyRigs: false });
  assert.equal(imported.rigsUpdated, 0); assert.equal(store.rigs[0].revision, 2);
  const applied = await service.run(); assert.equal(applied.rigsUpdated, 1);
});

test('rollback snapshot preserves exact old bytes and detects a tampered prior backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nam-backup-'));
  try {
    const path = join(dir, 'library.sqlite'); await writeFile(path, 'old library'); await backupNamLibrary(path);
    const backup = (await readdir(dir)).find(name => name.includes('before-nam-calibration'))!;
    assert.equal((await readFile(join(dir, backup))).toString(), 'old library');
    await backupNamLibrary(path);
    await writeFile(join(dir, backup), 'tampered');
    await assert.rejects(backupNamLibrary(path), /Sauvegarde NAM différente/);
    assert.equal((await readFile(path)).toString(), 'old library');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
