/** Explicit live qualification. No library writes; --test always restores its backed-up slot. */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { HeadrushWorker } from '../electron/headrush-runtime.js';
import { ValetonBluetooth } from '../electron/valeton-bluetooth.js';
import { decodeValetonPrst } from '../electron/devices.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';

const [mode, address, source, destination = '199', executable] = process.argv.slice(2);
assert.ok(mode === '--read-only' || mode === '--test',
  'Usage: qualify-gp150-bluetooth.ts --read-only|--test MAC source.prst [slot0..199] [worker.exe]');
assert.ok(address && source, 'Device address and source preset required.');
const slot = Number(destination);
assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 200);
// Stable root across runs: unresolved recovery markers must survive another invocation.
const evidenceDirectory = resolve('artifacts/gp150-bluetooth-live/qualification');
await mkdir(evidenceDirectory, { recursive: true });
const reportPath = join(evidenceDirectory, `qualification-${Date.now()}.json`);
const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
const rig = decodeValetonPrst(await readFile(resolve(source)));
const worker = new HeadrushWorker(resolve(executable ?? 'native-dist/headrush-worker/headrush-worker.exe'));
const service = new ValetonBluetooth({
  request: (action, payload) => worker.request(action, payload),
  evidenceDirectory, template: pack.template, donors: () => pack.donors, resources: () => [],
});
const report: Record<string, unknown> = { startedAt: new Date().toISOString(), mode, slot,
  source: resolve(source), reportPath, libraryWrites: false };
try {
  report.inventory = await service.inventory(address);
  const inventory = report.inventory as Awaited<ReturnType<typeof service.inventory>>;
  console.log(JSON.stringify({ stage: 'inventory', firmware: inventory.device.firmware,
    presets: inventory.presets.length, nams: inventory.nams.filter(item => !item.empty && item.slot > 0),
    irs: inventory.irs.filter(item => !item.empty) }));
  const read = await service.readPreset(address, slot);
  report.originalName = read.name;
  await writeFile(join(evidenceDirectory, `read-slot-${slot}-${Date.now()}.prst`),
    Buffer.from(read.rig.native!.dataBase64, 'base64'), { flag: 'wx' });
  console.log(JSON.stringify({ stage: 'read', slot, name: read.name }));
  if (mode === '--test') {
    report.test = await service.testRig(address, slot, rig, true);
    console.log(JSON.stringify({ stage: 'test', ...report.test as object }));
    assert.equal((report.test as { ok: boolean }).ok, true, 'Test or restoration not confirmed.');
  }
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ error: report.error, reportPath }));
  process.exitCode = 1;
} finally {
  worker.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ reportPath, success: report.success }));
}
