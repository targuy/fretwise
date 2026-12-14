import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, symlink, link } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AIUsageLedger, AI_USAGE_PRICING_VERSION, summarizeAIUsage, usageAttemptFromTrace } from '../electron/ai-usage.js';
import type { GenerationTrace } from '../electron/generation-trace.js';

function receipt(options: { model?: string; tier?: string; usage?: unknown; tools?: unknown; toolUsage?: unknown; status?: 'accepted' | 'rejected'; payload?: Record<string, unknown>; responseId?: string; raw?: string } = {}): GenerationTrace {
  const model = options.model ?? 'gpt-6-luna';
  const body = {id: options.responseId ?? `resp_${randomUUID()}`, model, service_tier: options.tier ?? 'default',
    usage: options.usage === undefined ? {input_tokens: 12000, input_tokens_details: {cached_tokens: 1000, cache_write_tokens: 8000,
      cache_write_tokens_details: {ttl_30m_tokens: 8000, ttl_12h_tokens: 0}}, output_tokens: 2000, output_tokens_details: {reasoning_tokens: 1500}} : options.usage,
    tool_usage: options.toolUsage ?? {web_search: {num_requests: 0}}, output: []};
  // Deliberately omit unrelated schema snapshots: accounting never accesses their content.
  return {id: randomUUID(), createdAt: '2026-10-25T15:00:00.000Z', provider: 'openai', model,
    target: 'headrush', variant: 'internal', status: options.status ?? 'accepted',
    request: {instructions: 'DO NOT PERSIST THIS PROMPT', prompt: 'private input', payload: {tools: options.tools ?? [], ...options.payload}},
    response: {raw: options.raw ?? JSON.stringify(body), sources: [], httpStatus: 200},
  } as unknown as GenerationTrace;
}
async function fixture(work: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'rigstudio-ai-usage-'));
  try { await work(directory); } finally { await rm(directory, {recursive: true, force: true}); }
}

test('cost partitions cache reads/writes and includes reasoning only inside output', () => {
  const result = usageAttemptFromTrace(receipt());
  assert.equal(result.usage.ordinaryInputTokens, 3000);
  assert.equal(result.usage.reasoningTokens, 1500);
  assert.equal(result.estimatedUsd, .00231);
  assert.equal(result.pricingVersion, AI_USAGE_PRICING_VERSION);
  assert.equal(result.usageStatus, 'reported');
  assert.equal(summarizeAIUsage([result, result]).knownEstimatedUsd, .00462);
});

test('mixed cache lifetimes and search are priced once at actual model rates', () => {
  const usage = {input_tokens: 10000, input_tokens_details: {cached_tokens: 1000, cache_write_tokens: 6000,
    cache_write_tokens_details: {ttl_30m_tokens: 2000, ttl_12h_tokens: 4000}}, output_tokens: 2000, output_tokens_details: {reasoning_tokens: 0}};
  const attempt = usageAttemptFromTrace(receipt({model: 'gpt-5.6-terra', usage, toolUsage: {web_search: {num_requests: 2}}}));
  assert.equal(attempt.estimatedUsd, .0752);
  assert.equal(attempt.usage.cacheWrite12hTokens, 4000);
});

test('fast and flex pricing applies long context multipliers but not to web search fees', () => {
  const usage = {input_tokens: 300000, input_tokens_details: {cached_tokens: 0, cache_write_tokens: 0}, output_tokens: 1000, output_tokens_details: {reasoning_tokens: 500}};
  const options = {model: 'gpt-6.1-sol', usage, toolUsage: {web_search: {num_requests: 2}}};
  assert.equal(usageAttemptFromTrace(receipt({...options, tier: 'fast'})).estimatedUsd, 2.45);
  assert.equal(usageAttemptFromTrace(receipt({...options, tier: 'flex'})).estimatedUsd, .6275);
  const boundary = {...usage, input_tokens: 272000};
  assert.equal(usageAttemptFromTrace(receipt({...options, usage: boundary})).estimatedUsd, .574);
});

