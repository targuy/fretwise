import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { ValetonBluetooth, type ValetonBleAction } from '../electron/valeton-bluetooth.js';
import { crc16, decodeValetonPrst, validatePrst } from '../electron/devices.js';
import { newRig } from '../src/domain.js';

const address = 'AA:BB:CC:DD:EE:FF';
const directory = resolve('artifacts/gp150-bluetooth-test');
function fixture(slot = 0): Buffer {
  const data = Buffer.alloc(1128);
  for (const [position, value] of [[0,0x3011],[2,1124],[8,0x3010],[10,1112],[12,0x1500],
    [16,0xffff],[18,12],[32,0x3020],[34,80],[116,0x3030],[118,828],[948,0x3050],[950,12],
    [964,0x3060],[966,112],[1080,0x3070],[1082,4],[1088,0x3080],[1090,36]]) data.writeUInt16LE(value, position);
  data.writeUInt16LE(slot, 4); data.write('SOURCE', 44, 'ascii');
  for (let module = 0; module < 12; module++) {
    data[120 + module] = module; data.writeUInt32LE(0x06000003, 132 + 68 * module + 4);
  }
  const start = 132 + 68 * 2;
  data.writeUInt16LE(1, start); data.writeUInt32LE(0x03000000, start + 4);
  data.writeFloatLE(40, start + 8); data.writeFloatLE(70, start + 12); data.writeFloatLE(50, start + 16);
  data.writeUInt32LE(1 << 2, 1092); data[1118] = 47;
  const covered = Buffer.from(data.subarray(12, 1124)); covered.fill(0, 2, 4);
  data.writeUInt16BE(crc16(covered), 14); return validatePrst(data);
}
function service(request: (action: ValetonBleAction, payload: Record<string, unknown>) => Promise<Record<string, unknown>>): ValetonBluetooth {
  return new ValetonBluetooth({ request, evidenceDirectory: directory, template: fixture(), donors: () => [], resources: () => [] });
}
const report = (verified = true, restored = true) => ({ ok: verified && restored, verified, restored,
  backupPath: join(directory, 'session', 'original.prst'), reportPath: join(directory, 'session', 'report.json') });

test('GP150 unreadable resource names retain escaped evidence and occupied slot without breaking healthy tables', async () => {
  const corrupted = '\ufffd\u00078\ufffd\u0003\u0001@\u0010@\u0010\u0002';
  const result = await service(async () => ({ device: { id: address, name: 'GP-150', firmware: '1.1.1' },
    presets: [{ slot: 0, name: 'New GEN.' }], nams: [{ slot: 8, name: 'Marshall Jcm800', empty: false }],
    irs: [{ slot: 0, name: corrupted, empty: false }, { slot: 1, name: 'BognerShiv', empty: false }], snaptones: [] })).inventory(address);
  assert.equal(result.irs[0].invalidName, true); assert.equal(result.irs[0].empty, false);
  assert.equal(result.irs[0].rawNameEscaped, JSON.stringify(corrupted)); assert.match(result.irs[0].name, /illisible/);
  assert.equal(result.irs[1].name, 'BognerShiv'); assert.equal(result.nams[0].rigSlot, 8);
  assert.match(result.warnings!.join(' '), /IR, index 0/);
});

test('GP150 discovery and inventory issue only read actions with observed labels', async () => {
  const calls: string[] = [];
  const ble = service(async (action, payload) => {
    calls.push(action);
    if (action === 'gp150.scan') { assert.deepEqual(payload, {}); return { devices: [{ id: address, name: 'GP-150', rssi: -40 }] }; }
    assert.deepEqual(payload, { address, evidenceDir: directory });
    return { device: { id: address, name: 'GP-150' }, presets: [{ slot: 0, name: 'Original' }],
      nams: [{ slot: 8, name: 'JCM800' }], irs: [], snaptones: [] };
  });
  assert.equal((await ble.scan()).devices[0].id, address);
  const result = await ble.inventory(address);
  assert.equal(result.nams[0].slot, 8);
  assert.deepEqual(calls, ['gp150.scan', 'gp150.inventory']);
  assert.throws(() => ble.inventory('../device'), /détecté/);
});

