import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { auditValetonFiles, isValetonAuditComplete, recoverValetonUploadSources } from '../electron/resource-audit-valeton.js';
import type { ResourceAuditCandidate } from '../electron/resource-audit-input.js';
import type { ValetonBleInventory } from '../src/domain.js';

function inventory(): ValetonBleInventory {
  return { device: { id: 'test-device', name: 'GP-150' }, observedAt: '2026-10-27T00:00:00Z',
    presets: Array.from({ length: 200 }, (_, slot) => ({ slot, name: 'Preset', empty: false })),
    nams: Array.from({ length: 101 }, (_, slot) => ({ slot, name: 'Same name', empty: ![0, 1, 2, 21].includes(slot) })),
    irs: Array.from({ length: 20 }, (_, slot) => ({ slot, name: 'Same name', empty: slot > 1 })),
    snaptones: Array.from({ length: 101 }, (_, slot) => ({ slot, name: 'Snap', empty: false })) };
}

test('GP-150 audit validates complete tables and preserves duplicate names in separate namespaces', () => {
  const source = inventory(), before = structuredClone(source), files = auditValetonFiles(source);
  assert.deepEqual(files.map(file => file.location), ['NAM:1', 'NAM:2', 'IR:1', 'IR:2']);
  assert.equal(files.every(file => file.verification === 'name-index' && file.sha256 === undefined), true);
  assert.deepEqual(source, before);
  assert.throws(() => auditValetonFiles({ ...source, irs: source.irs.slice(1) }), /incomplet/);
  source.nams[1].invalidName = true;
  assert.equal(auditValetonFiles(source).some(file => file.location === 'NAM:1'), false);
});

test('unreadable occupied NAM/IR slots make an audit incomplete without inferring absence', () => {
  const source = inventory(), before = structuredClone(source);
  assert.equal(isValetonAuditComplete(source), true);
  assert.deepEqual(source, before);
  for (const [table, slot] of [['nams', 1], ['nams', 20], ['irs', 0], ['irs', 19]] as const) {
    const unreadable = inventory(); unreadable[table][slot] = { slot, name: 'Unreadable', empty: false, invalidName: true };
    assert.equal(isValetonAuditComplete(unreadable), false);
  }
  const blank = inventory(); blank.nams[1] = { slot: 1, name: ' ', empty: false };
  assert.equal(isValetonAuditComplete(blank), false, 'Native validation marks occupied blank labels invalid');
  const unrelated = inventory();
  unrelated.nams[0].invalidName = true; unrelated.nams[21].invalidName = true;
  unrelated.snaptones[1].invalidName = true;
  assert.equal(isValetonAuditComplete(unrelated), true, 'Only the qualified NAM 1–20 and IR 0–19 namespaces count');
  assert.throws(() => isValetonAuditComplete({ ...source, irs: source.irs.slice(1) }), /incomplet/);
});

const previewId = '12345678-1234-1234-1234-123456789abc';
const uploadName = 'resource-upload-20261024T191258328874Z-12345678-1234-1234-1234-123456789abc';
async function fixture(root: string, format: 'nam' | 'wav' | 'namb' = 'nam') {
  const run = join(root, uploadName), preview = join(root, `resource-preview-${previewId}`);
  await mkdir(run); await mkdir(preview);
  const bytes = Buffer.from('{"architecture":"WaveNet"}'), sha = createHash('sha256').update(bytes).digest('hex');
  const kind = format === 'wav' ? 'ir' : 'nam';
  const plan = { schema: 'rigstudio.gp150.resource-preview.v1', nativePreviewId: previewId, kind, slot: 8, name: 'Same name', address: 'test-device',
    source: { name: `C:\\Old Folder\\Original.${format}`, kind, format, byteLength: bytes.length, sha256: sha } };
  const report = { schema: 'rigstudio.gp150.resource-upload.v1', previewId, kind, slot: 8, name: plan.name, address: plan.address,
    sourceSha256: sha, ok: true, uploaded: true, verified: true, verificationLevel: 'name',
    backupPath: 'C:/Never/read/this', reportPath: 'C:/Never/read/this/either' };
  await writeFile(join(preview, 'plan.json'), JSON.stringify(plan));
  await writeFile(join(run, 'report.json'), JSON.stringify(report));
  await writeFile(join(run, 'source.bin'), bytes);
  return { run, preview, bytes, sha, plan, report };
}

