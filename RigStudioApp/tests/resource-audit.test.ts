import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../electron/store.js';
import { ResourceFileVault } from '../electron/resource-files.js';
import { ResourceLibraryAudit } from '../electron/resource-audit.js';
import type { ToneResource } from '../src/domain.js';
import type { ResourceAuditCandidate } from '../electron/resource-audit-input.js';

const bytes = Buffer.from(JSON.stringify({ architecture: 'test', metadata: { gear_type: 'amp' }, weights: [0.1] }));
const sha = createHash('sha256').update(bytes).digest('hex');
const candidate = (name = 'One.nam'): ResourceAuditCandidate => ({ target: 'disk', location: `source/${name}`, fileName: name, format: 'nam', bytes });
async function fixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'resource-audit-test-')), store = new Store(join(dir, 'library.sqlite'), []);
  await store.initialize(); const vault = new ResourceFileVault(join(dir, 'files'));
  t.after(async () => { store.close(); assert.ok(dir.startsWith(join(tmpdir(), 'resource-audit-test-'))); await rm(dir, { recursive: true, force: true }); });
  return { dir, store, vault };
}
function missing(): ToneResource {
  return { id: `local:${sha}`, name: 'Old', description: 'Manual description', url: '', kind: 'nam', role: 'amp',
    localFile: { sha256: sha, byteLength: bytes.length, fileName: 'Original.nam', format: 'nam' }, metadata: { source: 'local-file' },
    bindings: [], retrievedAt: '2026-10-27T08:00:00Z', revision: 0 };
}

test('actual Store retains one SHA-addressed file and one canonical row for renamed duplicate inputs', async t => {
  const f = await fixture(t); let backups = 0;
  const audit = new ResourceLibraryAudit({ ...f, backup: async () => { backups++; }, scan: async accept => {
    await accept(candidate()); await accept(candidate('Renamed.nam')); return { scanned: 2, warnings: [] };
  } });
  const report = await audit.run();
  assert.equal(report.uniqueFiles, 1); assert.equal(report.importedFiles, 1); assert.equal(report.duplicateFiles, 1);
  assert.equal(f.store.listResources().length, 1); assert.deepEqual(await readdir(f.vault.directory), [`${sha}.nam`]);
  assert.equal(report.entries[0].locations.length, 2); assert.equal(backups, 1);
});

test('unmatched native indexes create valid name-only records, not false local content', async t => {
  const f = await fixture(t);
  const audit = new ResourceLibraryAudit({ ...f, backup: async () => undefined, scan: async () => ({ scanned: 0, warnings: [] }),
    headrush: async () => ({ complete: true, warnings: [], files: [{ target: 'headrush', kind: 'ir', name: 'Plate.wav',
      location: 'Reverbs/HeadRush/Plate.wav', role: 'reverb', observedAt: new Date().toISOString(), verification: 'name-index' }] }) });
  const report = await audit.run(), record = f.store.listResources()[0];
  assert.match(record.id, /^studio:headrush:/); assert.equal(record.localFile, undefined);
  assert.equal(record.metadata.irRole, 'reverb'); assert.equal(report.entries[0].local, 'missing');
  assert.equal(report.entries[0].locations[0].verification, 'name-index');
});

test('missing managed pointer remains visible, and incomplete/offline indexes never erase confirmed presence', async t => {
  const f = await fixture(t), record = missing();
  record.bindings = [{ target: 'headrush', confirmed: true, fileName: 'Neural Amp Modeler/User/Original.nam' }];
  f.store.saveResource(record);
  const base = { ...f, backup: async () => undefined, scan: async () => ({ scanned: 0, warnings: [] }) };
  const offline = await new ResourceLibraryAudit(base).run();
  assert.equal(offline.entries[0].local, 'missing'); assert.equal(offline.targets.find(row => row.target === 'disk')?.state, 'partial');
  assert.equal(f.store.listResources()[0].bindings[0].confirmed, true);
  await new ResourceLibraryAudit({ ...base, headrush: async () => ({ files: [], complete: false, warnings: [] }) }).run();
  assert.equal(f.store.listResources()[0].bindings[0].confirmed, true);
  await new ResourceLibraryAudit({ ...base, headrush: async () => ({ files: [], complete: true, warnings: [] }) }).run();
  assert.equal(f.store.listResources()[0].bindings[0].confirmed, false);
});

