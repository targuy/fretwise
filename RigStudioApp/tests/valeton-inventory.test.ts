import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { planValetonInventorySync, validateValetonInventory } from '../electron/valeton-inventory.js';
import { Store, validateResource, validateRig } from '../electron/store.js';
import { buildReferenceNamResources } from '../scripts/reference-nam-bank.js';
import { newRig, type ToneResource, type ValetonBleInventory } from '../src/domain.js';
import { resourceEligibleForAI } from '../src/resource-policy.js';

const NAM_LABELS = ['Full Rig Peavey', 'REAL Olas Randa', 'Mesa 90s Dual R', 'Friedman BE100', 'Bogner Uberscha',
  'Diezel VH4 Chan', 'Soldano SLO 100', 'Marshall Jcm800', '1964 VOX AC30 T', 'Marshall JMP50', '1966 Marshall 1',
  'Orange OTR 120', 'Fender Super Re', 'Deluxe Reverb 6', 'Roland JC 120B', 'Fender Twin Rev', 'Fender Tweed De',
  '1997 Match Brav', 'PRS MT 100 Mark', 'DUMBLE  JOHN MA'];
function inventory(): ValetonBleInventory {
  return {
    device: { id: 'D0:38:18:E8:68:1C', name: 'GP-150 BLE', firmware: '1.1.1' }, observedAt: '2026-10-24T18:14:43.000Z',
    presets: Array.from({ length: 200 }, (_, slot) => ({ slot, name: `Rig${slot}`, empty: false })),
    nams: Array.from({ length: 101 }, (_, slot) => ({ slot, name: slot === 0 ? 'None' : NAM_LABELS[slot - 1] ?? 'Empty', empty: slot === 0 || slot > 20 })),
    irs: Array.from({ length: 20 }, (_, slot) => ({ slot, name: `IR${slot + 1}`, empty: false })),
    snaptones: Array.from({ length: 101 }, (_, slot) => ({ slot, name: slot === 0 ? 'None' : `Snap${slot}`, empty: slot > 50 })),
    warnings: [],
  };
}
function installed(name: string, kind: ToneResource['kind'], slot: number, suffix = ''): ToneResource {
  const identity = `fixture:${kind}:${slot}:${name}:${suffix}`;
  return { id: `studio:valeton:${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`,
    url: '', name, kind, role: kind === 'ir' ? 'cab' : 'amp_cab', aiEnabled: true,
    description: `Qualified ${name}`, metadata: { source: 'studio-valeton-inventory', identity, untouched: true },
    retrievedAt: '2026-10-23T12:00:00.000Z', bindings: [{ target: 'valeton', slot, confirmed: true }], revision: 0 };
}
const valeton = (resource: ToneResource) => resource.bindings.find(binding => binding.target === 'valeton');

test('complete observed bank preserves all 20 declared reference NAM roles, descriptions and other device bindings', () => {
  const bank = buildReferenceNamResources().map(resource => ({ ...resource,
    bindings: [...resource.bindings.filter(binding => binding.target !== 'headrush'), { target: 'headrush' as const, confirmed: true, fileName: `Neural Amp Modeler/User/${resource.name}.nam` }] }));
  const original = structuredClone(bank), plan = planValetonInventorySync(bank, inventory());
  assert.deepEqual(bank, original);
  assert.deepEqual(plan.summary.installed, { nam: 20, ir: 20, snaptone: 50 });
  assert.equal(plan.summary.matched, 20); assert.equal(plan.summary.created, 70); assert.equal(plan.summary.deactivated, 0);
  for (const resource of bank) {
    const result = plan.updates.find(value => value.id === resource.id)!;
    assert.equal(result.name, resource.name); assert.equal(result.description, resource.description);
    assert.equal(result.role, 'amp_cab'); assert.equal(result.aiEnabled, true);
    assert.deepEqual(result.bindings.find(binding => binding.target === 'headrush'), resource.bindings.find(binding => binding.target === 'headrush'));
    assert.deepEqual(result.metadata.userDeclaration, resource.metadata.userDeclaration);
    assert.deepEqual(result.metadata.provenance, resource.metadata.provenance);
    assert.equal(valeton(result)?.slot, valeton(resource)?.slot); assert.equal(valeton(result)?.confirmed, true);
    assert.equal((result.metadata.valetonObservation as Record<string, unknown>).contentIdentityVerified, false);
  }
});