test('missing write lifetime uses an explicit visible request assumption, mixed overrides stay unknown', () => {
  const usage = {input_tokens: 12000, input_tokens_details: {cached_tokens: 1000, cache_write_tokens: 8000}, output_tokens: 2000, output_tokens_details: {reasoning_tokens: 1500}};
  const normal = usageAttemptFromTrace(receipt({usage}));
  assert.equal(normal.estimatedUsd, .00231);
  assert.ok(normal.assumptions.includes('cache_write_30m_from_request_default'));
  const long = usageAttemptFromTrace(receipt({usage, payload: {prompt_cache_options: {ttl: '12h'}}}));
  assert.equal(long.usage.cacheWrite12hTokens, 8000);
  assert.equal(long.estimatedUsd, .00331);
  const mixed = usageAttemptFromTrace(receipt({usage, payload: {input: [{role: 'developer', content: [{type: 'input_text', prompt_cache_breakpoint: {ttl: '12h'}}]}]}}));
  assert.equal(mixed.estimatedUsd, null);
  assert.ok(mixed.unknownReasons.includes('cache_write_lifetime_unreported'));
});

test('unknown model, tier, missing tool count and invalid numeric partitions never become free calls', () => {
  assert.equal(usageAttemptFromTrace(receipt({model: 'gpt-future'})).estimatedUsd, null);
  assert.equal(usageAttemptFromTrace(receipt({tier: 'unrecognized'})).estimatedUsd, null);
  const search = usageAttemptFromTrace(receipt({tools: [{type: 'web_search'}], toolUsage: {}}));
  assert.equal(search.usage.searchCalls, null); assert.equal(search.estimatedUsd, null);
  assert.equal(usageAttemptFromTrace(receipt({toolUsage: {web_search: {num_requests: 0}, image_gen: {output_tokens: 1}}})).estimatedUsd, null);
  for (const usage of [
    {input_tokens: 2, input_tokens_details: {cached_tokens: 3, cache_write_tokens: 0}, output_tokens: 1},
    {input_tokens: -1, output_tokens: 1},
    {input_tokens: 5, input_tokens_details: {cached_tokens: 0, cache_write_tokens: 3, cache_write_tokens_details: {ttl_30m_tokens: 1, ttl_12h_tokens: 1}}, output_tokens: 1},
    {input_tokens: 5, output_tokens: 1, output_tokens_details: {reasoning_tokens: 2}},
    {input_tokens: '12000', output_tokens: 1},
  ]) {
    const attempt = usageAttemptFromTrace(receipt({usage}));
    assert.equal(attempt.estimatedUsd, null); assert.equal(attempt.usageStatus, 'unknown');
    assert.ok(attempt.unknownReasons.includes('usage_invalid'));
  }
});

test('timeout and redacted receipt remain explicit unknown costs', () => {
  for (const trace of [receipt({raw: ''}), receipt({usage: null}), {...receipt(), response: {...receipt().response, redacted: true}}]) {
    const attempt = usageAttemptFromTrace(trace);
    assert.equal(attempt.estimatedUsd, null); assert.equal(summarizeAIUsage([attempt]).costStatus, 'unknown');
  }
});

/** A Messages API envelope: Anthropic reports tier, region and server tools inside usage. */
function claudeReceipt(usage: Record<string, unknown>, options: {model?: string; payload?: Record<string, unknown>; content?: unknown[]} = {}): GenerationTrace {
  const model = options.model ?? 'claude-sonnet-4-6', trace = receipt({model, payload: options.payload});
  return {...trace, provider: 'anthropic', response: {...trace.response,
    raw: JSON.stringify({id: 'msg_01', type: 'message', model, content: options.content ?? [], stop_reason: 'end_turn', usage})}} as GenerationTrace;
}
const CACHED_RESEARCH = {input_tokens: 7880, cache_creation_input_tokens: 156787, cache_read_input_tokens: 136504,
  cache_creation: {ephemeral_5m_input_tokens: 156787, ephemeral_1h_input_tokens: 0}, output_tokens: 3448,
  service_tier: 'standard', inference_geo: 'global', speed: 'standard', server_tool_use: {web_search_requests: 2, web_fetch_requests: 0}};

