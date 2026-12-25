import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AIProviderId, AppSettings } from '../src/domain.js';
import { makeBlock } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { AI_PROVIDERS, aiBlocker, modelOf, normalizeBaseUrl, providerName, withModel } from '../src/ai-providers.js';
import { elapsedText, pedalOf, problemTexts, progressText } from '../src/ai-progress.js';
import { relayStep } from '../src/ManualAIPanel.js';
import { assertContextFits, buildProviderRequest, listProviderModels, parseProviderAnswer, readProviderAnswer } from '../electron/ai-providers.js';
import type { ProviderConnection } from '../electron/ai-providers.js';
import { AIRuns, aiRun, assertNotCancelled } from '../electron/ai-run.js';
import { configureAISettings, configureGenerationTracing, generateRig } from '../electron/ai.js';
import { usageAttemptFromTrace } from '../electron/ai-usage.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { validateSettings } from '../electron/settings.js';
import { withDecisions } from './ai-fixtures.js';

const KEY = 'synthetic-provider-key-123456789';
const base: AppSettings['ai'] = { provider: 'manual', openaiModel: 'gpt-x', anthropicModel: 'claude-x', webSearch: false };
const connection = (provider: AIProviderId, baseUrl = ''): ProviderConnection => ({ provider, key: KEY, baseUrl, model: 'some/model' });
const signal = (): AbortSignal => new AbortController().signal;
const amp = REFERENCE_CATALOG.find(item => item.id === 'marshall-jcm800')!;
const design = () => JSON.stringify(withDecisions({ name: 'TEST', description: 'Crunch sec', tags: [], notes: 'Notes.', blocks: [makeBlock(amp)] }));

