import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ValetonBluetooth, type ValetonBleAction } from '../electron/valeton-bluetooth.js';
import { ValetonResourceUploads } from '../electron/valeton-resource-upload.js';
import { newRig, type Rig, type ToneResource } from '../src/domain.js';
import { validateResource } from '../electron/store.js';

const address = 'AA:BB:CC:DD:EE:FF', original = Buffer.from('immutable chosen resource bytes');
const digest = createHash('sha256').update(original).digest('hex');
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-resource-upload-')), path = join(directory, 'Example.clo');
  writeFileSync(path, original);
  const calls: { action: ValetonBleAction; payload: Record<string, unknown> }[] = [];
  let now = Date.parse('2026-10-24T21:00:00.000Z'), resources: ToneResource[] = [], rigs: Rig[] = [];
  let prepared = { slot: 51, name: 'TESTCAP', kind: 'snaptone' };
  const state = { occupied: false, backupAvailable: true, allowed: true, dependencies: [] as { slot: number; name: string; enabled: boolean }[],
    failure: '', failLibraryAfterUpload: false, libraryFailed: false, overridePreview: {} as Record<string, unknown>, overrideResult: {} as Record<string, unknown>, pause: undefined as Promise<void> | undefined };
  const request = async (action: ValetonBleAction, payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    calls.push({ action, payload });
    const format = payload.sourceFormat, kind = format === 'wav' ? 'ir' : format === 'nam' || format === 'namb' ? 'nam' : 'snaptone';
    const source = { name: payload.sourceName, kind, byteLength: original.length, sha256: digest, preparedSha256: 'a'.repeat(64), conversion: { profile: 'snaptone-clo' }, warnings: [] };
    if (action === 'gp150.resource.inspect') return { source };
    if (action === 'gp150.resource.preview') {
      if (state.pause) await state.pause;
      prepared = { slot: Number(payload.slot), name: String(payload.name), kind };
      return { nativePreviewId: randomUUID(), nativePlanSha256: 'c'.repeat(64), expiresAt: new Date(now + 600_000).toISOString(), source,
        device: { id: address, name: 'GP-150', firmware: '1.1.1' }, slot: payload.slot, displaySlot: payload.slot, name: payload.name,
        occupied: state.occupied, occupiedName: state.occupied ? 'Previous' : '', backupAvailable: state.backupAvailable || payload.backupConfirmed === true,
        ...(payload.backupConfirmed === true ? { backupSource: { ...source, name: payload.backupSourceName }, backupKind: 'user-supplied-original' } : {}),
        dependentPresets: state.dependencies, allowed: state.allowed, verificationLevel: 'name', warnings: [], presetsScanned: 200, ...state.overridePreview };
    }
    if (action === 'gp150.resource.apply') {
      if (state.pause) await state.pause;
      if (state.failure === 'throw') throw new Error('Lost response');
      if (state.failure === 'preflight') return { preflightFailed: true, writeStarted: false, message: 'Device changed before writing.' };
      if (state.failLibraryAfterUpload) state.libraryFailed = true;
      return { ok: true, uploaded: true, verified: true, verificationLevel: 'name', contentVerified: false, restored: false,
        address, ...prepared, sourceSha256: digest, preparedSha256: 'a'.repeat(64),
        recoveryRequired: false, message: 'Slot name read back; binary content not read.', reportPath: join(directory, 'evidence', 'receipt.json'),
        warnings: [], ...state.overrideResult };
    }
    if (action === 'gp150.scan') return { devices: [] };
    throw new Error(`Unexpected ${action}`);
  };
  const bluetooth = new ValetonBluetooth({ request, evidenceDirectory: join(directory, 'evidence'), template: Buffer.alloc(1128), donors: () => [], resources: () => resources });
  const service = new ValetonResourceUploads({ bluetooth, directory: join(directory, 'vault'), resources: () => {
    if (state.libraryFailed) throw new Error('Database unavailable'); return resources;
  }, rigs: () => rigs, now: () => now });
  const preview = async (slot = 51, name = 'TESTCAP') => {
    const picked = await service.pick(path);
    return service.preview({ fileId: picked.fileId, address, slot, name });
  };
  return { directory, path, calls, state, service, bluetooth, preview, resources: (next: ToneResource[]) => { resources = next; },
    rigs: (next: Rig[]) => { rigs = next; }, clock: (next: number) => { now = next; }, close: () => rmSync(directory, { recursive: true, force: true }) };
}