test('Claude receipts price uncached input, cache writes and reads, output and searches separately', () => {
  // Usage of two real reference generations, before and after prompt caching.
  const cached = usageAttemptFromTrace(claudeReceipt(CACHED_RESEARCH));
  assert.equal(cached.usage.inputTokens, 301171); assert.equal(cached.usage.ordinaryInputTokens, 7880);
  assert.equal(cached.usage.cacheWrite30mTokens, null, 'Claude writes are never labelled with OpenAI lifetimes');
  assert.equal(cached.estimatedUsd, .72426245);
  assert.deepEqual(cached.unknownReasons, []);
  const uncached = usageAttemptFromTrace(claudeReceipt({...CACHED_RESEARCH, input_tokens: 303072, cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0, cache_creation: {ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0}, output_tokens: 3275,
    server_tool_use: {web_search_requests: 1, web_fetch_requests: 0}}));
  assert.equal(uncached.estimatedUsd, .968341);
  assert.equal(summarizeAIUsage([cached, uncached]).knownEstimatedUsd, 1.69260345);
});

test('Claude one-hour writes, US residency and dated snapshots use their published rates', () => {
  const usage = {input_tokens: 1000, cache_creation_input_tokens: 3000, cache_read_input_tokens: 0,
    cache_creation: {ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000}, output_tokens: 100};
  // 1000*3 + 1000*3.75 + 2000*6 + 100*15 = 20250 per million.
  assert.equal(usageAttemptFromTrace(claudeReceipt(usage)).estimatedUsd, .02025);
  // Residency multiplies tokens (1.1x) but never the search fee.
  assert.equal(usageAttemptFromTrace(claudeReceipt({...usage, inference_geo: 'us', server_tool_use: {web_search_requests: 1}})).estimatedUsd, .032275);
  assert.equal(usageAttemptFromTrace(claudeReceipt(usage, {model: 'claude-sonnet-4-5-20250929'})).estimatedUsd, .02025);
  const plain = usageAttemptFromTrace(claudeReceipt({input_tokens: 100, cache_read_input_tokens: 200, cache_creation_input_tokens: 300, output_tokens: 50}));
  assert.equal(plain.usage.searchCalls, 0, 'No search tool requested or observed');
  assert.equal(plain.estimatedUsd, .002235);
  assert.ok(plain.assumptions.includes('cache_write_5m_from_request_default'));
  assert.ok(plain.assumptions.includes('service_tier_assumed_standard'));
});

test('Claude receipts outside the published standard rates never become free calls', () => {
  const unknown = (trace: GenerationTrace, reason: string): void => {
    const attempt = usageAttemptFromTrace(trace);
    assert.equal(attempt.estimatedUsd, null, reason); assert.ok(attempt.unknownReasons.includes(reason), reason);
  };
  unknown(claudeReceipt(CACHED_RESEARCH, {model: 'claude-haiku-5-5'}), 'model_price_unavailable');
  unknown(claudeReceipt({...CACHED_RESEARCH, service_tier: 'priority'}), 'service_tier_price_unavailable');
  unknown(claudeReceipt({...CACHED_RESEARCH, speed: 'fast'}), 'speed_price_unavailable');
  unknown(claudeReceipt({...CACHED_RESEARCH, inference_geo: 'eu'}), 'inference_geo_price_unavailable');
  unknown(claudeReceipt({...CACHED_RESEARCH, server_tool_use: {web_search_requests: 1, code_execution_requests: 1}}), 'unpriced_tool_usage');
  unknown(claudeReceipt({...CACHED_RESEARCH, cache_creation: {ephemeral_5m_input_tokens: 1, ephemeral_1h_input_tokens: 1}}), 'usage_invalid');
  const {server_tool_use: _searches, cache_creation: _writes, ...bare} = CACHED_RESEARCH;
  unknown(claudeReceipt(bare, {payload: {tools: [{type: 'web_search_20250305', name: 'web_search'}]}}), 'cost_usage_incomplete');
  unknown(claudeReceipt(bare, {content: [{type: 'web_search_tool_result'}]}), 'cost_usage_incomplete');
  unknown(claudeReceipt({...bare, server_tool_use: {web_search_requests: 0}}, {payload: {system: [{type: 'text', text: 'rules',
    cache_control: {type: 'ephemeral', ttl: '1h'}}]}}), 'cache_write_lifetime_unreported');
});

