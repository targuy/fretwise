import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Rig } from '../src/domain.js';
import { makeBlock, newRig } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { buildAIContext, contentHash, generationContextSnapshots } from '../electron/ai-context.js';
import { parseProviderResponse } from '../electron/ai.js';
import { GenerationTraceVault, generationTraceSummary, rigGenerationHash, type GenerationTrace } from '../electron/generation-trace.js';
import { recoverResearchEvidence } from '../electron/research-provenance.js';
import type { ResearchReceipt } from '../electron/research-cache.js';

const date = '2026-01-01T12:00:00.000Z';
const researchDate = '2025-12-01T10:00:00.000Z';
const sources = ['https://example.org/original-interview', 'https://example.org/session-notes'];
const research = JSON.stringify({notes: 'Complete original evidence and uncertainty. No recording was auditioned.',
  references: ['First documented amplifier', 'Uncertain second amplifier'], blocks: [{settings: {Gain: 4.25}}]});
function envelope(searched = true, text = research): string {
  return JSON.stringify({status: 'completed', output: [
    ...(searched ? [{type: 'web_search_call', status: 'completed', action: {sources: sources.map(url => ({url}))}}] : []),
    {type: 'message', content: [{type: 'output_text', text}]},
  ]});
}
function fixture(searched = true): {rig: Rig; trace: GenerationTrace} {
  const rig = {...newRig(), name: 'Historical musical design', description: 'Documented dry British rhythm',
    notes: 'Evidence remains dated. https://example.org/ordinary-user-note',
    blocks: [makeBlock(REFERENCE_CATALOG.find(item => item.id === 'marshall-jcm800')!)]};
  const context = buildAIContext({description: 'Research this musical subject', kind: rig.kind, language: 'fr',
    target: 'reference', equipment: REFERENCE_CATALOG, resources: []});
  const raw = envelope(searched);
  const trace: GenerationTrace = {schemaVersion: 'rigstudio.generation.v1', id: randomUUID(), createdAt: date,
    provider: 'openai', model: 'gpt-6-luna', target: 'reference', status: 'accepted', rigId: rig.id,
    rigSha256: rigGenerationHash(rig), validation: {schema: true, native: false},
    request: {instructions: 'Full original instructions', prompt: context.prompt, payload: {}},
    response: {raw, sources: [...sources], httpStatus: 200, sha256: contentHash(raw)}, manifest: context.manifest,
    snapshots: generationContextSnapshots(REFERENCE_CATALOG, []),
    selection: {blocks: rig.blocks, blockDecisions: [], resourceDecisions: []}};
  rig.generationTrace = generationTraceSummary(trace);
  return {rig, trace};
}
const recover = (value: ReturnType<typeof fixture>) => recoverResearchEvidence(value.rig, async () => value.trace, parseProviderResponse);
const savedReceipt = (): ResearchReceipt => ({subjectKey: 'd'.repeat(64), researchedAt: researchDate, responseText: research, sources: [...sources]});
function reusedFixture(receipt: unknown = savedReceipt()): ReturnType<typeof fixture> {
  const value = fixture(false);
  value.trace.request.prompt = JSON.stringify({...JSON.parse(value.trace.request.prompt), researchEvidence: receipt});
  return value;
}

