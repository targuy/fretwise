/** Compile each native fuzz with the bundled engine, without connecting to hardware. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { headrushEquipment, headrushBinding } from '../electron/headrush.js';
import { HeadrushWorker } from '../electron/headrush-runtime.js';
import { makeBlock, newRig } from '../src/domain.js';

const equipment = headrushEquipment();
const worker = new HeadrushWorker(resolve('native-dist/headrush-worker/headrush-worker.exe'));
const outcomes = [];
try {
  for (const family of ['Tri Fuzz', 'Round Fuzz', 'Oct Fuzz']) for (const suffix of ['', ' 2']) {
    const model = equipment.find(item => item.id === `headrush:${family}${suffix}`)!;
    assert.ok(model);
    const amp = makeBlock(equipment.find(item => item.id === 'headrush:Amp')!);
    // Explicit musical identities; omit model-dependent controls not needed by this check.
    amp.settings = { Type: '82 Lead 800 100W', Doubling: false };
    const cab = makeBlock(equipment.find(item => item.id === 'headrush:Cab')!);
    cab.settings = { CabType: '4x12 Green 25W', MicType: 'Dyn 57', Doubling: false };
    const fuzz = makeBlock(model);
    const rig = { ...newRig(), name: `QA ${family}${suffix}`, blocks: [fuzz, amp, cab] };
    const binding = headrushBinding(rig);
    const validation = await worker.request('validate', { binding });
    assert.equal(validation.applicable, true, JSON.stringify(validation));
    outcomes.push({ module: model.id, settings: fuzz.settings, applicable: true, validation });
  }
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/headrush-fuzz-native-0.4.3.json', JSON.stringify({ success: true,
    hardwareRequests: false, paidRequests: 0, outcomes }, null, 2));
  console.log(JSON.stringify({ success: true, modules: outcomes.length, hardwareRequests: false }));
} finally { worker.close(); }
