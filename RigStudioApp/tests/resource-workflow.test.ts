import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToneResource } from '../src/domain';
import { bindingLocation, canConfirmBinding, deviceResources, EMPTY_RESOURCE_FILTERS, filterResources, resourceMatchesQuery, resourceRoleIssue, rigMatchesQuery } from '../src/resource-workflow';
import { resourceUsableForBlock } from '../src/resource-policy';

function resource(id: string, patch: Partial<ToneResource> = {}): ToneResource {
  return { id, name: id, kind: 'nam', role: 'amp', description: '', url: '', retrievedAt: '2026-10-23T00:00:00Z', metadata: {}, bindings: [], ...patch };
}
const amp = resource('ampli', { name: 'Référence vintage', description: 'Son chaleureux', localFile: { fileName: 'Clean 65.nam', format: 'nam', byteLength: 1000, sha256: 'a'.repeat(64) },
  bindings: [{ target: 'valeton', slot: 8, confirmed: false }, { target: 'headrush', fileName: 'Neural Amp Modeler/User/Clean 65.nam', confirmed: true }] });
const cab = resource('baffle', { kind: 'ir', role: 'cab', aiEnabled: false, bindings: [{ target: 'valeton', slot: 8, confirmed: true }] });
const unknown = resource('inconnu', { role: 'unknown' });

test('SnapTone has its own 100-slot installation space and never qualifies as a NAM or IR player', () => {
  const snap = resource('snap:100', { kind: 'snaptone', role: 'amp_cab', aiEnabled: true,
    bindings: [{ target: 'valeton', slot: 100, confirmed: true }] });
  assert.equal(canConfirmBinding(snap, snap.bindings[0]), true);
  assert.equal(canConfirmBinding(snap, { target: 'valeton', slot: 101, confirmed: true }), false);
  assert.equal(canConfirmBinding({ ...snap, kind: 'nam' }, snap.bindings[0]), false);
  assert.equal(canConfirmBinding({ ...snap, kind: 'ir' }, snap.bindings[0]), false);
  assert.equal(canConfirmBinding(snap, { target: 'headrush', fileName: 'Impulse Responses/test.wav', confirmed: true }), false);
  assert.equal(canConfirmBinding(snap, { target: 'tone3000', fileName: 'test.nam', confirmed: true }), false);
  assert.deepEqual(filterResources([snap], { ...EMPTY_RESOURCE_FILTERS, kind: 'snaptone', target: 'valeton', installation: 'confirmed' }), [snap]);
  assert.deepEqual(filterResources([snap], { ...EMPTY_RESOURCE_FILTERS, ai: 'enabled' }), []);
  assert.equal(resourceUsableForBlock(snap, { id: `valeton:3:${0x10000000}` }), false);
  assert.equal(resourceUsableForBlock(snap, { id: 'headrush:IR' }), false);
});