async function withFetch<T>(reply: (url: string, init: RequestInit) => unknown, work: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url, init) => { const value = reply(String(url), init ?? {}); return value instanceof Response ? value : new Response(JSON.stringify(value)); }) as typeof fetch;
  try { return await work(); } finally { globalThis.fetch = original; }
}
async function withServer<T>(handler: (request: IncomingMessage, body: string, response: ServerResponse) => void, work: (address: string) => Promise<T>): Promise<T> {
  const server = createServer((request, response) => {
    let body = ''; request.on('data', chunk => { body += chunk; }); request.on('end', () => handler(request, body, response));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try { return await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
function configure(ai: Partial<AppSettings['ai']>): GenerationTrace[] {
  const settings: AppSettings = { language: 'fr', ownedDevices: ['valeton'], revision: 1, ai: { ...base, ...ai } }, traces: GenerationTrace[] = [];
  configureAISettings({ settings: () => settings, key: () => KEY });
  configureGenerationTracing(async trace => { traces.push(trace); }, { required: true });
  return traces;
}
const reset = (): void => { configureAISettings(undefined); configureGenerationTracing(undefined); };

test('every provider keeps its own model and says what blocks the automatic mode', () => {
  let ai = base;
  for (const { id } of AI_PROVIDERS) ai = withModel(ai, id, `model-of-${id}`);
  for (const { id, name } of AI_PROVIDERS) { assert.equal(modelOf(ai, id), `model-of-${id}`); assert.equal(providerName(id), name); }
  assert.equal(aiBlocker(ai, () => true), 'none-selected');
  assert.equal(aiBlocker({ ...ai, provider: 'gemini' }, () => false), 'key-missing');
  assert.equal(aiBlocker({ ...base, provider: 'gemini' }, () => true), 'model-missing');
  assert.equal(aiBlocker({ ...ai, provider: 'ollama' }, () => false), undefined);
});

test('typed server addresses are canonical and never carry a prompt in clear text outside the network', () => {
  assert.equal(normalizeBaseUrl('ollama', ' localhost:11434/ '), 'http://localhost:11434');
  assert.equal(normalizeBaseUrl('ollama', 'http://192.168.1.20:11434/api'), 'http://192.168.1.20:11434');
  assert.equal(normalizeBaseUrl('lmstudio', 'http://localhost:1234/v1/'), 'http://localhost:1234');
  assert.equal(normalizeBaseUrl('custom', 'https://llm.example.com/v1/chat/completions'), 'https://llm.example.com/v1');
  for (const address of ['http://llm.example.com', 'http://8.8.8.8:80', 'file:///etc/passwd', 'http://user:pw@localhost', 'http://localhost/?a=1', '']) {
    assert.throws(() => normalizeBaseUrl('custom', address), address);
  }
});

test('settings accept per-provider models and local addresses, and refuse anything else', () => {
  const settings = (ai: object) => ({ language: 'fr', ownedDevices: ['valeton'], revision: 1, ai: { ...base, ...ai } });
  const saved = validateSettings(settings({ provider: 'ollama', models: { ollama: 'gemma4:12b' }, baseUrls: { ollama: 'localhost:11434/' } }));
  assert.deepEqual([saved.ai.models, saved.ai.baseUrls], [{ ollama: 'gemma4:12b' }, { ollama: 'http://localhost:11434' }]);
  assert.equal(validateSettings(settings({})).ai.provider, 'manual', 'Settings written before this version stay valid.');
  for (const ai of [{ provider: 'unknown' }, { models: { unknown: 'a' } }, { models: { ollama: 'bad model name' } },
    { baseUrls: { gemini: 'https://attacker.example' } }, { baseUrls: { ollama: 'http://attacker.example' } }]) {
    assert.throws(() => validateSettings(settings(ai)), JSON.stringify(ai));
  }
});

test('each key goes to its own host only, in a header and never in the address or body', () => {
  const hosts: Partial<Record<AIProviderId, string>> = { gemini: 'generativelanguage.googleapis.com', xai: 'api.grok.com', mistral: 'api.mistral.ai',
    deepseek: 'api.deepseek.com', groq: 'api.groq.com', openrouter: 'openrouter.ai' };
  for (const [provider, host] of Object.entries(hosts) as [AIProviderId, string][]) {
    const request = buildProviderRequest(connection(provider, 'https://attacker.example'), { instructions: 'I', prompt: 'P', search: true });
    assert.equal(new URL(request.url).host, host);
    assert.ok(!request.url.includes(KEY) && !JSON.stringify(request.payload).includes(KEY));
    assert.ok(Object.values(request.headers).some(value => value.includes(KEY)));
  }
  const ollama = buildProviderRequest(connection('ollama', 'http://localhost:11434'), { instructions: 'I', prompt: 'P', search: false, contextTokens: 40_000 });
  assert.equal(ollama.url, 'http://localhost:11434/api/chat');
  assert.equal((ollama.payload.options as { num_ctx: number }).num_ctx, 40_000);
  assert.equal('think' in ollama.payload, false, 'The design itself may reason.');
  assert.equal(buildProviderRequest(connection('ollama', 'http://localhost:11434'), { instructions: 'I', prompt: 'P', search: false, withoutThinking: true }).payload.think, false);
});

test('answers are read per service, and cut, refused or empty ones are named as such', () => {
  const chat = (message: object, finish_reason = 'stop') => ({ choices: [{ message, finish_reason }] });
  assert.equal(parseProviderAnswer('gemini', { candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'hmm' }, { text: '{"a":1}' }] } }] }).text, '{"a":1}');
  assert.equal(parseProviderAnswer('gemini', { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] }, groundingMetadata: { webSearchQueries: ['q'] } }] }).searched, true);
  assert.equal(parseProviderAnswer('xai', { status: 'completed', output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: '{}' }] }] }).searched, true);
  assert.equal(parseProviderAnswer('custom', chat({ content: '<think>plan {x}</think>\n{"a":2}' })).text, '{"a":2}');
  assert.equal(parseProviderAnswer('mistral', chat({ content: [{ type: 'thinking', text: 'no' }, { type: 'text', text: '{"a":3}' }] })).text, '{"a":3}');
  assert.throws(() => parseProviderAnswer('groq', chat({ content: '{' }, 'length')), /coupée avant la fin/);
  assert.throws(() => parseProviderAnswer('ollama', { done: true, done_reason: 'length', message: { content: '{' } }), /coupée avant la fin/);
  assert.throws(() => parseProviderAnswer('gemini', { promptFeedback: { blockReason: 'SAFETY' } }), /refusée/);
  assert.throws(() => parseProviderAnswer('deepseek', chat({ content: '' })), /réponse vide/);
  assert.throws(() => assertContextFits(40_000, 8_192), /8192/);
  assert.doesNotThrow(() => assertContextFits(40_000, undefined));
});

