import test from 'node:test';
import assert from 'node:assert/strict';
import { createResourceAliases, ResourceReferenceError } from '../electron/ai-resource-aliases.js';
import type { Equipment, Rig, ToneResource } from '../src/domain.js';

const NAM = 'headrush:Neural Amp Modeler', IR = 'headrush:IR';
const model = (id: string): Equipment => ({id, name: id, category: 'Capture', manufacturer: 'Fixture', description: 'Exact reader', parameters: [], targets: ['headrush']});
const equipment = [model(NAM), model(IR), model('headrush:Amp')];
const resource = (id: string, changes: Partial<ToneResource> = {}): ToneResource => ({id, name: id,
  description: `Description ${id}`, kind: 'nam', role: 'amp', aiEnabled: true, metadata: {},
  url: `https://example.test/${id}`, retrievedAt: '2026-10-25T10:00:00.000Z',
  bindings: [{target: 'headrush', confirmed: true, fileName: `Neural Amp Modeler/User/${id}.nam`}], ...changes});
const cabinet = (id: string): ToneResource => resource(id, {kind: 'ir', role: 'cab',
  bindings: [{target: 'headrush', confirmed: true, fileName: `Impulse Responses/${id}.wav`}]});
const block = (resourceId?: unknown, equipmentId = NAM, enabled = true): Record<string, unknown> =>
  ({equipmentId, enabled, settings: {Doubling: false}, ...(resourceId !== undefined ? {resourceId} : {})});
function issue(work: () => unknown): ResourceReferenceError {
  try { work(); } catch (error) { assert.ok(error instanceof ResourceReferenceError); return error; }
  assert.fail('Expected an exact resource-reference rejection');
}

test('aliases are stable under inventory reordering, keep every NAM/IR and separate eligible reader enums', () => {
  const inventory = [cabinet('cab-z'), resource('nam-z'), resource('nam-a'), resource('excluded', {aiEnabled: false})];
  const first = createResourceAliases(inventory, 'headrush', equipment), second = createResourceAliases([...inventory].reverse(), 'headrush', equipment);
  assert.deepEqual(first.entries, second.entries);
  assert.equal(first.entries.length, inventory.length);
  assert.deepEqual(first.entries.map(entry => [entry.resourceId, entry.alias]), [['cab-z', 'IR_001'], ['excluded', 'NAM_001'], ['nam-a', 'NAM_002'], ['nam-z', 'NAM_003']]);
  assert.deepEqual(first.aliasesByEquipmentId[NAM], ['NAM_002', 'NAM_003']);
  assert.deepEqual(first.aliasesByEquipmentId[IR], ['IR_001']);
  assert.deepEqual(first.aliasesByStage, {amp: ['NAM_002', 'NAM_003'], cab: ['IR_001']});
  first.aliasesByEquipmentId[NAM].push('NAM_001'); first.entries[0].resourceId = 'changed-outside';
  assert.equal(issue(() => first.decodeCandidate({blocks: [block('NAM_001')]})).issues[0].reason, 'ineligible');
});

test('encoding changes only structured resource references, leaves notes names URLs other IDs and opaque metadata intact', () => {
  const id = 'tone3000:83db', aliases = createResourceAliases([resource(id)], 'headrush', equipment);
  const input = {id, name: id, notes: `Use ${id}`, url: `https://example.test/${id}`,
    resources: [{id, name: id, description: id, metadata: {resourceId: id}}],
    excludedResources: [{id, name: id}], retainedResources: [{id, name: id}],
    rig: {id, blocks: [{id, equipmentId: NAM, resourceId: id, settings: {resourceId: id}}]},
    blockDecisions: [{alternatives: [{equipmentId: NAM, resourceId: id, reason: id}]}],
    resourceDecisions: [{stage: 'amp', consideredResourceIds: [id], reason: id}],
    resourcePolicy: {ampCandidateIds: [id], cabCandidateIds: [], ampCandidateIndices: [0]},
    resourceDefinitions: [[0, id]], resourceTextFragments: [id]};
  const original = structuredClone(input), encoded = aliases.encode(input) as typeof input;
  assert.deepEqual(input, original);
  assert.equal(encoded.resources[0].id, 'NAM_001'); assert.equal(encoded.excludedResources[0].id, 'NAM_001');
  assert.equal(encoded.retainedResources[0].id, 'NAM_001'); assert.equal(encoded.rig.blocks[0].resourceId, 'NAM_001');
  assert.equal(encoded.blockDecisions[0].alternatives[0].resourceId, 'NAM_001');
  assert.deepEqual(encoded.resourceDecisions[0].consideredResourceIds, ['NAM_001']);
  assert.deepEqual(encoded.resourcePolicy.ampCandidateIds, ['NAM_001']);
  assert.equal(encoded.id, id); assert.equal(encoded.rig.id, id); assert.equal(encoded.rig.blocks[0].id, id);
  assert.equal(encoded.name, id); assert.equal(encoded.notes, input.notes); assert.equal(encoded.url, input.url);
  assert.equal(encoded.resources[0].name, id); assert.equal(encoded.resources[0].description, id);
  assert.equal(encoded.resources[0].metadata.resourceId, id); assert.equal(encoded.rig.blocks[0].settings.resourceId, id);
  assert.deepEqual(encoded.resourceDefinitions, input.resourceDefinitions); assert.deepEqual(encoded.resourceTextFragments, input.resourceTextFragments);
});