test('actual v1 upload schema recovers exact original using validated previewId, never a reported absolute path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audit-gp150-'));
  try {
    const stored = await fixture(root), accepted: ResourceAuditCandidate[] = [];
    const output = await recoverValetonUploadSources(root, async candidate => { accepted.push(candidate); });
    assert.deepEqual(output, { scanned: 1, warnings: [] });
    assert.equal(accepted[0].fileName, 'Original.nam'); assert.equal(accepted[0].format, 'nam');
    assert.deepEqual(accepted[0].bytes, stored.bytes);
    assert.equal(accepted[0].target, 'disk');
    const history = accepted[0].metadata!.auditUploadHistory as Record<string, unknown>;
    assert.equal(history.sourceSha256, stored.sha); assert.equal(history.remoteContentVerified, false);
    assert.equal(history.reportPath, join(stored.run, 'report.json'));
    assert.equal(history.uploadedAt, '2026-10-24T19:12:58.328Z');
    assert.equal('bindings' in accepted[0], false);
    // A later device deletion must not erase a useful local original or recreate an association.
    const deleted = join(root, 'resource-delete-20261025T000000Z-test'); await mkdir(deleted);
    await writeFile(join(deleted, 'report.json'), JSON.stringify({ kind: 'nam', slot: 8, deleted: true }));
    assert.equal((await recoverValetonUploadSources(root, async () => undefined)).scanned, 1);
    assert.deepEqual(await readFile(join(stored.run, 'source.bin')), stored.bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corruption and mismatched or traversing preview identities cannot contribute a source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audit-gp150-'));
  try {
    const stored = await fixture(root); let accepted = 0;
    await writeFile(join(stored.run, 'source.bin'), Buffer.from('corrupt'));
    let output = await recoverValetonUploadSources(root, async () => { accepted++; });
    assert.equal(output.warnings.length, 1); assert.equal(accepted, 0);
    await writeFile(join(stored.run, 'source.bin'), stored.bytes);
    await writeFile(join(stored.run, 'report.json'), JSON.stringify({ ...stored.report, previewId: '../outside' }));
    output = await recoverValetonUploadSources(root, async () => { accepted++; });
    assert.equal(output.warnings.length, 1); assert.equal(accepted, 0);
    await writeFile(join(stored.run, 'report.json'), JSON.stringify({ ...stored.report, sourceSha256: 'a'.repeat(64) }));
    output = await recoverValetonUploadSources(root, async () => { accepted++; });
    assert.equal(output.warnings.length, 1); assert.equal(accepted, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('NAMB and SnapTone histories cannot be recovered as NAM originals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audit-gp150-'));
  try {
    const stored = await fixture(root, 'namb'); let accepted = 0;
    assert.deepEqual(await recoverValetonUploadSources(root, async () => { accepted++; }), { scanned: 0, warnings: [] });
    await writeFile(join(stored.run, 'report.json'), JSON.stringify({ ...stored.report, kind: 'snaptone' }));
    assert.deepEqual(await recoverValetonUploadSources(root, async () => { accepted++; }), { scanned: 0, warnings: [] });
    assert.equal(accepted, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('symlinked originals are rejected before acceptance', async context => {
  const root = await mkdtemp(join(tmpdir(), 'audit-gp150-'));
  try {
    const stored = await fixture(root), outside = join(root, 'outside.nam');
    await writeFile(outside, stored.bytes); await rm(join(stored.run, 'source.bin'));
    try { await symlink(outside, join(stored.run, 'source.bin'), 'file'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') { context.skip('Symlink privilege unavailable'); return; } throw error; }
    let accepted = 0;
    const result = await recoverValetonUploadSources(root, async () => { accepted++; });
    assert.equal(accepted, 0); assert.equal(result.warnings.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