test('a streamed local answer reports its progress and keeps one envelope shape', async () => {
  const lines = [{ message: { thinking: 'abc' } }, { message: { content: '{"a"' } }, { message: { content: ':1}' }, done: true, done_reason: 'stop', prompt_eval_count: 9, eval_count: 4 }];
  const seen: { received: number; thinking: boolean }[] = [];
  const ollama = JSON.parse(await readProviderAnswer('ollama', new Response(lines.map(line => JSON.stringify(line)).join('\n')), 10_000, value => seen.push(value)));
  assert.deepEqual([ollama.message.content, ollama.eval_count], ['{"a":1}', 4]);
  assert.deepEqual(seen.map(value => value.thinking), [true, false, false]);
  const events = ['data: {"choices":[{"delta":{"content":"{}"}}]}', 'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5}}', 'data: [DONE]'].join('\n\n');
  const lmstudio = await readProviderAnswer('lmstudio', new Response(events, { headers: { 'content-type': 'text/event-stream' } }), 10_000, () => undefined);
  assert.equal(parseProviderAnswer('lmstudio', JSON.parse(lmstudio)).text, '{}');
  assert.equal(JSON.parse(lmstudio).usage.prompt_tokens, 5);
  await assert.rejects(readProviderAnswer('mistral', new Response('x'.repeat(500)), 100, () => undefined), /trop volumineuse/);
});

test('model lists hide what cannot write a rig and follow every page', async () => {
  const gemini = await withFetch(url => url.includes('pageToken=next')
    ? { models: [{ name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] }] }
    : { nextPageToken: 'next', models: [{ name: 'models/gemini-a', displayName: 'Gemini A', inputTokenLimit: 1000, supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embedding-1', supportedGenerationMethods: ['embedContent'] }] }, () => listProviderModels(connection('gemini'), signal()));
  assert.deepEqual(gemini, [{ id: 'gemini-a', name: 'Gemini A', contextTokens: 1000 }, { id: 'gemini-b', contextTokens: undefined }]);
  const openrouter = await withFetch(() => ({ data: [{ id: 'a/chat', context_length: 8000, pricing: { prompt: '0.000003', completion: '0.000015' }, architecture: { output_modalities: ['text'] } },
    { id: 'a/draw', architecture: { output_modalities: ['image'] } }] }), () => listProviderModels(connection('openrouter'), signal()));
  assert.deepEqual(openrouter.map(model => [model.id, model.inputPrice, model.outputPrice]), [['a/chat', 3, 15]]);
  const openai = await withFetch(() => ({ data: ['gpt-6', 'whisper-1', 'text-embedding-3', 'dall-e-3'].map(id => ({ id })) }), () => listProviderModels(connection('openai'), signal()));
  assert.deepEqual(openai.map(model => model.id), ['gpt-6']);
  await assert.rejects(withFetch(() => new Response('', { status: 401 }), () => listProviderModels(connection('groq'), signal())), /Clé refusée/);
  await assert.rejects(listProviderModels(connection('lmstudio', 'http://127.0.0.1:9'), signal()), /LM Studio ne répond pas/);
});

test('a rig is designed end to end with each chat service', async () => {
  const chat = { model: 'some/model', choices: [{ message: { content: design() }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0123 } };
  const answers: Partial<Record<AIProviderId, unknown>> = {
    gemini: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: design() }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } },
    xai: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: design() }] }], usage: { input_tokens: 100, output_tokens: 20 } },
    mistral: chat, deepseek: chat, groq: chat, openrouter: chat,
  };
  try {
    for (const [provider, answer] of Object.entries(answers) as [AIProviderId, unknown][]) {
      const traces = configure({ provider, models: { [provider]: 'some/model' } });
      const rig = await withFetch(() => answer, () => generateRig({ description: 'Crunch', kind: 'sound' }, [], REFERENCE_CATALOG));
      assert.equal(rig.blocks[0].equipmentId, amp.id, provider);
      assert.equal(traces.length, 1, provider);
      assert.ok(!JSON.stringify(traces).includes(KEY), 'The archive never holds a key.');
      const usage = usageAttemptFromTrace(traces[0]);
      assert.deepEqual([usage.usage.inputTokens, usage.usage.outputTokens], [100, 20], provider);
      assert.equal(usage.estimatedUsd, provider === 'openrouter' ? 0.0123 : null, 'Only a cost the service reports is shown.');
    }
  } finally { reset(); }
});