test('chosen blocks, alternatives and stage decisions resolve exact aliases and canonical IDs without mutation', () => {
  const aliases = createResourceAliases([resource('a-83db'), resource('z-other'), cabinet('cab')], 'headrush', equipment);
  const input = {name: 'NAM_001', blocks: [block('NAM_001'), block('cab', IR)],
    blockDecisions: [{alternatives: [block('NAM_002')]}], resourceDecisions: [{stage: 'amp', consideredResourceIds: ['NAM_001', 'z-other']}], notes: 'NAM_001'};
  const original = structuredClone(input), decoded = aliases.decodeCandidate(input) as typeof input;
  assert.deepEqual(input, original);
  assert.equal(decoded.blocks[0].resourceId, 'a-83db'); assert.equal(decoded.blocks[1].resourceId, 'cab');
  assert.equal(decoded.blockDecisions[0].alternatives[0].resourceId, 'z-other');
  assert.deepEqual(decoded.resourceDecisions[0].consideredResourceIds, ['a-83db', 'z-other']);
  assert.equal(decoded.name, 'NAM_001'); assert.equal(decoded.notes, 'NAM_001');
});

test('transposed 83db/83bd, unknown alias and case differences reject with exact paths and permitted choices', () => {
  const aliases = createResourceAliases([resource('tone3000:83db')], 'headrush', equipment);
  for (const value of ['tone3000:83bd', 'NAM_999', 'nam_001', ' NAM_001', 1, null]) {
    const failure = issue(() => aliases.decodeCandidate({blocks: [block(value)]}));
    assert.deepEqual(failure.issues, [{path: 'blocks[0].resourceId', value, reason: 'unknown', allowedAliases: ['NAM_001']}]);
    assert.match(failure.message, /aucun identifiant approchant n’a été appliqué/);
    assert.ok(!failure.message.includes('blocks['));
  }
  const multiple = issue(() => aliases.decodeCandidate({blocks: [block('NAM_999')],
    blockDecisions: [{alternatives: [block('NAM_888')]}], resourceDecisions: [{stage: 'amp', consideredResourceIds: ['NAM_777']}]}));
  assert.deepEqual(multiple.issues.map(item => item.path), ['blocks[0].resourceId', 'blockDecisions[0].alternatives[0].resourceId', 'resourceDecisions[0].consideredResourceIds[0]']);
});

test('reader kind and decision musical stage stay authoritative', () => {
  const aliases = createResourceAliases([resource('amp'), resource('nam-cab', {role: 'cab'}), cabinet('cab')], 'headrush', equipment);
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('IR_001')]})).issues[0].reason, 'incompatible');
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('NAM_001', 'headrush:Amp')]})).issues[0].reason, 'incompatible');
  const wrongStage = issue(() => aliases.decodeCandidate({resourceDecisions: [{stage: 'amp', consideredResourceIds: ['IR_001', 'NAM_002']}]}));
  assert.deepEqual(wrongStage.issues.map(item => item.reason), ['incompatible', 'incompatible']);
  assert.deepEqual(aliases.decodeCandidate({resourceDecisions: [{stage: 'cab', consideredResourceIds: ['IR_001', 'NAM_002']}]}),
    {resourceDecisions: [{stage: 'cab', consideredResourceIds: ['cab', 'nam-cab']}]});
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block()]})).issues[0].reason, 'missing');
  assert.deepEqual(aliases.decodeCandidate({blocks: [block(undefined, NAM, false)]}), {blocks: [block(undefined, NAM, false)]});
  assert.equal(issue(() => aliases.decodeCandidate({blockDecisions: [{alternatives: [block(undefined, NAM, false)]}]})).issues[0].reason, 'missing');
});

test('duplicate IDs refuse preflight while canonical IDs resembling aliases cannot collide', () => {
  assert.throws(() => createResourceAliases([resource('same'), resource('same')], 'headrush', equipment), /identifiant unique/);
  const inventory = [resource('NAM_001'), resource('other')], aliases = createResourceAliases(inventory, 'headrush', equipment);
  assert.deepEqual(aliases.entries.map(entry => entry.alias), ['NAM_002', 'NAM_003']);
  assert.equal((aliases.decodeCandidate({blocks: [block('NAM_001')]}).blocks as Record<string, unknown>[])[0].resourceId, 'NAM_001');
  assert.equal((aliases.decodeCandidate({blocks: [block('NAM_002')]}).blocks as Record<string, unknown>[])[0].resourceId, 'NAM_001');
});

