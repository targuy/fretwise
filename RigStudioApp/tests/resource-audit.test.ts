import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../electron/store.js';
import { ResourceFileVault } from '../electron/resource-files.js';
import { ResourceLibraryAudit } from '../electron/resource-audit.js';
import type { Equipment, ToneResource } from '../src/domain.js';
import type { ResourceAuditCandidate } from '../electron/resource-audit-input.js';

const bytes = Buffer.from(JSON.stringify({ architecture: 'test', metadata: { gear_type: 'amp' }, weights: [0.1] }));
const sha = createHash('sha256').update(bytes).digest('hex');
const candidate = (name = 'One.nam'): ResourceAuditCandidate => ({ target: 'disk', location: `source/${name}`, fileName: name, format: 'nam', bytes });
async function fixture(t: test.TestContext, equipment: Equipment[] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'resource-audit-test-')), store = new Store(join(dir, 'library.sqlite'), equipment);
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
    await accept(candidate()); assert.equal(audit.status()?.uniqueFiles, 1, 'Progress is updated before scan completes');
    await accept(candidate('Renamed.nam')); return { scanned: 2, warnings: [] };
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
  const saved = f.store.listResources().find(row => row.id === old.id)!;
  assert.equal(saved.localFile!.sha256, sha);
  assert.equal((saved.metadata.resourceAudit as { recoveryMessage: string }).recoveryMessage, 'New variant');
  assert.equal(report.uniqueFiles, 1); assert.ok(report.entries.some(row => row.sha256 === sha && row.local === 'unverified'));
  assert.ok(report.entries.find(row => row.sha256 === sha)!.warnings.includes('New variant'));
});