test('GP150 observed 101-row NAM and SnapTone tables retain only qualified NAM rig slots', async () => {
  const input = { device: { id: address, name: 'GP-150' },
    presets: Array.from({ length: 200 }, (_, slot) => ({ slot, name: `Preset ${slot}` })),
    nams: Array.from({ length: 101 }, (_, slot) => ({ slot,
      name: slot >= 1 && slot <= 20 ? `NAM ${slot}` : '', empty: slot === 0 || slot > 20 })),
    irs: Array.from({ length: 20 }, (_, slot) => ({ slot, name: `IR ${slot}` })),
    snaptones: Array.from({ length: 101 }, (_, slot) => ({ slot,
      name: slot <= 50 ? `SnapTone ${slot}` : '', empty: slot > 50 })) };
  const before = structuredClone(input);
  const inventory = await service(async () => input).inventory(address);
  assert.equal(inventory.nams.length, 101);
  assert.equal(inventory.snaptones.length, 101);
  assert.equal(inventory.irs.length, 20);
  assert.deepEqual(inventory.irs.map(entry => entry.slot), Array.from({ length: 20 }, (_, slot) => slot));
  assert.deepEqual(inventory.nams.filter(entry => entry.rigSlot !== undefined).map(entry => entry.rigSlot),
    Array.from({ length: 20 }, (_, index) => index + 1));
  assert.equal(inventory.nams[100].empty, true);
  assert.deepEqual(input, before);

  const unqualified = await service(async () => ({ ...input, nams: [
    { slot: 0, name: 'None' }, { slot: 8, name: 'JCM800', empty: true },
    { slot: 21, name: 'Unqualified', rigSlot: 1 }, { slot: 100, name: 'Unknown' },
  ] })).inventory(address);
  assert.ok(unqualified.nams.every(entry => entry.rigSlot === undefined));
  for (const changed of [
    { nams: [{ slot: 101, name: 'Out of range' }] },
    { snaptones: [{ slot: 101, name: 'Out of range' }] },
    { irs: [{ slot: 20, name: 'Out of range' }] },
    { nams: [{ slot: 8, name: 'A' }, { slot: 8, name: 'B' }] },
  ]) await assert.rejects(service(async () => ({ ...input, ...changed })).inventory(address), /Slot Bluetooth/);
});

test('GP150 reading validates checksum and requested slot, keeps native source immutable', async () => {
  const bytes = fixture(12);
  const rig = await service(async (action, payload) => {
    assert.equal(action, 'gp150.read'); assert.equal(payload.slot, 12);
    return { slot: 12, prstBase64: bytes.toString('base64') };
  }).readPreset(address, 12);
  assert.equal(rig.rig.native!.dataBase64, bytes.toString('base64'));
  assert.equal(rig.slot, 12); assert.equal(rig.name, 'SOURCE');
  await assert.rejects(service(async () => ({ slot: 11, prstBase64: bytes.toString('base64') })).readPreset(address, 12), /slot demandé/);
  const corrupted = Buffer.from(bytes); corrupted[45] ^= 1;
  await assert.rejects(service(async () => ({ slot: 12, prstBase64: corrupted.toString('base64') })).readPreset(address, 12), /Checksum/);
});

test('GP150 test requires explicit confirmation, native adaptation and bounded destination before sending', () => {
  const ble = service(async () => { throw new Error('Must not reach hardware'); }), rig = decodeValetonPrst(fixture());
  assert.throws(() => ble.testRig(address, 199, rig, false), /Confirmez/);
  for (const slot of [-1, 200, 0.5, '4']) assert.throws(() => ble.testRig(address, slot, rig, true), /slot GP-150/);
  assert.throws(() => ble.testRig(address, 199, newRig(), true), /adaptation/);
});

test('GP150 test compiles validated PRST, trusted backup directory, and preserves the library rig', async () => {
  const rig = decodeValetonPrst(fixture()); rig.name = 'Long library description with accents é';
  const before = structuredClone(rig), calls: string[] = [];
  const ble = service(async (action, payload) => {
    calls.push(action); assert.equal(action, 'gp150.test');
    assert.deepEqual(Object.keys(payload).sort(), ['address', 'confirmed', 'evidenceDir', 'prstBase64', 'slot']);
    assert.equal(payload.confirmed, true); assert.equal(payload.evidenceDir, directory);
    const bytes = validatePrst(Buffer.from(String(payload.prstBase64), 'base64'));
    assert.equal(bytes.readUInt16LE(4), 199); assert.equal(decodeValetonPrst(bytes).name, 'RSTEST');
    assert.equal(bytes[1118], 47);
    return report();
  });
  const result = await ble.testRig(address, 199, rig, true);
  assert.equal(result.ok, true); assert.equal(result.restored, true); assert.deepEqual(rig, before);
  await ble.testRig(address, 199, rig, true); assert.equal(calls.length, 2);
});