test('removal, revoked installation, newly enabled resources and additions cannot expand snapshot authority', () => {
  const inventory = [resource('amp'), resource('excluded', {aiEnabled: false})];
  const aliases = createResourceAliases(inventory, 'headrush', equipment);
  inventory[0].bindings[0].confirmed = false;
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('NAM_001')]})).issues[0].reason, 'incompatible');
  inventory[0].bindings[0].confirmed = true;
  inventory[1].aiEnabled = true;
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('NAM_002')]})).issues[0].reason, 'ineligible');
  inventory.splice(0, 1);
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('NAM_001')]})).issues[0].reason, 'unknown');
  inventory.push(resource('new'));
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('new')]})).issues[0].reason, 'unknown');
  inventory.push(resource('excluded'));
  assert.throws(() => aliases.decodeCandidate({blocks: []}), /devenu ambigu/);
});

test('retained excluded resources preserve exact occurrence and activation exceptions only in selected blocks', () => {
  const excluded = resource('old', {aiEnabled: false});
  const prior = [{...block('old'), id: 'old-block', name: 'Old', settings: {}, enabled: true}] as Rig['blocks'];
  const aliases = createResourceAliases([excluded], 'headrush', equipment, {previous: {blocks: prior}});
  assert.deepEqual(aliases.aliasesByEquipmentId[NAM], []);
  assert.equal((aliases.decodeCandidate({blocks: [block('NAM_001')]}).blocks as Record<string, unknown>[])[0].resourceId, 'old');
  const twice = issue(() => aliases.decodeCandidate({blocks: [block('NAM_001'), block('NAM_001')]}));
  assert.equal(twice.issues[0].path, 'blocks[1].resourceId');
  assert.equal(issue(() => aliases.decodeCandidate({blockDecisions: [{alternatives: [block('NAM_001')]}]})).issues[0].reason, 'ineligible');
  const disabled = createResourceAliases([excluded], 'headrush', equipment, {previous: {blocks: [{...prior[0], enabled: false}]}});
  assert.equal(issue(() => disabled.decodeCandidate({blocks: [block('NAM_001')]})).issues[0].reason, 'ineligible');
  assert.equal((disabled.decodeCandidate({blocks: [block('NAM_001', NAM, false)]}).blocks as Record<string, unknown>[])[0].resourceId, 'old');
  excluded.bindings[0].confirmed = false;
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('NAM_001')]})).issues[0].reason, 'incompatible');
});

test('a confirmed binding changing to another physical file or slot revokes the old request alias', () => {
  const inventory = [resource('amp')], aliases = createResourceAliases(inventory, 'headrush', equipment);
  inventory[0].bindings[0].fileName = 'Neural Amp Modeler/User/different-capture.nam';
  const changedFile = issue(() => aliases.decodeCandidate({blocks: [block('NAM_001')]}));
  assert.equal(changedFile.issues[0].reason, 'incompatible'); assert.deepEqual(changedFile.issues[0].allowedAliases, []);
  assert.deepEqual(issue(() => aliases.decodeCandidate({resourceDecisions: [{stage: 'amp', consideredResourceIds: ['NAM_001']}]})).issues[0].allowedAliases, []);
  const player = 'valeton:3:268435456', valeton = [resource('amp', {bindings: [{target: 'valeton', confirmed: true, slot: 1}]})];
  const gp = createResourceAliases(valeton, 'valeton', [model(player)]);
  valeton[0].bindings[0].slot = 2;
  assert.equal(issue(() => gp.decodeCandidate({blocks: [block('NAM_001', player)]})).issues[0].reason, 'incompatible');
});

test('Valeton enums use qualified exact native NAM/IR players and bound slots', () => {
  const namPlayer = 'valeton:3:268435456', irPlayer = 'valeton:6:168820736';
  const inventory = [resource('nam', {bindings: [{target: 'valeton', confirmed: true, slot: 1}]}),
    cabinet('ir'), resource('bad-slot', {bindings: [{target: 'valeton', confirmed: true, slot: 21}]})];
  inventory[1].bindings = [{target: 'valeton', confirmed: true, slot: 2}];
  const aliases = createResourceAliases(inventory, 'valeton', [model(namPlayer), model(irPlayer)]);
  assert.deepEqual(aliases.aliasesByEquipmentId[namPlayer], ['NAM_002']);
  assert.deepEqual(aliases.aliasesByEquipmentId[irPlayer], ['IR_001']);
  assert.equal((aliases.decodeCandidate({blocks: [block('NAM_002', namPlayer)]}).blocks as Record<string, unknown>[])[0].resourceId, 'nam');
  assert.equal(issue(() => aliases.decodeCandidate({blocks: [block('NAM_001', namPlayer)]})).issues[0].reason, 'incompatible');
});

test('reference and TONE3000 flows keep original identifiers and immutable source routing', () => {
  const candidate = {blocks: [block('embedded-source')], resourceDecisions: []};
  for (const target of ['reference', 'tone3000'] as const) {
    const aliases = createResourceAliases([], target, equipment);
    assert.deepEqual(aliases.entries, []); assert.deepEqual(aliases.decodeCandidate(candidate), candidate);
    assert.deepEqual(aliases.encode(candidate), candidate); assert.notEqual(aliases.encode(candidate), candidate);
  }
});