test('exact recovery retains its message and source locations while saved rig documents remain unchanged', async t => {
  const equipment: Equipment[] = [{ id: 'nam-player', name: 'NAM', manufacturer: 'Test', category: 'Amplificateur',
    targets: ['headrush'], description: 'Test NAM player', parameters: [] }];
  const f = await fixture(t, equipment), old = missing();
  old.metadata = { ...old.metadata, sourceToneUrl: 'https://www.tone3000.com/tones/42', manualFact: 'Keep' };
  f.store.saveResource(old);
  const now = new Date().toISOString();
  f.store.saveRig({ id: 'preserved-rig', name: 'Saved rig', description: 'Keep', kind: 'sound', tags: [], notes: 'Original',
    createdAt: now, updatedAt: now, revision: 0,
    blocks: [{ id: 'nam-block', equipmentId: 'nam-player', name: 'NAM', enabled: true, settings: {}, resourceId: old.id }] });
  const before = JSON.stringify(f.store.listRigs());
  const audit = new ResourceLibraryAudit({ ...f, backup: async () => undefined,
    scan: async () => ({ scanned: 0, warnings: [] }),
    recover: async () => ({ exactSelection: true, message: 'Exact source restored', candidate: candidate('Restored.nam') }) });
  const report = await audit.run(), saved = f.store.listResources().find(row => row.id === old.id)!;
  const status = saved.metadata.resourceAudit as { recoveryMessage: string; locations: unknown[]; local: string };
  assert.equal(status.recoveryMessage, 'Exact source restored'); assert.equal(status.local, 'present');
  assert.equal(status.locations.length, 1); assert.equal(saved.metadata.manualFact, 'Keep');
  assert.ok(report.entries[0].warnings.includes('Exact source restored'));
  assert.equal(report.targets.find(target => target.target === 'tone3000')!.files, 0,
    'An API recovery does not establish plugin installation');
  assert.equal(JSON.stringify(f.store.listRigs()), before);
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

test('software counts include final present preset observations and exclude missing or unreachable ones', async t => {
  const f = await fixture(t);
  const resources: ToneResource[] = ['Present', 'Missing', 'Offline'].map((name, index) => ({
    id: `tone3000:${index + 1}`, url: `https://www.tone3000.com/tones/${index + 1}`, name,
    description: '', kind: 'nam', metadata: {}, retrievedAt: new Date().toISOString(),
    bindings: [{ target: 'tone3000', confirmed: true, fileName: `${name}.t3kpreset` }], revision: 0,
  }));
  f.store.saveResources(resources);
  const report = await new ResourceLibraryAudit({ ...f, backup: async () => undefined,
    scan: async accept => { await accept({ ...candidate(), target: 'reaper' }); return { scanned: 1, warnings: [] }; },
    checkSoftware: async resource => ({ location: `presets/${resource.name}.t3kpreset`,
      presence: resource.name === 'Present' ? 'present' : resource.name === 'Missing' ? 'missing' : 'unreachable' }),
  }).run();
  assert.equal(report.targets.find(target => target.target === 'tone3000')!.files, 1);
  assert.equal(report.targets.find(target => target.target === 'reaper')!.files, 1);
});

test('a rejected WAV retains a source-specific diagnostic without accepting incomplete final padding', async t => {
  const f = await fixture(t), wave = Buffer.alloc(47);
  wave.write('RIFF'); wave.writeUInt32LE(39, 4); wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22); wave.writeUInt32LE(48000, 24); wave.writeUInt32LE(144000, 28);
  wave.writeUInt16LE(3, 32); wave.writeUInt16LE(24, 34); wave.write('data', 36); wave.writeUInt32LE(3, 40);
  const location = 'sources/Cab24.wav';
  const report = await new ResourceLibraryAudit({ ...f, backup: async () => undefined, scan: async accept => {
    await accept({ target: 'disk', location, fileName: 'Cab24.wav', format: 'wav', bytes: wave });
    return { scanned: 1, warnings: [] };
  } }).run();
  assert.equal(report.uniqueFiles, 0); assert.equal(f.store.listResources().length, 0);
  assert.ok(report.warnings.includes(`${location} : fichier NAM/IR refusé (format ou intégrité).`));
});

test('an API WAV rejected by the vault never retains or reports a successful recovery message', async t => {
  const f = await fixture(t), previousSha = 'e'.repeat(64);
  const original: ToneResource = { ...missing(), id: `local:${previousSha}`, kind: 'ir', role: 'cab',
    localFile: { sha256: previousSha, byteLength: 64, fileName: 'Original.wav', format: 'wav' },
    metadata: { sourceToneUrl: 'https://www.tone3000.com/tones/42' } };
  f.store.saveResource(original);
  // This RIFF/WAVE prefix passes the network downloader's format gate, but has no fmt/data chunks.
  const invalidWave = Buffer.alloc(12); invalidWave.write('RIFF'); invalidWave.writeUInt32LE(4, 4); invalidWave.write('WAVE', 8);
  const success = 'Fichier TONE3000 récupéré depuis le modèle identifié ; installation sur les appareils non modifiée.';
  const report = await new ResourceLibraryAudit({ ...f, backup: async () => undefined,
    scan: async () => ({ scanned: 0, warnings: [] }), recover: async () => ({ exactSelection: true,
      message: success, candidate: { target: 'disk', location: 'https://www.tone3000.com/tones/42#model=3',
        fileName: 'Downloaded.wav', format: 'wav', bytes: invalidWave } }),
  }).run();
  const saved = f.store.listResources().find(row => row.id === original.id)!;
  const status = saved.metadata.resourceAudit as { local: string; recoveryMessage: string };
  assert.equal(report.uniqueFiles, 0); assert.equal(report.importedFiles, 0); assert.equal(status.local, 'missing');
  assert.equal(status.recoveryMessage, 'Un fichier candidat a été refusé : format, taille ou intégrité à vérifier.');
  assert.ok(report.entries.some(row => row.warnings.includes(status.recoveryMessage)));
  assert.ok(!JSON.stringify(report).includes(success));
  assert.equal(saved.localFile!.sha256, previousSha);
});