test('file picker retains immutable original; preview reads only and exact token uploads once with honest verification', async () => {
  const f = fixture();
  try {
    const preview = await f.preview();
    assert.equal(preview.verificationLevel, 'ack-name-slot'); assert.equal(preview.allowed, true);
    assert.deepEqual(f.calls.map(call => call.action), ['gp150.resource.inspect', 'gp150.resource.preview']);
    const copied = String(f.calls[0].payload.sourcePath);
    assert.notEqual(copied, f.path); assert.equal(readFileSync(copied).equals(original), true);
    const result = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(result.result.ok, true); assert.equal(result.result.verificationLevel, 'ack-name-slot'); assert.equal(result.result.contentVerified, false);
    assert.equal(f.calls.at(-1)?.payload.address, address); assert.equal(Object.hasOwn(f.calls.at(-1)!.payload, 'sourcePath'), false);
    assert.equal(f.calls.at(-1)?.payload.nativePlanSha256, 'c'.repeat(64));
    assert.equal(result.association?.slot, 51); assert.equal(result.association?.resource.kind, 'snaptone');
    assert.equal(result.association?.resource.role, 'unknown'); assert.equal(result.association?.resource.aiEnabled, false);
    assert.doesNotThrow(() => validateResource(result.association!.resource));
    const replay = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(replay.result.writeStarted, false); assert.equal(f.calls.filter(call => call.action === 'gp150.resource.apply').length, 1);
  } finally { f.close(); }
});

test('observed fifteen-character NAM name is preserved and longer names reject before preview', async () => {
  const f = fixture();
  try {
    const path = join(f.directory, 'Marshall Jcm800.nam'); writeFileSync(path, original);
    const picked = await f.service.pick(path);
    const preview = await f.service.preview({ fileId: picked.fileId, address, slot: 8, name: 'Marshall Jcm800' });
    assert.equal(preview.name, 'Marshall Jcm800');
    const before = f.calls.length;
    await assert.rejects(f.service.preview({ fileId: picked.fileId, address, slot: 8, name: 'Marshall Jcm800XX' }));
    assert.equal(f.calls.length, before);
  } finally { f.close(); }
});

test('occupied unbacked slot is blocked even if malformed native preview says allowed', async () => {
  const f = fixture();
  try {
    f.state.occupied = true; f.state.backupAvailable = false;
    const preview = await f.preview(); assert.equal(preview.allowed, false);
    const result = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: true });
    assert.equal(result.result.writeStarted, false); assert.equal(f.calls.some(call => call.action === 'gp150.resource.apply'), false);
  } finally { f.close(); }
});

test('user-supplied original requires explicit original confirmation and binds immutable backup to preview', async () => {
  const f = fixture();
  try {
    f.state.occupied = true; f.state.backupAvailable = false;
    const picked = await f.service.pick(f.path), oldPath = join(f.directory, 'Original.clo'); writeFileSync(oldPath, original);
    const backup = await f.service.pick(oldPath), input = { fileId: picked.fileId, address, slot: 2, name: 'NEWCAP', backupFileId: backup.fileId };
    await assert.rejects(() => f.service.preview(input), /confirmez/);
    const preview = await f.service.preview({ ...input, backupOriginalConfirmed: true });
    assert.equal(preview.allowed, true); assert.equal(preview.backupSource?.fileName, 'Original.clo');
    assert.equal(preview.backupProvenance, 'user-supplied-original');
    const sent = f.calls.at(-1)!.payload;
    assert.equal(sent.backupConfirmed, true); assert.equal(sent.backupSourceSha256, digest);
    assert.notEqual(sent.backupSourcePath, oldPath); assert.equal(readFileSync(String(sent.backupSourcePath)).equals(original), true);
    assert.equal((await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false })).result.writeStarted, false);
    assert.equal((await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: true })).result.ok, true);
  } finally { f.close(); }
});

test('wrong-kind backup or missing backup source evidence never allows occupied upload', async () => {
  const f = fixture();
  try {
    f.state.occupied = true; const picked = await f.service.pick(f.path);
    const wrongPath = join(f.directory, 'Wrong.wav'); writeFileSync(wrongPath, original);
    const wrong = await f.service.pick(wrongPath);
    await assert.rejects(() => f.service.preview({ fileId: picked.fileId, address, slot: 2, name: 'NEW', backupFileId: wrong.fileId, backupOriginalConfirmed: true }), /même type/);
    f.state.overridePreview = { backupSource: undefined };
    await assert.rejects(() => f.service.preview({ fileId: picked.fileId, address, slot: 2, name: 'NEW', backupFileId: picked.fileId, backupOriginalConfirmed: true }), /original absent/);
  } finally { f.close(); }
});

