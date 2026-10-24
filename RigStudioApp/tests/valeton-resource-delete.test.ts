import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ValetonBluetooth, type ValetonBleAction } from '../electron/valeton-bluetooth.js';
import { ValetonResourceUploads, valetonDeletionUpdates } from '../electron/valeton-resource-upload.js';
import { Store } from '../electron/store.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { newRig, type Rig, type ToneResource } from '../src/domain.js';

const address = 'AA:BB:CC:DD:EE:FF', bytes = Buffer.from('original resource bytes');
const digest = createHash('sha256').update(bytes).digest('hex');
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-resource-delete-')), path = join(directory, 'Original.nam');
  writeFileSync(path, bytes);
  let now = Date.parse('2026-10-24T21:00:00.000Z'), resources: ToneResource[] = [], rigs: Rig[] = [];
  const calls: { action: ValetonBleAction; payload: Record<string, unknown> }[] = [];
  const state = { name: 'JCM800', kind: 'nam', slot: 8, backup: true, allowed: true, occupied: true,
    dependencies: [] as { slot: number; name: string; enabled: boolean }[], preview: {} as Record<string, unknown>, result: {} as Record<string, unknown>,
    failure: '', pause: undefined as Promise<void> | undefined };
  const request = async (action: ValetonBleAction, payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    calls.push({ action, payload });
    const source = { name: payload.sourceName ?? payload.backupSourceName, kind: payload.sourceFormat === 'wav' ? 'ir' : 'nam',
      sha256: digest, byteLength: bytes.length, preparedSha256: 'a'.repeat(64), warnings: [] };
    if (action === 'gp150.resource.inspect') return { source };
    if (action === 'gp150.resource.delete.preview') {
      if (state.pause) await state.pause;
      return { nativePreviewId: randomUUID(), nativePlanSha256: 'c'.repeat(64), expiresAt: new Date(now + 600_000).toISOString(),
        device: { id: address, name: 'GP-150', firmware: '1.1.1' }, kind: payload.kind, slot: payload.slot, name: state.name,
        occupied: state.occupied, allowed: state.allowed, backupAvailable: state.backup || payload.backupConfirmed === true,
        backupKind: payload.backupConfirmed ? 'user-supplied-original' : 'previous-rigstudio-upload',
        backupSha256: 'a'.repeat(64), backupSource: payload.backupConfirmed ? source : null, backupRestoreName: 'OLDNAME',
        dependentPresets: state.dependencies, presetsScanned: 200, verificationLevel: 'empty-slot', warnings: [], ...state.preview };
    }
    if (action === 'gp150.resource.delete.apply') {
      if (state.pause) await state.pause;
      if (state.failure === 'throw') throw new Error('Lost deletion reply');
      if (state.failure === 'preflight') return { preflightFailed: true, writeStarted: false, message: 'No device mutation.' };
      return { mode: 'delete', address, kind: state.kind, slot: state.slot, name: state.name, backupSha256: 'a'.repeat(64),
        ok: true, deleted: true, verified: true, verificationLevel: 'empty-slot', restored: false, recoveryRequired: false,
        reportPath: join(directory, 'evidence', 'delete-report.json'), backupPath: join(directory, 'evidence', 'backup'),
        message: 'Empty slot read back.', warnings: [], ...state.result };
    }
    if (action === 'gp150.scan') return { devices: [] };
    throw new Error(`Unexpected ${action}`);
  };
  const bluetooth = new ValetonBluetooth({ request, evidenceDirectory: join(directory, 'evidence'), template: Buffer.alloc(1128), donors: () => [], resources: () => resources });
  const service = new ValetonResourceUploads({ bluetooth, directory: join(directory, 'vault'), resources: () => resources, rigs: () => rigs, now: () => now });
  const preview = () => service.deletePreview({ address, kind: state.kind, slot: state.slot });
  return { directory, path, calls, state, bluetooth, service, preview, rigs: (value: Rig[]) => { rigs = value; },
    resources: (value: ToneResource[]) => { resources = value; }, clock: (value: number) => { now = value; },
    close: () => rmSync(directory, { recursive: true, force: true }) };
}
const apply = (f: ReturnType<typeof fixture>, id: string, acknowledgementUsed = false) =>
  f.service.deleteApply({ previewId: id, confirmed: true, acknowledgementUsed });

