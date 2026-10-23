import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichResources, inspectNamEvidence, type ResourceEnrichment } from '../electron/resource-enrichment.js';
import evidence from '../electron/resource-evidence.json' with { type: 'json' };
import type { ToneResource } from '../src/domain.js';

function resource(name: string, kind: 'nam' | 'ir' = 'nam', folder = kind === 'nam' ? 'Neural Amp Modeler/User' : 'Impulse Responses/User'): ToneResource {
  return { id: `test:${name}`, name, kind, description: '', role: 'unknown', url: '', metadata: {}, retrievedAt: '2026-10-23T10:00:00Z', revision: 3, aiEnabled: false,
    bindings: [{ target: 'headrush', fileName: `${folder}/${name}`, confirmed: true, notes: 'User confirmation' }] };
}
const info = (r: ToneResource) => r.metadata.enrichment as ResourceEnrichment;

test('all 427 observed paths have factual evidence without corrupt Unicode or model weights', () => {
  assert.equal(evidence.records.length, 427);
  assert.equal(new Set(evidence.records.map(record => record.match.headrushPath)).size, 427);
  assert.equal(evidence.records.filter(record => record.match.kind === 'nam').length, 37);
  assert.equal(evidence.records.filter(record => record.match.kind === 'ir').length, 390);
  const json = JSON.stringify(evidence);
  assert.equal(json.includes('\uFFFD'), false);
  assert.equal(/"(?:weights|config|api_key|access_token)"/.test(json), false);
  for (const record of evidence.records) {
    assert.ok(record.description.length > 30 && record.description.length < 6000);
    assert.ok(record.assertions.some(assertion => assertion.source === 'inventory'));
    if (record.role !== 'unknown') assert.equal(record.status, 'documented');
  }
});

test('known metadata enriches roles without changing preferences or claiming hardware byte identity', () => {
  const before = resource('MarshallJCM800.nam');
  const first = enrichResources([before]); const after = first.resources[0];
  assert.equal(after.role, 'amp'); assert.match(after.description, /1989 Marshall JCM800 2203/);
  assert.equal(info(after).classification.status, 'documented'); assert.equal(info(after).fileIdentityVerified, false);
  assert.deepEqual(after.bindings, before.bindings); assert.equal(after.aiEnabled, false); assert.equal(after.revision, 3);
  assert.equal(before.role, 'unknown'); assert.equal(before.description, '');
  assert.equal(enrichResources(first.resources).report.changed, 0);
  assert.deepEqual(enrichResources(first.resources).resources, first.resources);
});

test('Bogner conflicts and partial poweramp with cabinet remain unknown', () => {
  const before = [resource('BognerUberLead.nam'), resource('_POW_ JCM800-2203-MODIFIED EL34 Juice _06 - SM58.nam', 'nam', 'Neural Amp Modeler/Tone 3000')];
  const result = enrichResources(before).resources;
  assert.equal(result[0].role, 'unknown'); assert.equal(info(result[0]).classification.status, 'conflict');
  assert.match(result[0].description, /contradictoires/);
  assert.equal(result[1].role, 'unknown'); assert.match(result[1].description, /préampli/);
});

test('bare names or arbitrary IR directories do not establish cabinet or capture type', () => {
  for (const before of [resource('Marshall AMP DI NoCab.nam'), resource('Room.wav', 'ir'), resource('Mic414.wav', 'ir'), resource('Hall.wav', 'ir', 'Impulse Responses/HeadRush/Fawn212')]) {
    const after = enrichResources([before]).resources[0];
    assert.equal(after.role, 'unknown'); assert.equal(info(after).classification.status, 'unknown');
  }
  const cabinetRoom = enrichResources([resource('Fawn212_121_Room.wav', 'ir', 'Impulse Responses/HeadRush/Fawn212')]).resources[0];
  assert.equal(cabinetRoom.role, 'cab'); assert.match(cabinetRoom.description, /Vox 2x12/);
  assert.ok(info(cabinetRoom).classification.evidence.some(e => e.source === 'manufacturer'));
  assert.ok(info(cabinetRoom).classification.evidence.some(e => e.source === 'filename' && e.confidence === 'inferred'));
});