test('unused original on empty slot may return null; corrupted occupied name stays visibly unknown with exact restore name', async () => {
  const f = fixture();
  try {
    const picked = await f.service.pick(f.path);
    const input = { fileId: picked.fileId, address, slot: 51, name: 'NEW', backupFileId: picked.fileId, backupOriginalConfirmed: true };
    f.state.overridePreview = { backupSource: null, backupKind: 'empty-slot', backupRestoreName: null };
    const empty = await f.service.preview(input);
    assert.equal(empty.allowed, true); assert.equal(empty.backupSource, undefined); assert.equal(empty.backupRestoreName, undefined);
    f.state.occupied = true;
    f.state.overridePreview = { occupiedName: undefined, replacedName: '\ufffd\u00078\ufffd\u0003\u0001@\u0010@\u0010\u0002', backupRestoreName: 'OLDNAME' };
    const repaired = await f.service.preview(input);
    assert.equal(repaired.allowed, true); assert.equal(repaired.occupiedName, 'Nom illisible'); assert.equal(repaired.occupied, true);
    assert.equal(repaired.backupRestoreName, 'OLDNAME'); assert.equal(repaired.backupProvenance, 'user-supplied-original');
    assert.equal((await f.service.apply({ previewId: repaired.id, confirmed: true, acknowledgementOccupied: false })).result.writeStarted, false);
    f.state.overridePreview.backupRestoreName = 'BAD/NAME';
    await assert.rejects(() => f.service.preview(input), /Nom de ressource/);
  } finally { f.close(); }
});

test('empty referenced slot requires explicit acknowledgement including bypassed native and saved local rigs', async () => {
  const f = fixture();
  try {
    f.state.dependencies = [{ slot: 42, name: 'Bypassed', enabled: false }];
    const preview = await f.preview();
    const missing = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(missing.result.writeStarted, false);
    const result = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: true });
    assert.equal(result.result.ok, true);
    const local = newRig(); local.blocks = [{ id: randomUUID(), equipmentId: `valeton:3:${0x10000007}`, name: 'NAM8', enabled: false, settings: {} }];
    f.rigs([local]); const path = join(f.directory, 'JCM800.nam'); writeFileSync(path, original);
    const picked = await f.service.pick(path), localPreview = await f.service.preview({ fileId: picked.fileId, address, slot: 8, name: 'JCM800' });
    assert.equal(localPreview.dependentLibraryRigs?.[0].enabled, false); assert.equal(localPreview.dependentLibraryRigs?.[0].id, local.id);
  } finally { f.close(); }
});

test('stale library revision, changed immutable bytes, expired token and missing confirmation never dispatch writes', async () => {
  for (const fault of ['library', 'file', 'time', 'confirmation']) {
    const f = fixture();
    try {
      const preview = await f.preview();
      if (fault === 'library') f.rigs([newRig()]);
      if (fault === 'file') writeFileSync(String(f.calls[0].payload.sourcePath), Buffer.from('tampered'));
      if (fault === 'time') f.clock(Date.parse(preview.expiresAt) + 1);
      const result = await f.service.apply({ previewId: preview.id, confirmed: fault !== 'confirmation', acknowledgementOccupied: true });
      assert.equal(result.result.preflightFailed, true); assert.equal(result.result.writeStarted, false);
      assert.equal(f.calls.some(call => call.action === 'gp150.resource.apply'), false);
    } finally { f.close(); }
  }
});

test('wrong destination, incomplete dependency scan and wrong source hash invalidate preview', async () => {
  for (const change of [{ slot: 52 }, { presetsScanned: 199 }, { device: { id: '00:11:22:33:44:55', name: 'Other' } },
    { source: { name: 'Example.clo', kind: 'snaptone', byteLength: original.length, sha256: 'b'.repeat(64) } }]) {
    const f = fixture();
    try { f.state.overridePreview = change; await assert.rejects(() => f.preview(), /incomplet|différent|correspond/); }
    finally { f.close(); }
  }
});