test('action is durable before work, contains all variants/corrections and no prompt or raw response', async () => fixture(async directory => {
  const ledger = new AIUsageLedger(directory);
  const output = await ledger.runAction({kind: 'adaptation', target: 'headrush'}, async () => {
    const names = await readdir(directory), pending = JSON.parse(await readFile(join(directory, names[0]), 'utf8'));
    assert.equal(pending.status, 'running'); assert.equal(pending.totals.costStatus, 'unknown');
    const first = receipt(), second = receipt({status: 'rejected'}), third = receipt(); third.variant = 'nam';
    await ledger.recordTrace(first); await ledger.recordTrace(second); await ledger.recordTrace(third);
    await ledger.recordTrace(first);
    await ledger.recordTrace({...first, id: randomUUID()});
    return 'done';
  });
  assert.equal(output, 'done');
  const [action] = await ledger.list(); assert.equal(action.attempts.length, 3); assert.equal(action.status, 'completed');
  assert.equal(action.totals.knownEstimatedUsd, .00693); assert.equal(action.totals.rejectedAttempts, 1);
  assert.equal(action.totals.costStatus, 'estimated');
  const stored = await readFile(join(directory, `${action.id}.json`), 'utf8');
  assert.ok(!stored.includes('private input')); assert.ok(!stored.includes('DO NOT PERSIST')); assert.ok(!stored.includes('payload'));
  assert.deepEqual(await new AIUsageLedger(directory).list(), [action]);
}));

test('unknown attempts produce a partial known subtotal and failure without receipts cannot assert zero', async () => fixture(async directory => {
  const ledger = new AIUsageLedger(directory);
  await ledger.runAction({kind: 'adaptation', target: 'headrush'}, async () => {
    await ledger.recordTrace(receipt()); await ledger.recordTrace(receipt({usage: null, status: 'rejected'})); return false;
  }, () => 'partial');
  const first = (await ledger.list())[0]; assert.equal(first.totals.costStatus, 'partial');
  assert.equal(first.totals.knownEstimatedUsd, .00231); assert.equal(first.totals.unknownCostAttempts, 1);
  await assert.rejects(ledger.runAction({kind: 'generation', target: 'reference'}, async () => {throw new Error('connection unavailable');}), /connection/);
  const failed = (await ledger.list()).find(action => action.status === 'failed')!;
  assert.equal(failed.totals.costStatus, 'unknown'); assert.equal(failed.unrecordedAttemptsPossible, true);
  assert.equal(failed.totals.knownEstimatedUsd, 0); assert.equal(failed.totals.unknownCostAttempts, 1);
}));

test('concurrent asynchronous contexts never mix actions and nested actions are refused', async () => fixture(async directory => {
  const ledger = new AIUsageLedger(directory);
  let release!: () => void; const gate = new Promise<void>(resolve => {release = resolve;});
  const first = ledger.runAction({kind: 'generation', target: 'reference'}, async () => {
    await gate; await ledger.recordTrace(receipt());
    await assert.rejects(ledger.runAction({kind: 'generation', target: 'reference'}, async () => {}), /imbriquée/);
  });
  await ledger.runAction({kind: 'adaptation', target: 'headrush'}, async () => {await ledger.recordTrace(receipt({usage: null}));});
  release(); await first;
  const actions = await ledger.list(); assert.equal(actions.length, 2);
  assert.equal(actions.find(action => action.kind === 'generation')!.totals.costStatus, 'estimated');
  assert.equal(actions.find(action => action.kind === 'adaptation')!.totals.costStatus, 'unknown');
}));