test('IR index zero becomes slot one; NAM sentinel and nonplayable indices never become rig bindings', () => {
  const source = inventory(); source.nams[77] = { slot: 77, name: 'Unqualified table data', empty: false };
  const result = planValetonInventorySync([], source);
  assert.equal(result.summary.installed.nam, 20); assert.equal(result.summary.installed.ir, 20);
  assert.equal(result.updates.find(item => item.kind === 'ir' && valeton(item)?.slot === 1)?.name, 'IR1');
  assert.equal(result.updates.filter(item => item.kind === 'nam').some(item => (valeton(item)?.slot ?? 0) > 20), false);
  assert.equal(result.updates.some(item => valeton(item)?.slot === 0), false);
  assert.match(result.summary.warnings.join(' '), /77/);
  for (const resource of result.updates) {
    assert.equal(resource.role, 'unknown'); assert.equal(resource.aiEnabled, false);
    assert.equal(resourceEligibleForAI(resource, 'valeton'), false); assert.equal(valeton(resource)?.confirmed, true);
    assert.doesNotThrow(() => validateResource(resource));
  }
  assert.equal(result.updates.filter(item => item.kind === 'snaptone').length, 50);
});

test('unreadable occupied slot deactivates old association without inventing a new installed resource', () => {
  const source = inventory(), original = installed('Bogner212E', 'ir', 1);
  source.irs[0] = { slot: 0, name: 'Nom illisible (slot 0)', empty: false, invalidName: true, rawNameEscaped: JSON.stringify('\ufffd\u0007broken') };
  const plan = planValetonInventorySync([original], source), retained = plan.updates.find(row => row.id === original.id)!;
  assert.equal(plan.inventory.irs[0].empty, false); assert.equal(plan.inventory.irs[0].invalidName, true);
  assert.equal(plan.inventory.irs[0].rigSlot, undefined); assert.equal(plan.summary.installed.ir, 19);
  assert.equal(valeton(retained)?.confirmed, false); assert.equal(retained.role, original.role);
  assert.equal(plan.updates.some(row => row.kind === 'ir' && valeton(row)?.slot === 1 && valeton(row)?.confirmed), false);
});

test('partial, duplicated, missing or out-of-range tables never authorize absence changes', () => {
  for (const key of ['presets', 'nams', 'irs', 'snaptones'] as const) {
    const partial = inventory(); partial[key].pop();
    assert.throws(() => planValetonInventorySync(buildReferenceNamResources(), partial), /incomplet/);
    const duplicate = inventory(); duplicate[key][1].slot = duplicate[key][0].slot;
    assert.throws(() => validateValetonInventory(duplicate), /dupliqué/);
    const outside = inventory(); outside[key][0].slot = 1000;
    assert.throws(() => validateValetonInventory(outside), /invalide/);
  }
  const undated = inventory(); delete undated.observedAt;
  assert.throws(() => validateValetonInventory(undated), /date/);
});

test('blank file names never override occupied flags or imply an empty slot without device evidence', () => {
  for (const key of ['nams', 'irs', 'snaptones'] as const) {
    const source = inventory(), first = key === 'irs' ? 0 : 1;
    source[key][first] = { slot: first, name: '', empty: false };
    source[key][first + 1] = { slot: first + 1, name: '  ' };
    source[key][first + 2] = { slot: first + 2, name: '', empty: true };
    const kind = key === 'nams' ? 'nam' : key === 'irs' ? 'ir' : 'snaptone';
    const known = installed(source[key][first].name || 'Known file', kind, 1);
    const plan = planValetonInventorySync([known], source);
    for (const index of [first, first + 1]) {
      const entry = plan.inventory[key][index];
      assert.equal(entry.empty, false); assert.equal(entry.invalidName, true);
      assert.match(entry.name, /Nom illisible/); assert.equal(entry.rigSlot, undefined);
      assert.equal(entry.rawNameEscaped, JSON.stringify(source[key][index].name));
    }
    assert.equal(plan.inventory[key][first + 2].empty, true);
    assert.equal(plan.inventory[key][first + 2].invalidName, undefined);
    assert.equal(valeton(plan.updates.find(row => row.id === known.id)!)?.confirmed, false);
    assert.equal(plan.updates.some(row => row.kind === kind && valeton(row)?.slot === 1 && valeton(row)?.confirmed), false);
    assert.deepEqual(validateValetonInventory(plan.inventory), plan.inventory);
  }
});