test('manual roles and descriptions win even when unknown or empty', () => {
  const before = { ...resource('MarshallJCM800.nam'), description: '', metadata: { roleUserConfirmed: true, descriptionUserConfirmed: true } };
  const after = enrichResources([before]).resources[0];
  assert.equal(after.role, 'unknown'); assert.equal(after.description, ''); assert.equal(after.aiEnabled, false);
  assert.equal(info(after).classification.role, 'amp');
  const edited = { ...enrichResources([resource('MarshallJCM800.nam')]).resources[0], role: 'unknown' as const, description: 'Mon réglage personnel' };
  const preserved = enrichResources([edited]).resources[0];
  assert.equal(preserved.role, 'unknown'); assert.equal(preserved.description, edited.description);
  const explicit = { ...resource('MarshallJCM800.nam'), role: 'amp_cab' as const };
  assert.equal(enrichResources([explicit]).resources[0].role, 'amp_cab');
});

test('hash imports retain only NAM metadata and survive restart with persisted evidence', () => {
  const raw = Buffer.from(JSON.stringify({ metadata: { name: 'Private capture', gear_type: 'amp', gear_make: 'Test amp', tone_type: 'crunch', access_token: 'DO-NOT-COPY' }, weights: ['DO-NOT-COPY'], config: { prompt: 'DO-NOT-COPY' } }));
  const record = inspectNamEvidence(raw), digest = record.match.sha256!;
  assert.equal(JSON.stringify(record).includes('DO-NOT-COPY'), false);
  const before: ToneResource = { ...resource('my-file.nam'), description: 'Fichier conservé localement. Rôle sonore et compatibilité à renseigner et vérifier.',
    metadata: { namEvidence: record }, localFile: { sha256: digest, byteLength: raw.length, fileName: 'my-file.nam', format: 'nam' } };
  const first = enrichResources([before], [record]); const after = first.resources[0];
  assert.equal(after.role, 'amp'); assert.equal(info(after).fileIdentityVerified, true); assert.match(after.description, /Test amp/);
  assert.equal(enrichResources(first.resources).report.changed, 0);
  const mismatched = { ...before, metadata: { namEvidence: { ...record, match: { kind: 'nam', sha256: 'a'.repeat(64) } } } };
  assert.equal(enrichResources([mismatched]).resources[0].role, 'unknown');
});

test('preamp, pedal and studio metadata never masquerade as complete amps; invalid containers fail', () => {
  for (const gear_type of ['preamp', 'pedal', 'pedal_amp', 'studio', 'poweramp', 'T3K-Null']) {
    assert.equal(inspectNamEvidence(Buffer.from(JSON.stringify({ metadata: { gear_type } }))).role, 'unknown');
  }
  assert.throws(() => inspectNamEvidence(Buffer.from('[]')), /objet JSON/);
  assert.throws(() => inspectNamEvidence(Buffer.from('{broken')), /JSON/);
});

test('page metadata stays idempotent including empty source descriptions', () => {
  for (const description of ['', 'Description de la page']) {
    const before = { ...resource('My page'), id: 'tone3000:42', url: 'https://www.tone3000.com/tones/test-42', description, metadata: { source: 'tone3000-api-v1', gearType: 'amp' } };
    const first = enrichResources([before]);
    assert.equal(first.resources[0].role, 'amp');
    assert.equal(enrichResources(first.resources).report.changed, 0);
  }
});

test('unrelated local hash cannot inherit evidence from a familiar hardware pathname', () => {
  const before = { ...resource('MarshallJCM800.nam'), localFile: { sha256: 'a'.repeat(64), byteLength: 123, fileName: 'MarshallJCM800.nam', format: 'nam' as const } };
  const after = enrichResources([before]).resources[0];
  assert.equal(after.role, 'unknown'); assert.equal(info(after).fileIdentityVerified, false);
});

test('complete bundled evidence is deterministic across a second pass', () => {
  const before = evidence.records.map(record => {
    const path = record.match.headrushPath;
    return resource(path.split('/').at(-1)!, record.match.kind as 'nam' | 'ir', path.slice(0, path.lastIndexOf('/')));
  });
  const first = enrichResources(before), second = enrichResources(first.resources);
  assert.equal(second.report.changed, 0); assert.deepEqual(second.resources, first.resources);
  assert.equal(first.report.conflicts, 1); assert.equal(first.report.total, 427);
});