test('restart seals unfinished actions as interrupted and preserves known receipt subtotal', async () => fixture(async directory => {
  const ledger = new AIUsageLedger(directory);
  await ledger.runAction({kind: 'generation', target: 'reference'}, async () => {await ledger.recordTrace(receipt());});
  const [action] = await ledger.list(); action.status = 'running'; action.finishedAt = null;
  await writeFile(join(directory, `${action.id}.json`), JSON.stringify(action));
  const [recovered] = await new AIUsageLedger(directory).list();
  assert.equal(recovered.status, 'interrupted'); assert.equal(recovered.totals.costStatus, 'partial');
  assert.equal(recovered.totals.knownEstimatedUsd, .00231); assert.equal(recovered.unrecordedAttemptsPossible, true);
  const [again] = await new AIUsageLedger(directory).list(); assert.deepEqual(again, recovered);
}));

test('unsafe ancestry prevents work, hardlinked receipts and corrupt records refuse reads', async () => fixture(async directory => {
  const real = join(directory, 'real'), linked = join(directory, 'linked'); await mkdir(real);
  await symlink(real, linked, 'junction');
  let calls = 0;
  await assert.rejects(new AIUsageLedger(linked).runAction({kind: 'generation', target: 'reference'}, async () => {calls++;}), /non sûr/);
  assert.equal(calls, 0);
  const ledger = new AIUsageLedger(real);
  await ledger.runAction({kind: 'generation', target: 'reference'}, async () => {await ledger.recordTrace(receipt());});
  const [action] = await ledger.list(), path = join(real, `${action.id}.json`);
  await link(path, join(directory, 'alias.json'));
  await assert.rejects(new AIUsageLedger(real).list(), /non sûr/);
  await rm(join(directory, 'alias.json'));
  await writeFile(path, JSON.stringify({...action, prompt: 'must never be accepted'}));
  await assert.rejects(new AIUsageLedger(real).list(), /Champs/);
}));

test('post-response persistence failure is surfaced and never reported as successful accounting', async () => fixture(async directory => {
  const ledger = new AIUsageLedger(directory);
  await assert.rejects(ledger.runAction({kind: 'generation', target: 'reference'}, async () => {
    const [action] = await ledger.list(), file = join(directory, `${action.id}.json`);
    await rm(file); await mkdir(file);
    await ledger.recordTrace(receipt());
  }), /journal non enregistré/);
  const [action] = await ledger.list();
  assert.equal(action.unrecordedAttemptsPossible, true); assert.equal(action.status, 'failed');
  assert.equal(action.totals.costStatus, 'partial'); assert.equal(action.totals.knownEstimatedUsd, .00231);
}));

test('final persistence failure cannot expose a stale complete total after a recorded paid attempt', async () => fixture(async directory => {
  const ledger = new AIUsageLedger(directory);
  await assert.rejects(ledger.runAction({kind: 'generation', target: 'reference'}, async () => {
    await ledger.recordTrace(receipt());
    const [action] = await ledger.list(), file = join(directory, `${action.id}.json`);
    await rm(file); await mkdir(file);
    return 'provider work finished';
  }), /terminée mais journal non enregistré/);
  const [action] = await ledger.list();
  assert.equal(action.unrecordedAttemptsPossible, true);
  assert.equal(action.totals.costStatus, 'partial');
  assert.equal(action.totals.knownEstimatedUsd, .00231);
  assert.equal(action.totals.unknownCostAttempts, 1);
}));