test('deletion preview reads only; exact private token deletes once and cannot authorize upload', async () => {
  const f = fixture();
  try {
    const preview = await f.preview();
    assert.deepEqual(f.calls.map(call => call.action), ['gp150.resource.delete.preview']);
    assert.equal(preview.name, 'JCM800'); assert.equal(preview.verificationLevel, 'empty-slot');
    assert.equal((await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: true })).result.writeStarted, false);
    const outcome = await apply(f, preview.id);
    assert.equal(outcome.result.ok, true); assert.equal(outcome.result.deleted, true); assert.deepEqual(outcome.deletedTarget, { address, kind: 'nam', slot: 8 });
    assert.equal(f.calls.at(-1)?.payload.nativePlanSha256, 'c'.repeat(64));
    assert.notEqual(f.calls.at(-1)?.payload.nativePreviewId, preview.id);
    assert.equal((await apply(f, preview.id)).result.writeStarted, false);
    assert.equal(f.calls.filter(call => call.action === 'gp150.resource.delete.apply').length, 1);
  } finally { f.close(); }
});

test('empty, unavailable backup, missing hash, wrong destination and incomplete dependency scan cannot authorize deletion', async () => {
  for (const change of [{ occupied: false }, { backupAvailable: false }, { backupSha256: undefined }, { kind: 'ir' }, { slot: 9 },
    { device: { id: '00:11:22:33:44:55', name: 'Other' } }, { presetsScanned: 199 }, { verificationLevel: 'name' }]) {
    const f = fixture();
    try { f.state.preview = change; await assert.rejects(() => f.preview()); assert.equal(f.calls.some(call => call.action.endsWith('.apply')), false); }
    finally { f.close(); }
  }
  const f = fixture();
  try {
    f.state.backup = false; f.state.allowed = false;
    const preview = await f.preview(); assert.equal(preview.allowed, false);
    assert.equal((await apply(f, preview.id)).result.preflightFailed, true);
  } finally { f.close(); }
});

test('deletion uses separate display-slot namespaces and rejects sentinel or nonqualified slots before native calls', async () => {
  const f = fixture();
  try {
    for (const kind of ['nam', 'ir', 'snaptone'] as const) {
      const maximum = kind === 'snaptone' ? 100 : 20;
      for (const slot of [1, maximum]) {
        f.state.kind = kind; f.state.slot = slot;
        const preview = await f.preview(); assert.equal(preview.slot, slot); assert.equal(preview.displaySlot, slot);
      }
      const before = f.calls.length;
      for (const slot of [0, -1, maximum + 1, '1', 1.5]) await assert.rejects(() => f.service.deletePreview({ address, kind, slot }));
      assert.equal(f.calls.length, before);
    }
    const before = f.calls.length;
    await assert.rejects(() => f.service.deletePreview({ address, kind: 'unknown', slot: 1 }));
    assert.equal(f.calls.length, before);
  } finally { f.close(); }
});

test('original file must be attested, immutable and matching kind; corrupt remote name stays occupied and compares raw receipt', async () => {
  const f = fixture();
  try {
    const picked = await f.service.pick(f.path), input = { address, kind: 'nam', slot: 8, backupFileId: picked.fileId };
    await assert.rejects(() => f.service.deletePreview(input), /confirmez/);
    f.state.name = '\ufffd\u0007BAD';
    const preview = await f.service.deletePreview({ ...input, backupOriginalConfirmed: true });
    assert.equal(preview.name, 'Nom illisible'); assert.equal(preview.occupied, true); assert.equal(preview.backupRestoreName, 'OLDNAME');
    assert.equal(preview.backupSource?.sha256, digest); assert.equal(preview.backupProvenance, 'user-supplied-original');
    const path = String(f.calls.at(-1)?.payload.backupSourcePath); assert.notEqual(path, f.path); assert.deepEqual(readFileSync(path), bytes);
    const outcome = await apply(f, preview.id); assert.equal(outcome.result.deleted, true); assert.equal(outcome.result.sourcePath, path);
    await assert.rejects(() => f.service.deletePreview({ ...input, kind: 'ir', backupOriginalConfirmed: true }), /même type/);
    f.state.preview.backupSource = undefined;
    await assert.rejects(() => f.service.deletePreview({ ...input, backupOriginalConfirmed: true }), /original absent/);
  } finally { f.close(); }
});