test('GP150 failed restoration and lost response block a new test without replay, reads remain available', async () => {
  for (const failure of ['restore', 'lost', 'malformed', 'path']) {
    let writes = 0;
    const ble = service(async action => {
      if (action === 'gp150.scan') return { devices: [] };
      writes++;
      if (failure === 'lost') throw new Error('BLE disconnected');
      if (failure === 'malformed') return { ok: true, verified: false, restored: true };
      if (failure === 'path') return { ...report(), backupPath: resolve(directory, '../../foreign.prst') };
      return report(true, false);
    }), rig = decodeValetonPrst(fixture());
    if (failure === 'restore') assert.equal((await ble.testRig(address, 199, rig, true)).restored, false);
    else await assert.rejects(ble.testRig(address, 199, rig, true));
    assert.throws(() => ble.testRig(address, 199, rig, true), /incertain/);
    assert.deepEqual(await ble.scan(), { devices: [] }); assert.equal(writes, 1);
  }
});

test('GP150 concurrent actions cannot run over an active Bluetooth operation', async () => {
  let finish!: (value: Record<string, unknown>) => void;
  const ble = service(() => new Promise(resolve => { finish = resolve; }));
  const scan = ble.scan();
  await assert.rejects(ble.readPreset(address, 0), /déjà en cours/);
  await assert.rejects(ble.testRig(address, 0, decodeValetonPrst(fixture()), true), /déjà en cours/);
  finish({ devices: [] }); await scan;
});

test('GP150 explicit preflight refusal releases the guard, unknown transport failure does not', async () => {
  let calls = 0;
  const ble = service(async () => {
    calls++;
    return { preflightFailed: true, writeStarted: false, message: 'GP-150 not connected; no preset sent.' };
  }), rig = decodeValetonPrst(fixture());
  await assert.rejects(ble.testRig(address, 199, rig, true), /not connected/);
  assert.equal(ble.isTesting(), false);
  await assert.rejects(ble.testRig(address, 199, rig, true), /not connected/);
  assert.equal(calls, 2);
});

test('GP150 shutdown guard covers the complete native request and restoration result', async () => {
  let finish!: (value: Record<string, unknown>) => void;
  let entered!: () => void;
  const nativeEntered = new Promise<void>(resolveEntered => { entered = resolveEntered; });
  const ble = service(() => { entered(); return new Promise(resolveResult => { finish = resolveResult; }); });
  const pending = ble.testRig(address, 199, decodeValetonPrst(fixture()), true);
  await nativeEntered;
  assert.equal(ble.isTesting(), true);
  finish(report()); await pending;
  assert.equal(ble.isTesting(), false);
});

test('GP150 incomplete report finalization preserves backup paths and blocks another write after restore', async () => {
  let writes = 0;
  const ble = service(async () => {
    writes++;
    return { ...report(), ok: false, recoveryRequired: true,
      pendingPath: join(directory, 'pending-gp150.json'),
      message: 'Restored, but report finalization failed.', warnings: ['disk full'] };
  }), rig = decodeValetonPrst(fixture());
  const result = await ble.testRig(address, 199, rig, true);
  assert.equal(result.restored, true);
  assert.equal(result.ok, false);
  assert.equal(result.recoveryRequired, true);
  assert.equal(result.backupPath, join(directory, 'session', 'original.prst'));
  assert.equal(result.pendingPath, join(directory, 'pending-gp150.json'));
  assert.deepEqual(result.warnings, ['disk full']);
  assert.throws(() => ble.testRig(address, 199, rig, true), /incertain/);
  assert.equal(writes, 1);
});

const saveReport = (extra: Record<string, unknown> = {}) => ({ ...report(true, false),
  ok: true, saved: true, slot: 102, name: 'WATCHRY', message: 'Saved and verified.', ...extra });