test('a local model receives enough context, costs nothing and can be stopped', async () => {
  const asked: { think?: boolean; options: { num_ctx: number; num_predict: number } }[] = [];
  let hang = false, cutOnce = false;
  await withServer((request, body, response) => {
    if (request.url === '/api/tags') { response.end(JSON.stringify({ models: [{ name: 'local:1b', details: { context_length: 262_144 } }] })); return; }
    asked.push(JSON.parse(body));
    if (cutOnce) { cutOnce = false; response.end(`${JSON.stringify({ message: { content: '{', thinking: 'long' }, done: true, done_reason: 'length' })}\n`); return; }
    if (hang) { response.write(`${JSON.stringify({ message: { content: '{' } })}\n`); return; }
    response.end(`${JSON.stringify({ message: { content: design() }, done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 10 })}\n`);
  }, async address => {
    const traces = configure({ provider: 'ollama', models: { ollama: 'local:1b' }, baseUrls: { ollama: address } });
    try {
      const rig = await generateRig({ description: 'Crunch', kind: 'sound' }, [], REFERENCE_CATALOG);
      assert.equal(rig.blocks[0].equipmentId, amp.id);
      assert.ok(asked[0].options.num_ctx > 12_000);
      assert.ok(asked[0].options.num_predict >= 12_000 && asked[0].options.num_predict < asked[0].options.num_ctx);
      assert.equal(usageAttemptFromTrace(traces[0]).estimatedUsd, 0);
      cutOnce = true;
      assert.equal((await generateRig({ description: 'Crunch', kind: 'sound' }, [], REFERENCE_CATALOG)).blocks[0].equipmentId, amp.id);
      assert.deepEqual(asked.slice(1).map(request => request.think), [undefined, false], 'A cut answer is asked again once, without reasoning.');
      hang = true;
      const runs = new AIRuns();
      const pending = runs.start({ provider: 'ollama', model: 'local:1b', target: 'reference', parts: 1, webSearch: false, local: true },
        () => generateRig({ description: 'Crunch', kind: 'sound' }, [], REFERENCE_CATALOG));
      const stopped = assert.rejects(pending, /Conception annulée/);
      while (!runs.snapshot()?.received) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(runs.snapshot()!.stage, 'ask');
      assert.equal(runs.cancel(), true);
      await stopped;
      assert.equal(runs.snapshot(), null);
      assert.equal(asked.length, 4, 'Stopping never asks for a correction.');
    } finally { reset(); }
  });
});

test('one automatic run at a time, isolated from a copy-paste exchange', async () => {
  const runs = new AIRuns(), input = { provider: 'openai', model: 'gpt-x', target: 'reference' as const, parts: 1, webSearch: false, local: false };
  let release = (): void => undefined;
  const first = runs.start(input, () => new Promise<void>(resolve => { release = resolve; }));
  await assert.rejects(runs.start(input, async () => undefined), /déjà en cours/);
  runs.cancel();
  await aiRun.run({}, async () => assertNotCancelled());
  release(); await first;
  assert.equal(runs.cancel(), false);
});

test('progress is told in plain words and the relay shows the next gesture', async () => {
  assert.deepEqual((['prepare', 'ask', 'read', 'check', 'fix', 'save'] as const).map(pedalOf), ['prepare', 'ask', 'check', 'check', 'check', 'save']);
  assert.equal(elapsedText(125_400), '2:05');
  const runs = new AIRuns();
  await runs.start({ provider: 'ollama', model: 'm1', target: 'reference', parts: 1, webSearch: false, local: true }, async () => {
    const progress = aiRun.getStore()!.progress!;
    progress.stage('ask');
    assert.match(progressText('fr', runs.snapshot()!).detail, /se charge sur votre ordinateur/);
    progress.receive(40, true);
    assert.match(progressText('fr', runs.snapshot()!).detail, /m1 réfléchit/);
    progress.receive(1200, false);
    assert.match(progressText('fr', runs.snapshot()!).detail, /caractères reçus/);
    progress.fix(['Gain hors limites']); progress.stage('ask');
    assert.equal(progressText('fr', runs.snapshot()!).title, 'L’IA corrige sa proposition');
  });
  assert.deepEqual([relayStep(false, false, false), relayStep(true, false, false), relayStep(true, true, false), relayStep(true, true, true)], [1, 2, 3, 4]);
});

test('findings written for the model are shown without identifiers or jargon', () => {
  assert.deepEqual(problemTexts('fr', [
    'blocks[1] : equipmentId « ref-x » absent du catalogue. Modèles proches : a, b.',
    'blocks[3] : Paramètre inconnu : bass pour AC30HW (Normal). Réglages autorisés : gain.',
    'blocks[4] : reason doit expliquer le choix en au moins 20 caractères.',
    'blocks[4] : alternatives doit être un tableau.',
  ]), ['Élément 2 de la chaîne : cet équipement n’existe pas dans RigStudio.', 'Élément 4 de la chaîne : AC30HW (Normal) n’a pas de réglage « bass ».',
    'Élément 5 de la chaîne : un choix ou un réglage est à revoir.']);
  assert.deepEqual(problemTexts('en', ['Réponse IA coupée avant la fin.']), ['The answer is incomplete or badly laid out.']);
});