test('native bypassed references and saved disabled library blocks require acknowledgement', async () => {
  const f = fixture();
  try {
    f.state.dependencies = [{ slot: 42, name: 'Bypass', enabled: false }];
    const native = await f.preview(); assert.equal((await apply(f, native.id)).result.writeStarted, false);
    assert.equal((await apply(f, native.id, true)).result.ok, true);
    f.state.dependencies = [];
    const rig = newRig(); rig.blocks = [{ id: randomUUID(), equipmentId: `valeton:3:${0x10000007}`, name: 'NAM8', enabled: false, settings: {} }];
    f.rigs([rig]); const local = await f.preview(); assert.equal(local.dependentLibraryRigs?.[0].enabled, false);
    assert.equal((await apply(f, local.id)).result.writeStarted, false);
    assert.equal((await apply(f, local.id, true)).result.ok, true);
  } finally { f.close(); }
});

test('stale library, expiry, changed original and missing confirmation stop before write', async () => {
  for (const fault of ['library', 'expiry', 'original', 'confirmation']) {
    const f = fixture();
    try {
      const picked = await f.service.pick(f.path);
      const preview = await f.service.deletePreview({ address, kind: 'nam', slot: 8, backupFileId: picked.fileId, backupOriginalConfirmed: true });
      if (fault === 'library') f.rigs([newRig()]);
      if (fault === 'expiry') f.clock(Date.parse(preview.expiresAt) + 1);
      if (fault === 'original') writeFileSync(String(f.calls.at(-1)?.payload.backupSourcePath), 'changed');
      const outcome = await f.service.deleteApply({ previewId: preview.id, confirmed: fault !== 'confirmation', acknowledgementUsed: true });
      assert.equal(outcome.result.writeStarted, false); assert.equal(f.calls.some(call => call.action.endsWith('.apply')), false);
    } finally { f.close(); }
  }
});

test('deletion shares shutdown/BLE locks; lost reply prevents all later writes without retry', async () => {
  const f = fixture();
  try {
    const preview = await f.preview(); let release!: () => void;
    f.state.pause = new Promise(resolve => { release = resolve; });
    const deleting = apply(f, preview.id);
    while (!f.bluetooth.isWriting()) await new Promise(resolve => setTimeout(resolve, 1));
    await assert.rejects(() => f.bluetooth.scan(), /déjà en cours/);
    f.state.failure = 'throw'; release(); await assert.rejects(() => deleting, /Lost deletion reply/);
    assert.equal(f.bluetooth.isWriting(), false); assert.throws(() => f.bluetooth.testRig(address, 199, newRig(), true), /incertain/);
    f.state.pause = undefined; const another = await f.preview();
    await assert.rejects(() => apply(f, another.id), /incertain/);
    assert.equal(f.calls.filter(call => call.action.endsWith('.apply')).length, 1);
  } finally { f.close(); }
});

test('native preflight and verified rollback release guard; invalid receipt and unknown failure retain it', async () => {
  for (const mode of ['preflight', 'rollback']) {
    const f = fixture();
    try {
      const first = await f.preview();
      if (mode === 'preflight') f.state.failure = mode;
      else f.state.result = { ok: false, deleted: false, verified: false, verificationLevel: 'none', restored: true };
      const result = await apply(f, first.id); assert.equal(result.result.deleted, false);
      assert.equal(result.deletedTarget, undefined);
      f.state.failure = ''; f.state.result = {};
      assert.equal((await apply(f, (await f.preview()).id)).result.ok, true);
    } finally { f.close(); }
  }
  for (const changed of [{ mode: 'upload' }, { name: 'Other' }, { backupSha256: 'b'.repeat(64) }, { restored: true },
    { reportPath: join(tmpdir(), 'outside.json') }, { kind: 'ir' }, { verificationLevel: 'binary' }]) {
    const f = fixture();
    try {
      const preview = await f.preview(); f.state.result = changed;
      await assert.rejects(() => apply(f, preview.id));
      assert.throws(() => f.bluetooth.testRig(address, 199, newRig(), true), /incertain/);
    } finally { f.close(); }
  }
});