test('GP150 permanent save sends exact visible name and edited settings without mutating local rig', async () => {
  const rig = decodeValetonPrst(fixture()); rig.name = 'WATCHRY';
  rig.blocks.find(block => block.equipmentId.startsWith('valeton:2:'))!.settings['0'] = 23;
  const original = structuredClone(rig), calls: string[] = [];
  let ble!: ValetonBluetooth;
  ble = service(async (action, payload) => {
    assert.equal(ble.isWriting(), true);
    calls.push(action); assert.equal(action, 'gp150.save');
    assert.equal(payload.name, 'WATCHRY'); assert.equal(payload.confirmed, true);
    assert.equal(payload.evidenceDir, directory);
    const bytes = validatePrst(Buffer.from(String(payload.prstBase64), 'base64'));
    assert.equal(bytes.readUInt16LE(4), 102); assert.equal(decodeValetonPrst(bytes).name, 'WATCHRY');
    assert.equal(bytes.readFloatLE(132 + 68 * 2 + 8), 23);
    assert.equal(bytes[1118], 47, 'Opaque source byte preserved.');
    return saveReport();
  });
  const result = await ble.saveRig(address, 102, rig, rig.name, true);
  assert.equal(result.saved, true); assert.equal(result.restored, false);
  assert.equal(result.ok, true); assert.equal(ble.isWriting(), false);
  assert.deepEqual(rig, original); assert.deepEqual(calls, ['gp150.save']);
  await ble.saveRig(address, 102, rig, rig.name, true);
  assert.equal(calls.length, 2, 'Completed receipt releases write gate.');
});

test('GP150 permanent save refuses ambiguous names, slots and missing confirmation before native request', () => {
  const ble = service(async () => { throw new Error('Must not reach device'); }), rig = decodeValetonPrst(fixture());
  assert.throws(() => ble.saveRig(address, 102, rig, 'WATCHRY', false), /Confirmez/);
  assert.throws(() => ble.saveRig(address, 102, newRig(), 'WATCHRY', true), /adaptation/);
  for (const name of ['', '         ', '123456789', 'Écho', ' WATCH', 'WATCH ', 'A\nB', 1, undefined]) {
    assert.throws(() => ble.saveRig(address, 102, rig, name, true), /Nom GP-150/);
  }
  for (const slot of [-1, 200, 0.5, '102']) assert.throws(() => ble.saveRig(address, slot, rig, 'WATCHRY', true), /slot GP-150/);
});

test('GP150 save preserves local edit recovery paths and distinguishes stored rollback', async () => {
  const initialPath = join(directory, 'session', 'initial-current.prst');
  const initialStoredPath = join(directory, 'session', 'initial-stored.prst');
  const ble = service(async () => saveReport({ ok: false, saved: false, verified: false, restored: true,
    initialModified: true, initialEditBufferRestored: false, initialPath, initialStoredPath }));
  const result = await ble.saveRig(address, 102, decodeValetonPrst(fixture()), 'WATCHRY', true);
  assert.equal(result.restored, true);
  assert.equal(result.initialModified, true);
  assert.equal(result.initialEditBufferRestored, false);
  assert.equal(result.initialPath, initialPath);
  assert.equal(result.initialStoredPath, initialStoredPath);
});

test('GP150 save refuses recovery paths outside evidence and invalid edit state', async () => {
  for (const extra of [{ initialPath: resolve(directory, '../../foreign.prst') },
    { initialStoredPath: resolve(directory, '../../foreign.prst') }, { initialModified: 'true' },
    { initialEditBufferRestored: 'false' }]) {
    const ble = service(async () => saveReport(extra));
    await assert.rejects(ble.saveRig(address, 102, decodeValetonPrst(fixture()), 'WATCHRY', true));
    assert.throws(() => ble.saveRig(address, 102, decodeValetonPrst(fixture()), 'WATCHRY', true), /incertain/);
  }
});

test('GP150 save distinguishes exact stored memory from a differing live buffer', async () => {
  const selectedEditBufferPath = join(directory, 'session', 'candidate-selected.prst');
  const ble = service(async () => saveReport({ verificationLevel: 'stored-preset-and-selection',
    selectedEditBufferMatchesStored: false, selectedEditBufferPath }));
  const result = await ble.saveRig(address, 102, decodeValetonPrst(fixture()), 'WATCHRY', true);
  assert.equal(result.saved, true);
  assert.equal(result.verified, true);
  assert.equal(result.verificationLevel, 'stored-preset-and-selection');
  assert.equal(result.selectedEditBufferMatchesStored, false);
  assert.equal(result.selectedEditBufferPath, selectedEditBufferPath);
});