test('unchanged saved rig recovers full historical research after restart without renewing its date', async () => {
  const value = fixture(), before = structuredClone(value), directory = await mkdtemp(join(tmpdir(), 'rigstudio-research-proof-'));
  try {
    await new GenerationTraceVault(directory).save(value.trace);
    const restarted = new GenerationTraceVault(directory);
    const result = await recoverResearchEvidence(value.rig, id => restarted.read(id), parseProviderResponse);
    assert.deepEqual(result, {subjectKey: contentHash({researchTraceId: value.trace.id}), researchedAt: date, responseText: research, sources});
    assert.ok(Date.now() - Date.parse(result!.researchedAt) > 30 * 60 * 1000, 'Historical source evidence does not expire with the in-memory cache');
    result!.sources.push('https://example.org/untrusted-added-later');
    assert.deepEqual((await recover(value))!.sources, sources);
    assert.deepEqual(value, before, 'Neither attached rig nor immutable trace is rewritten');
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('database revision and timestamps do not change musical fingerprint, but content edits do', async () => {
  const value = fixture();
  value.rig.revision += 1; value.rig.updatedAt = new Date().toISOString();
  assert.ok(await recover(value));
  for (const mutate of [
    (rig: Rig) => {rig.name += ' another song';},
    (rig: Rig) => {rig.description += ' new intent';},
    (rig: Rig) => {rig.notes += ' new musical evidence';},
    (rig: Rig) => {rig.tags.push('different style');},
    (rig: Rig) => {rig.blocks[0].settings.preamp = 9;},
  ]) {
    const changed = structuredClone(value); mutate(changed.rig);
    assert.equal(await recover(changed), undefined);
  }
});

test('forged or mismatched trace summaries never promote attached research', async () => {
  const mutations: Array<(value: ReturnType<typeof fixture>) => void> = [
    value => {value.rig.generationTrace!.id = randomUUID();},
    value => {value.rig.generationTrace!.id = '../outside';},
    value => {value.rig.generationTrace!.createdAt = researchDate;},
    value => {value.rig.generationTrace!.provider = 'anthropic';},
    value => {value.rig.generationTrace!.model = 'different-model';},
    value => {value.rig.generationTrace!.catalogueSha256 = 'a'.repeat(64);},
    value => {value.rig.generationTrace!.resourcesSha256 = 'b'.repeat(64);},
    value => {value.rig.generationTrace!.rigSha256 = 'c'.repeat(64);},
    value => {value.rig.generationTrace!.variant = 'nam';},
    value => {value.trace.rigId = randomUUID();},
    value => {value.trace.rigSha256 = 'c'.repeat(64);},
    value => {value.trace.status = 'rejected';},
    value => {value.trace.response.redacted = true;},
    value => {value.trace.response.httpStatus = 429;},
    value => {value.trace.response.sha256 = 'f'.repeat(64);},
  ];
  for (const mutate of mutations) {
    const value = fixture(); mutate(value); let parsed = 0;
    assert.equal(await recoverResearchEvidence(value.rig, async () => value.trace, (...args) => {parsed++; return parseProviderResponse(...args);}), undefined);
    assert.equal(parsed, 0, 'Identity and archive integrity are checked before treating provider output as evidence');
  }
});

test('missing archives, invalid provider JSON and freeform source notes are ordinary misses without network', async () => {
  const value = fixture(); let reads = 0, parsed = 0;
  assert.equal(await recoverResearchEvidence(value.rig, async () => {reads++; throw new Error('ENOENT');}, () => {parsed++; throw new Error('Unexpected parser');}), undefined);
  assert.equal(reads, 1); assert.equal(parsed, 0);
  delete value.rig.generationTrace;
  assert.equal(await recoverResearchEvidence(value.rig, async () => {reads++; return value.trace;}, parseProviderResponse), undefined);
  assert.equal(reads, 1, 'Notes containing source URLs do not even trigger an archive lookup');
  const malformed = fixture(); malformed.trace.response.raw = '{malformed';
  malformed.trace.response.sha256 = contentHash(malformed.trace.response.raw);
  assert.equal(await recover(malformed), undefined);
  const noSearch = fixture(false);
  assert.equal(await recover(noSearch), undefined, 'Accepted response and user-written URLs alone do not prove a search');
});

test('reused evidence retains its full text, exact original URLs and original research date', async () => {
  const value = reusedFixture(), requirements: boolean[] = [];
  const result = await recoverResearchEvidence(value.rig, async () => value.trace, (...args) => {
    requirements.push(args[2]); return parseProviderResponse(...args);
  });
  assert.deepEqual(requirements, [true, false]);
  assert.deepEqual(result, savedReceipt());
  assert.notEqual(result!.researchedAt, value.trace.createdAt);
  assert.equal(result!.responseText, research);
});

test('accepted targeted correction keeps attached original research through archive restart', async () => {
  const value = fixture(false), proof = savedReceipt(), directory = await mkdtemp(join(tmpdir(), 'rigstudio-corrected-research-'));
  value.trace.response.raw = envelope(false, JSON.stringify({resourceFixes: [{path: 'blocks[0].resourceId', resourceId: 'NAM_001'}]}));
  value.trace.response.sha256 = contentHash(value.trace.response.raw);
  value.trace.request.prompt = JSON.stringify({resourceCorrection: {previousTraceId: randomUUID(), issues: []}});
  value.trace.researchEvidence = proof;
  try {
    await new GenerationTraceVault(directory).save(value.trace);
    const restarted = new GenerationTraceVault(directory);
    assert.deepEqual(await recoverResearchEvidence(value.rig, id => restarted.read(id), parseProviderResponse), proof);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('attached trace receipt takes precedence while invalid attached data can use valid historical prompt evidence', async () => {
  const value = reusedFixture(), attached = {...savedReceipt(), researchedAt: '2025-11-01T10:00:00.000Z', responseText: 'Complete original archive, preserved before correction.'};
  value.trace.researchEvidence = attached;
  assert.deepEqual(await recover(value), attached);
  value.trace.researchEvidence = {...attached, researchedAt: 'invalid'};
  assert.deepEqual(await recover(value), savedReceipt());
  value.trace.request.prompt = '{}';
  assert.equal(await recover(value), undefined);
});

test('invalid reused evidence is rejected whole, never truncated, normalized or refreshed', async () => {
  const valid = savedReceipt(), cases: unknown[] = [
    null, [], {...valid, subjectKey: 'invented'}, {...valid, responseText: ''}, {...valid, responseText: 7},
    {...valid, responseText: 'x'.repeat(512 * 1024)}, {...valid, sources: []}, {...valid, sources: [7]},
    {...valid, sources: ['http://example.org/plaintext']}, {...valid, sources: ['javascript:alert(1)']},
    {...valid, sources: ['https://user:password@example.org/secret']},
    {...valid, sources: ['https://example.org/ambiguous\n-url']},
    {...valid, sources: Array.from({length: 21}, (_, index) => `https://example.org/${index}`)},
    {...valid, researchedAt: 'not-a-date'}, {...valid, researchedAt: new Date(Date.now() + 86400000).toISOString()},
    {...valid, researchedAt: '2026-01-02T00:00:00.000Z'},
  ];
  for (const receipt of cases) assert.equal(await recover(reusedFixture(receipt)), undefined);
  const incomplete = reusedFixture();
  incomplete.trace.response.raw = JSON.stringify({status: 'incomplete', output: []});
  incomplete.trace.response.sha256 = contentHash(incomplete.trace.response.raw);
  assert.equal(await recover(incomplete), undefined, 'An incomplete provider envelope cannot promote input evidence');
  incomplete.trace.response.raw = JSON.stringify({status: 'completed', output: []});
  incomplete.trace.response.sha256 = contentHash(incomplete.trace.response.raw);
  incomplete.trace.researchEvidence = savedReceipt();
  assert.equal(await recover(incomplete), undefined, 'An empty provider response cannot promote an attached receipt');
});

test('actual search needs bounded HTTPS citations and a nonfuture trace date', async () => {
  for (const invalid of [[], ['http://example.org/source'], Array.from({length: 21}, (_, index) => `https://example.org/${index}`)]) {
    const value = fixture();
    assert.equal(await recoverResearchEvidence(value.rig, async () => value.trace, () => ({text: research, sources: invalid})), undefined);
  }
  const large = fixture();
  assert.equal(await recoverResearchEvidence(large.rig, async () => large.trace, () => ({text: 'x'.repeat(512 * 1024), sources})), undefined);
  const future = fixture(); future.trace.createdAt = new Date(Date.now() + 86400000).toISOString();
  future.rig.generationTrace = generationTraceSummary(future.trace);
  assert.equal(await recover(future), undefined);
});