test('disappeared or replaced entries lose only Valeton confirmation; library metadata survives', () => {
  const old = installed('Old capture', 'nam', 8);
  old.bindings.push({ target: 'headrush', fileName: 'Neural Amp Modeler/User/Old.nam', confirmed: true });
  const plan = planValetonInventorySync([old], inventory()), updated = plan.updates.find(value => value.id === old.id)!;
  assert.equal(plan.summary.deactivated, 1); assert.equal(valeton(updated)?.confirmed, false);
  assert.equal(valeton(updated)?.slot, 8); assert.equal(updated.role, 'amp_cab'); assert.equal(updated.aiEnabled, true);
  assert.equal(updated.description, old.description); assert.deepEqual(updated.bindings[1], old.bindings[1]);
  assert.equal(updated.metadata.untouched, true);
  const replacement = plan.updates.find(value => value.id !== old.id && value.kind === 'nam' && valeton(value)?.slot === 8)!;
  assert.equal(replacement.role, 'unknown'); assert.equal(replacement.aiEnabled, false);
});

test('known duplicated short IR labels preserve separate slots and never migrate metadata through fuzzy names', () => {
  const first = installed('Marshall1960SM57', 'ir', 12), second = installed('Marshall1960R121', 'ir', 13);
  const source = inventory(); source.irs[11].name = 'Marshall19'; source.irs[12].name = 'Marshall19';
  const plan = planValetonInventorySync([first, second], source);
  assert.equal(plan.summary.matched, 2); assert.equal(plan.summary.ambiguous, 0);
  assert.equal(valeton(plan.updates.find(row => row.id === first.id)!)?.slot, 12);
  assert.equal(valeton(plan.updates.find(row => row.id === second.id)!)?.slot, 13);
  first.bindings[0].slot = 14; second.bindings[0].slot = 15;
  const moved = planValetonInventorySync([first, second], source);
  assert.equal(moved.summary.matched, 0);
  assert.equal(moved.updates.filter(row => row.kind === 'ir' && [12, 13].includes(valeton(row)?.slot ?? 0)).every(row => row.role === 'unknown'), true);
});

test('exact unique known label may move slot, and stale occupant is deactivated', () => {
  const moved = installed('IR7', 'ir', 3), displaced = installed('Old IR7', 'ir', 7);
  const plan = planValetonInventorySync([moved, displaced], inventory());
  assert.equal(valeton(plan.updates.find(row => row.id === moved.id)!)?.slot, 7);
  assert.equal(valeton(plan.updates.find(row => row.id === displaced.id)!)?.confirmed, false);
  assert.equal(plan.summary.matched, 1);
});

test('ambiguous same-slot references are deactivated, replaced by unqualified observation and stable on subsequent reads', () => {
  const first = installed('IR1', 'ir', 1, 'A'), second = installed('IR1', 'ir', 1, 'B');
  const plan = planValetonInventorySync([first, second], inventory());
  assert.equal(plan.summary.ambiguous, 1); assert.equal(plan.summary.deactivated, 2);
  assert.equal(plan.updates.filter(row => row.kind === 'ir' && valeton(row)?.slot === 1 && valeton(row)?.confirmed).length, 1);
  const next = inventory(); next.observedAt = '2026-10-24T19:00:00.000Z';
  const repeated = planValetonInventorySync(plan.updates, next);
  assert.equal(repeated.summary.created, 0);
  for (const item of repeated.updates) assert.doesNotThrow(() => validateResource(item));
});

test('SnapTone slot100 allowed for observation but NAM/IR slot21 and SnapTone blocks rejected', () => {
  const snap = installed('Snap100', 'snaptone', 100);
  assert.doesNotThrow(() => validateResource(snap));
  assert.equal(resourceEligibleForAI(snap, 'valeton'), false);
  assert.throws(() => validateResource(installed('NAM21', 'nam', 21)), /1 et 20/);
  assert.throws(() => validateResource(installed('IR21', 'ir', 21)), /1 et 20/);
  const rig = newRig(); rig.blocks = [{ id: 'block-1', equipmentId: 'nam-player', name: 'NAM', enabled: true, settings: {}, resourceId: snap.id }];
  assert.throws(() => validateRig(rig, [{ id: 'nam-player', name: 'NAM', category: 'amp', manufacturer: 'Test', description: '', parameters: [], targets: ['valeton'] }], [snap]), /incompatible/);
});

test('ambiguous reread never overwrites an edited deterministic observation document', () => {
  const first = planValetonInventorySync([], inventory());
  const edited = first.updates.find(row => row.kind === 'ir' && valeton(row)?.slot === 1)!;
  edited.role = 'cab'; edited.aiEnabled = true; edited.description = 'User-authored speaker identity';
  edited.metadata.custom = { retained: true }; edited.revision = 7;
  const collision = installed('IR1', 'ir', 1, 'duplicate-reference');
  const next = inventory(); next.observedAt = '2026-10-25T00:00:00.000Z';
  const plan = planValetonInventorySync([...first.updates, collision], next);
  const retained = plan.updates.find(row => row.id === edited.id)!;
  assert.equal(retained.description, edited.description); assert.equal(retained.role, 'cab'); assert.equal(retained.aiEnabled, true);
  assert.equal(retained.revision, 7); assert.deepEqual(retained.metadata.custom, { retained: true });
  assert.equal((retained.metadata.valetonObservation as Record<string, unknown>).status, 'observed-ambiguous');
  assert.equal(valeton(plan.updates.find(row => row.id === collision.id)!)?.confirmed, false);
});