test('GP150 save validates live-buffer receipt fields and contained paths', async () => {
  for (const extra of [{ verificationLevel: 'identical-sound' }, { selectedEditBufferMatchesStored: 'false' },
    { restoredSelectionEditBufferMatchesStored: 'true' },
    { selectedEditBufferPath: resolve(directory, '../../foreign.prst') },
    { restoredSelectionEditBufferPath: resolve(directory, '../../foreign.prst') }]) {
    const ble = service(async () => saveReport(extra));
    await assert.rejects(ble.saveRig(address, 102, decodeValetonPrst(fixture()), 'WATCHRY', true));
  }
});

test('GP150 save failure with verified rollback permits retry, unsafe outcomes block both write modes', async () => {
  const rig = decodeValetonPrst(fixture());
  for (const failure of ['lost', 'rollback', 'malformed', 'slot', 'name', 'path', 'unrestored']) {
    let calls = 0;
    const ble = service(async () => {
      calls++;
      if (failure === 'lost') throw new Error('Connection lost');
      if (failure === 'rollback') return saveReport({ ok: false, saved: false, verified: false, restored: true });
      if (failure === 'malformed') return saveReport({ verified: false });
      if (failure === 'slot') return saveReport({ slot: 101 });
      if (failure === 'name') return saveReport({ name: 'RSTEST' });
      if (failure === 'path') return saveReport({ backupPath: resolve(directory, '../../foreign.prst') });
      return saveReport({ ok: false, saved: false, verified: false });
    });
    const run = () => ble.saveRig(address, 102, rig, 'WATCHRY', true);
    if (failure === 'rollback' || failure === 'unrestored') assert.equal((await run()).saved, false);
    else await assert.rejects(run());
    if (failure === 'rollback') { await run(); assert.equal(calls, 2); }
    else {
      assert.throws(run, /incertain/);
      assert.throws(() => ble.testRig(address, 102, rig, true), /incertain/);
      assert.equal(calls, 1);
      assert.equal(ble.isWriting(), false);
    }
  }
});

test('GP150 save receipt failure truthfully retains saved status and blocks later writes', async () => {
  const ble = service(async () => saveReport({ ok: false, recoveryRequired: true,
    pendingPath: join(directory, 'pending-gp150.json'), warnings: ['Disk full'] }));
  const rig = decodeValetonPrst(fixture());
  const saved = await ble.saveRig(address, 102, rig, 'WATCHRY', true);
  assert.equal(saved.saved, true); assert.equal(saved.verified, true); assert.equal(saved.restored, false);
  assert.equal(saved.ok, false); assert.equal(saved.recoveryRequired, true);
  assert.throws(() => ble.saveRig(address, 102, rig, 'WATCHRY', true), /incertain/);
  assert.throws(() => ble.testRig(address, 102, rig, true), /incertain/);
});

test('GP150 save preflight refusal is retryable but cannot masquerade as a completed write', async () => {
  const rig = decodeValetonPrst(fixture());
  const ble = service(async () => ({ preflightFailed: true, writeStarted: false, message: 'Unsaved pedal rig' }));
  await assert.rejects(ble.saveRig(address, 102, rig, 'WATCHRY', true), /Unsaved/);
  await assert.rejects(ble.saveRig(address, 102, rig, 'WATCHRY', true), /Unsaved/);
  const forged = service(async () => ({ ...saveReport(), preflightFailed: true, writeStarted: false, verified: false }));
  await assert.rejects(forged.saveRig(address, 102, rig, 'WATCHRY', true), /incomplet/);
  assert.throws(() => forged.testRig(address, 102, rig, true), /incertain/);
});

test('GP150 save blocks parallel discovery and temporary tests until native completion', async () => {
  let finish!: (value: Record<string, unknown>) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const ble = service(() => { entered(); return new Promise(resolve => { finish = resolve; }); });
  const rig = decodeValetonPrst(fixture());
  const pending = ble.saveRig(address, 102, rig, 'WATCHRY', true);
  await started;
  assert.equal(ble.isWriting(), true);
  await assert.rejects(ble.scan(), /déjà en cours/);
  assert.throws(() => ble.testRig(address, 102, rig, true), /incertain/);
  finish(saveReport()); await pending;
  assert.equal(ble.isWriting(), false);
});