test('catalog search combines accent-insensitive terms and finds filenames or slots', () => {
  assert.equal(resourceMatchesQuery(amp, 'REFERENCE vintage'), true);
  assert.equal(resourceMatchesQuery(amp, 'clean 65.nam'), true);
  assert.equal(resourceMatchesQuery(amp, 'slot 8'), true);
  assert.equal(resourceMatchesQuery(amp, 'vintage baffle'), false);
});
test('device installation filter uses the selected device rather than confirmation elsewhere', () => {
  assert.deepEqual(filterResources([amp, cab, unknown], { ...EMPTY_RESOURCE_FILTERS, target: 'valeton', installation: 'confirmed' }).map(r => r.id), ['baffle']);
  assert.deepEqual(filterResources([amp, cab, unknown], { ...EMPTY_RESOURCE_FILTERS, target: 'valeton', installation: 'unconfirmed' }).map(r => r.id), ['ampli']);
  assert.deepEqual(filterResources([amp, cab, unknown], { ...EMPTY_RESOURCE_FILTERS, target: 'headrush', installation: 'none' }).map(r => r.id), ['baffle', 'inconnu']);
});
test('AI selection filters independently from installation and old missing flag defaults to enabled', () => {
  assert.deepEqual(filterResources([amp, cab, unknown], { ...EMPTY_RESOURCE_FILTERS, ai: 'enabled' }).map(r => r.id), ['ampli', 'inconnu']);
  assert.deepEqual(filterResources([amp, cab, unknown], { ...EMPTY_RESOURCE_FILTERS, ai: 'disabled', installation: 'confirmed' }).map(r => r.id), ['baffle']);
});
test('role filter uses explicit metadata and supports legacy role without name guessing', () => {
  const legacy = resource('ancien', { role: undefined, metadata: { gearType: 'cab' } });
  const namedCab = resource('Baffle Marshall', { role: undefined });
  assert.deepEqual(filterResources([legacy, namedCab], { ...EMPTY_RESOURCE_FILTERS, role: 'cab' }).map(r => r.id), ['ancien']);
  assert.deepEqual(filterResources([amp, cab, unknown], { ...EMPTY_RESOURCE_FILTERS, kind: 'nam', role: 'amp', query: 'vintage' }).map(r => r.id), ['ampli']);
});
test('device views separate declarations and preserve independently assigned same NAM/IR slot', () => {
  const files = deviceResources([amp, cab, unknown], 'valeton');
  assert.deepEqual(files.confirmed.map(value => value.resource.id), ['baffle']);
  assert.deepEqual(files.unconfirmed.map(value => value.resource.id), ['ampli']);
  assert.equal(deviceResources([amp, cab], 'headrush').confirmed[0].resource.id, 'ampli');
  assert.equal(bindingLocation({ target: 'valeton', slot: 8, fileName: 'Clean.nam', confirmed: false }), 'Slot 8 · Clean.nam');
  assert.equal(bindingLocation({ target: 'headrush', confirmed: false }), 'Emplacement à renseigner');
});
test('installation confirmation requires kind and valid file slot; AI is no prerequisite', () => {
  for (const slot of [0, 21, 1.5, NaN]) assert.equal(canConfirmBinding(cab, { target: 'valeton', slot, confirmed: false }), false);
  assert.equal(canConfirmBinding(cab, { target: 'valeton', slot: 20, confirmed: false }), true);
  assert.equal(canConfirmBinding(resource('x', { kind: 'unknown' }), { target: 'valeton', slot: 1, confirmed: false }), false);
  assert.equal(canConfirmBinding(cab, { target: 'headrush', fileName: ' ', confirmed: false }), false);
  assert.equal(canConfirmBinding(cab, { target: 'headrush', fileName: 'Cab.wav', confirmed: false }), false);
  assert.equal(canConfirmBinding(amp, { target: 'headrush', fileName: 'Neural Amp Modeler/User/../Clean.nam', confirmed: false }), false);
  assert.equal(canConfirmBinding(cab, { target: 'headrush', fileName: 'Impulse Responses/User/Cab.wav', confirmed: false }), true);
});
test('old IR role mismatch is visible instead of silently excluded from AI selection', () => {
  assert.match(resourceRoleIssue({ ...cab, role: 'amp_cab' }), /incompatible/);
  assert.equal(resourceRoleIssue(cab), '');
  assert.equal(resourceRoleIssue({ ...amp, role: 'amp_cab' }), '');
});
test('manual file choices remain independent from AI but require confirmed installation for native equipment', () => {
  assert.equal(resourceUsableForBlock(cab, { id: 'ir-loader' }, { requireInstalled: true }), true);
  assert.equal(resourceUsableForBlock(amp, { id: `valeton:3:${0x10000007}` }, { requireInstalled: true }), false);
  assert.equal(resourceUsableForBlock(amp, { id: 'headrush:Neural Amp Modeler' }, { requireInstalled: true }), true);
  assert.equal(resourceUsableForBlock(cab, { id: 'headrush:Neural Amp Modeler' }), false);
  assert.equal(resourceUsableForBlock(amp, { id: 'tone3000:nam' }), false);
});
test('rig library search includes linked files but does not match unrelated catalogue entries', () => {
  const rig = { id: 'rig', name: 'Blues', description: 'Chaud', kind: 'sound' as const, tags: [], notes: '', revision: 1,
    createdAt: '', updatedAt: '', blocks: [{ id: 'block', name: 'Capture', equipmentId: 'nam-player', enabled: true, settings: {}, resourceId: amp.id }] };
  assert.equal(rigMatchesQuery(rig, [amp, cab], 'blues reference'), true);
  assert.equal(rigMatchesQuery(rig, [amp, cab], 'clean 65.nam'), true);
  assert.equal(rigMatchesQuery(rig, [amp, cab], 'baffle'), false);
});