test('all formats accepted only through native inspection, invalid name or slot rejects before native preview', async () => {
  const f = fixture();
  try {
    for (const format of ['nam', 'namb', 'wav', 'clo', 'vtsi']) {
      const path = join(f.directory, `Example.${format}`); writeFileSync(path, original);
      const picked = await f.service.pick(path);
      assert.equal(picked.source.format, format);
      await assert.rejects(() => f.service.preview({ fileId: picked.fileId, address, slot: 0, name: 'VALID' }), /emplacement/);
      await assert.rejects(() => f.service.preview({ fileId: picked.fileId, address, slot: 1, name: ' leading' }), /ASCII/);
      await assert.rejects(() => f.service.preview({ fileId: picked.fileId, address, slot: 1, name: '../BAD' }), /ASCII/);
    }
    assert.equal(f.calls.every(call => call.action === 'gp150.resource.inspect'), true);
  } finally { f.close(); }
});

test('resource writes share shutdown latch, exclusive BLE lock and persistent-uncertainty guard with presets', async () => {
  const f = fixture();
  try {
    const preview = await f.preview(); let release!: () => void;
    f.state.pause = new Promise(resolve => { release = resolve; });
    const applying = f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    while (!f.bluetooth.isWriting()) await new Promise(resolve => setTimeout(resolve, 1));
    await assert.rejects(() => f.bluetooth.scan(), /déjà en cours/);
    f.state.failure = 'throw'; release();
    await assert.rejects(() => applying, /Lost response/); assert.equal(f.bluetooth.isWriting(), false);
    assert.throws(() => f.bluetooth.testRig(address, 199, newRig(), true), /incertain/);
    f.state.pause = undefined; f.state.failure = '';
    const another = await f.preview();
    await assert.rejects(() => f.service.apply({ previewId: another.id, confirmed: true, acknowledgementOccupied: false }), /incertain/);
  } finally { f.close(); }
});

test('trusted native preflight failure releases write guard; malformed success or escaped evidence retains it', async () => {
  const f = fixture();
  try {
    const preview = await f.preview(); f.state.failure = 'preflight';
    const result = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(result.result.writeStarted, false);
    f.state.failure = ''; const another = await f.preview();
    assert.equal((await f.service.apply({ previewId: another.id, confirmed: true, acknowledgementOccupied: false })).result.ok, true);
  } finally { f.close(); }
  for (const corruption of [{ contentVerified: true }, { reportPath: join(tmpdir(), 'outside-evidence.json') }]) {
    const bad = fixture();
    try {
      const preview = await bad.preview(); bad.state.overrideResult = corruption;
      await assert.rejects(() => bad.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false }), /incohérent|preuve/);
      assert.throws(() => bad.bluetooth.testRig(address, 199, newRig(), true), /incertain/);
    } finally { bad.close(); }
  }
});

test('receipt finalization failure keeps uploaded result and immutable source but retains recovery block', async () => {
  const f = fixture();
  try {
    const preview = await f.preview(); f.state.overrideResult = { ok: false, recoveryRequired: true, pendingPath: join(f.directory, 'evidence', 'pending.json') };
    const outcome = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(outcome.result.uploaded, true); assert.equal(outcome.result.verified, true); assert.equal(outcome.result.ok, false);
    assert.equal(readFileSync(outcome.result.sourcePath!).equals(original), true);
    assert.throws(() => f.bluetooth.testRig(address, 199, newRig(), true), /incertain/);
  } finally { f.close(); }
});

test('local edits racing file validation stop before native write, and unavailable library cannot erase completed upload receipt', async () => {
  const f = fixture();
  try {
    const preview = await f.preview();
    const exposed = f.service as unknown as { verifyFile: (...args: unknown[]) => Promise<void> };
    const originalVerify = exposed.verifyFile.bind(f.service);
    exposed.verifyFile = async (...args) => { await originalVerify(...args); f.rigs([newRig()]); };
    const outcome = await f.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(outcome.result.writeStarted, false); assert.equal(f.calls.some(call => call.action === 'gp150.resource.apply'), false);
  } finally { f.close(); }
  const failedLibrary = fixture();
  try {
    const preview = await failedLibrary.preview(); failedLibrary.state.failLibraryAfterUpload = true;
    const outcome = await failedLibrary.service.apply({ previewId: preview.id, confirmed: true, acknowledgementOccupied: false });
    assert.equal(outcome.result.ok, true); assert.equal(outcome.result.uploaded, true); assert.equal(outcome.association, undefined);
    assert.match(outcome.result.warnings!.join(' '), /fiche locale/);
  } finally { failedLibrary.close(); }
});