test('successful empty read with failed report publication preserves proof and retains recovery guard', async () => {
  const f = fixture();
  try {
    const preview = await f.preview();
    f.state.result = { ok: false, recoveryRequired: true, pendingPath: join(f.directory, 'evidence', 'pending.json') };
    const outcome = await apply(f, preview.id);
    assert.equal(outcome.result.deleted, true); assert.equal(outcome.result.verified, true); assert.equal(outcome.result.ok, false);
    assert.equal(outcome.deletedTarget?.slot, 8); assert.ok(outcome.result.backupPath); assert.ok(outcome.result.pendingPath);
    assert.throws(() => f.bluetooth.testRig(address, 199, newRig(), true), /incertain/);
  } finally { f.close(); }
});

test('library edit during retained-original validation stops at second preflight before deletion', async () => {
  const f = fixture();
  try {
    const picked = await f.service.pick(f.path);
    const preview = await f.service.deletePreview({ address, kind: 'nam', slot: 8, backupFileId: picked.fileId, backupOriginalConfirmed: true });
    const internal = f.service as unknown as { verifyFile: (...args: unknown[]) => Promise<void> }, verify = internal.verifyFile.bind(f.service);
    internal.verifyFile = async (...args) => { await verify(...args); f.rigs([newRig()]); };
    assert.equal((await apply(f, preview.id)).result.writeStarted, false);
    assert.equal(f.calls.some(call => call.action.endsWith('.apply')), false);
  } finally { f.close(); }
});

test('confirmed deletion persists only targeted installation removal while retaining rigs, files, metadata and other devices', async () => {
  const f = fixture(), store = new Store(join(f.directory, 'library.sqlite'), REFERENCE_CATALOG);
  try {
    await store.initialize();
    const identity = 'delete-fixture', id = `studio:valeton:${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
    const resource: ToneResource = { id, url: '', name: 'JCM800 source', kind: 'nam', role: 'amp_cab', aiEnabled: true,
      description: 'User qualified capture', metadata: { source: 'studio-valeton-inventory', identity,
        valetonUpload: { sourcePath: f.path, sourceSha256: digest }, userNotes: 'Keep this description' }, retrievedAt: '2026-10-24T21:00:00Z', revision: 0,
      bindings: [{ target: 'valeton', slot: 8, fileName: 'JCM800', confirmed: true }, { target: 'headrush', fileName: 'JCM800.nam', confirmed: true }] };
    const other = { ...structuredClone(resource), id: `studio:valeton:${createHash('sha256').update('other').digest('hex').slice(0, 32)}`, metadata: { ...resource.metadata, identity: 'other' },
      bindings: [{ target: 'valeton' as const, slot: 9, confirmed: true }] };
    store.saveResources([resource, other]);
    const model = REFERENCE_CATALOG.find(item => item.category.toLowerCase().includes('amp'))!;
    const rig = newRig(); rig.blocks = [{ id: randomUUID(), equipmentId: model.id, name: 'Capture', enabled: false, settings: {}, resourceId: id }];
    const savedRig = store.saveRig(rig), before = store.listResources(), originalBefore = structuredClone(before);
    const updates = valetonDeletionUpdates(before, { kind: 'nam', slot: 8 }, '2026-10-24T21:01:00Z');
    assert.deepEqual(before, originalBefore); assert.equal(updates.length, 1);
    store.saveResources(updates);
    const after = store.listResources().find(row => row.id === id)!;
    assert.equal(after.bindings.find(row => row.target === 'valeton')?.confirmed, false);
    assert.deepEqual(after.bindings.find(row => row.target === 'headrush'), resource.bindings[1]);
    assert.equal(after.description, resource.description); assert.equal(after.role, 'amp_cab'); assert.equal(after.aiEnabled, true);
    assert.deepEqual(after.metadata.valetonUpload, resource.metadata.valetonUpload); assert.equal(after.metadata.userNotes, resource.metadata.userNotes);
    assert.deepEqual(store.listRigs(), [savedRig]); assert.deepEqual(readFileSync(f.path), bytes);
    assert.equal(store.listResources().find(row => row.id === other.id)?.bindings[0].confirmed, true);
  } finally { store.close(); f.close(); }
});