test('canonical row wins over bookmark alias, and all same-SHA records refresh without losing manual descriptions', async t => {
  const f = await fixture(t), canonical = missing();
  const alias: ToneResource = { ...canonical, id: 'tone3000:42', url: 'https://www.tone3000.com/tones/42', name: 'Alias',
    metadata: { resourceAudit: { local: 'missing' } } };
  f.store.saveResources([alias, canonical]);
  const audit = new ResourceLibraryAudit({ ...f, backup: async () => undefined, scan: async accept => { await accept(candidate()); return { scanned: 1, warnings: [] }; } });
  const report = await audit.run(); assert.equal(report.entries[0].resourceId, `local:${sha}`);
  for (const resource of f.store.listResources()) {
    assert.equal((resource.metadata.resourceAudit as { local: string }).local, 'present');
    assert.equal(resource.description, 'Manual description');
  }
  assert.equal(report.importedFiles, 1);
});

test('changed TONE3000 bytes are retained as a variant without replacing the missing exact-file reference', async t => {
  const f = await fixture(t), old = missing(); old.metadata.sourceToneUrl = 'https://www.tone3000.com/tones/42'; f.store.saveResource(old);
  const fresh = Buffer.from(JSON.stringify({ architecture: 'test', weights: [0.9] }));
  const audit = new ResourceLibraryAudit({ ...f, backup: async () => undefined, scan: async () => ({ scanned: 0, warnings: [] }),
    recover: async () => ({ exactSelection: false, message: 'New variant', candidate: { ...candidate('New.nam'), bytes: fresh } }) });
  const report = await audit.run();
  assert.equal(f.store.listResources().find(row => row.id === old.id)!.localFile!.sha256, sha);
  assert.equal(report.uniqueFiles, 1); assert.ok(report.entries.some(row => row.sha256 === sha && row.local === 'unverified'));
});

test('audit resource transaction supports more than the interactive 2000-item limit atomically', async t => {
  const f = await fixture(t);
  const rows = Array.from({ length: 2001 }, (_, index) => ({ ...missing(), id: `tone3000:${index + 1}`, url: `https://www.tone3000.com/tones/${index + 1}` }));
  assert.throws(() => f.store.saveResources(rows), /Lot de ressources invalide/);
  assert.equal(f.store.listResources().length, 0);
  f.store.saveResourceAudit(rows); assert.equal(f.store.listResources().length, 2001);
});

test('absent and unreachable device observations stay visible next to a verified local copy', async t => {
  const f = await fixture(t), record = missing();
  record.bindings = [{ target: 'headrush', confirmed: true, fileName: 'Neural Amp Modeler/User/Original.nam' }];
  f.store.saveResource(record);
  const base = { ...f, backup: async () => undefined, scan: async (accept: (value: ResourceAuditCandidate) => Promise<void>) => {
    await accept(candidate()); return { scanned: 1, warnings: [] };
  } };
  const offline = await new ResourceLibraryAudit(base).run();
  assert.equal(offline.entries[0].locations.find(row => row.target === 'headrush')?.presence, 'unreachable');
  const complete = await new ResourceLibraryAudit({ ...base, headrush: async () => ({ files: [], complete: true, warnings: [] }) }).run();
  assert.equal(complete.entries[0].locations.find(row => row.target === 'headrush')?.presence, 'missing');
  assert.equal(complete.entries[0].local, 'present');
});

test('missing software preset clears its claim but offline check preserves it', async t => {
  const f = await fixture(t), record = missing();
  record.bindings = [{ target: 'tone3000', confirmed: true, fileName: 'Original.t3kpreset' }];
  f.store.saveResource(record);
  const base = { ...f, backup: async () => undefined, scan: async () => ({ scanned: 0, warnings: [] }) };
  await new ResourceLibraryAudit({ ...base, checkSoftware: async () => ({ location: '/preset', presence: 'unreachable' }) }).run();
  assert.equal(f.store.listResources()[0].bindings[0].confirmed, true);
  const report = await new ResourceLibraryAudit({ ...base, checkSoftware: async () => ({ location: '/preset', presence: 'missing' }) }).run();
  assert.equal(f.store.listResources()[0].bindings[0].confirmed, false);
  assert.ok(report.entries.some(row => row.locations.some(location => location.target === 'tone3000' && location.presence === 'missing')));
});