test('complete inventory and resources publish atomically, reopen offline, retain repeated revisions', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-valeton-inventory-')), path = join(directory, 'library.sqlite');
  const store = new Store(path), reopened = new Store(path);
  try {
    await store.initialize(); store.saveResources(buildReferenceNamResources()); const rig = store.saveRig(newRig());
    const result = store.syncValetonInventory(inventory()), bytes = readFileSync(path);
    assert.equal(result.resources.length, 90); assert.deepEqual(store.listRigs(), [rig]);
    assert.equal(result.inventory.irs[0].rigSlot, 1);
    assert.equal(store.syncValetonInventory(inventory()).resources.length, 90);
    assert.equal(readFileSync(path).equals(bytes), true);
    await reopened.initialize(); assert.deepEqual(reopened.lastValetonInventory(), result.inventory);
    assert.deepEqual(reopened.listResources(), result.resources);
    const older = inventory(); older.observedAt = '2026-10-23T00:00:00.000Z';
    assert.throws(() => store.syncValetonInventory(older), /plus ancien/);
    const different = inventory(); different.nams[8].name = 'Changed';
    assert.throws(() => store.syncValetonInventory(different), /même date/);
    assert.equal(readFileSync(path).equals(bytes), true);
  } finally { store.close(); reopened.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('failed publication preserves both resources and cached inventory, in memory and on disk', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-valeton-inventory-')), path = join(directory, 'library.sqlite');
  const store = new Store(path);
  try {
    await store.initialize(); store.syncValetonInventory(inventory());
    const bytes = readFileSync(path), resources = store.listResources(), previous = store.lastValetonInventory();
    const exposed = store as unknown as { publish: (...args: unknown[]) => void }, original = exposed.publish;
    exposed.publish = () => { throw new Error('Simulated full disk'); };
    const newer = inventory(); newer.observedAt = '2026-10-25T00:00:00.000Z'; newer.nams[8] = { slot: 8, name: 'Empty', empty: true };
    assert.throws(() => store.syncValetonInventory(newer), /full disk/);
    exposed.publish = original;
    assert.equal(readFileSync(path).equals(bytes), true); assert.deepEqual(store.listResources(), resources);
    assert.deepEqual(store.lastValetonInventory(), previous);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('sync refreshes concurrent library changes before merging and retains edited roles', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-valeton-inventory-')), path = join(directory, 'library.sqlite');
  const first = new Store(path), second = new Store(path);
  try {
    await first.initialize(); const references = first.saveResources(buildReferenceNamResources()); await second.initialize();
    const edited = second.saveResource({ ...references[7], aiEnabled: false, description: 'My edited JCM800 description' });
    const result = first.syncValetonInventory(inventory()).resources.find(row => row.id === edited.id)!;
    assert.equal(result.aiEnabled, false); assert.equal(result.description, edited.description); assert.equal(result.role, 'amp_cab');
    assert.equal(second.lastValetonInventory()?.nams[8].name, 'Marshall Jcm800');
  } finally { first.close(); second.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('verified save updates only matching-device preset name while retaining resource observation date', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-valeton-inventory-')), path = join(directory, 'library.sqlite');
  const store = new Store(path);
  try {
    await store.initialize(); const synced = store.syncValetonInventory(inventory()), bytes = readFileSync(path);
    assert.equal(store.recordValetonSavedPreset('AA:BB:CC:DD:EE:FF', 199, 'NEW'), undefined);
    assert.equal(readFileSync(path).equals(bytes), true);
    const updated = store.recordValetonSavedPreset(synced.inventory.device.id.toLowerCase(), 199, 'BIBNAM8')!;
    assert.equal(updated.presets[199].name, 'BIBNAM8'); assert.equal(updated.observedAt, synced.inventory.observedAt);
    assert.deepEqual(store.listResources(), synced.resources);
    assert.throws(() => store.recordValetonSavedPreset(updated.device.id, 200, 'BAD'), /invalide/);
    assert.throws(() => store.recordValetonSavedPreset(updated.device.id, 1, ' x '), /invalide/);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
