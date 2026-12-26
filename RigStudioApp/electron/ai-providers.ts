/**
 * Wire formats of the services beyond OpenAI and Anthropic (whose requests stay in
 * ai.ts, tuned for their prompt caches), and model listing for all of them.
 * Every key goes to the host of its own provider only.
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import type { AIModelInfo, AIProviderId } from '../src/domain.js';
import { MODEL_ID, providerInfo, providerName } from '../src/ai-providers.js';

export interface ProviderConnection { provider: AIProviderId; key: string; baseUrl: string; model: string }
export interface ProviderRequest { url: string; headers: Record<string, string>; payload: Record<string, unknown> }
export interface ProviderAnswer { text: string; sources: unknown[]; searched: boolean }
type Row = Record<string, unknown>;

const record = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const positive = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : undefined;
};

const HOSTS: Partial<Record<AIProviderId, string>> = {
  openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta', xai: 'https://api.grok.com/v1',
  mistral: 'https://api.mistral.ai/v1', deepseek: 'https://api.deepseek.com',
  groq: 'https://api.groq.com/openai/v1', openrouter: 'https://openrouter.ai/api/v1',
};
/** The user's own machine or server: slower, never billed by a known price list. */
export const isLocalProvider = (provider: AIProviderId): boolean => providerInfo(provider).defaultUrl !== undefined;
/** Services that receive the readable catalogue written for any chat model instead of the indexed tables. */
export const usesCompactPrompt = (provider: string): boolean => provider !== 'openai' && provider !== 'anthropic';
const base = (connection: ProviderConnection): string => HOSTS[connection.provider] ?? connection.baseUrl;

function authentication({ provider, key }: ProviderConnection): Record<string, string> {
  if (!key) return {};
  if (provider === 'gemini') return { 'x-goog-api-key': key };
  if (provider === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  return { Authorization: `Bearer ${key}` };
}

/** Room for the answer, and for the reasoning of models that count it in the same budget. */
export const LOCAL_ANSWER_TOKENS = 12_000;
const CLOUD_ANSWER_TOKENS = 32_000;
/** French JSON runs near three bytes per token; rounding up avoids a silently cut catalogue. */
export const estimateTokens = (value: string): number => Math.ceil(Buffer.byteLength(value) / 2.8);

export function buildProviderRequest(connection: ProviderConnection, input: { instructions: string; prompt: string; search: boolean; contextTokens?: number; answerTokens?: number; withoutThinking?: boolean }): ProviderRequest {
  const { provider, model } = connection, { instructions, prompt, search } = input;
  const headers = { 'content-type': 'application/json', ...authentication(connection) };
  const messages = [{ role: 'system', content: instructions }, { role: 'user', content: prompt }];
  if (provider === 'gemini') return { headers, url: `${base(connection)}/models/${encodeURIComponent(model)}:generateContent`, payload: {
    systemInstruction: { parts: [{ text: instructions }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }],
    // Grounding and a forced JSON type are not combined: the answer is extracted from its text instead.
    generationConfig: { maxOutputTokens: CLOUD_ANSWER_TOKENS, ...(search ? {} : { responseMimeType: 'application/json' }) },
    ...(search ? { tools: [{ google_search: {} }] } : {}),
  } };
  if (provider === 'xai') return { headers, url: `${base(connection)}/responses`, payload: {
    model, instructions, input: [{ role: 'user', content: prompt }], max_output_tokens: CLOUD_ANSWER_TOKENS, store: false,
    ...(search ? { tools: [{ type: 'web_search' }], include: ['no_inline_citations'] } : {}),
  } };
  if (provider === 'ollama') return { headers, url: `${base(connection)}/api/chat`, payload: {
    model, messages, stream: true, format: 'json',
    // Reasoning is worth its minutes for a design, not to apply listed fixes or finish a cut answer.
    ...(input.withoutThinking ? { think: false } : {}),
    // Ollama's own default context would silently cut the catalogue.
    options: { num_ctx: input.contextTokens ?? 65_536, num_predict: input.answerTokens ?? LOCAL_ANSWER_TOKENS },
  } };
  return { headers, url: `${base(connection)}/chat/completions`, payload: {
    model, messages,
    ...(provider === 'lmstudio' ? { stream: true, stream_options: { include_usage: true }, max_tokens: input.answerTokens ?? LOCAL_ANSWER_TOKENS } : {}),
    ...(provider === 'mistral' || provider === 'deepseek' || provider === 'groq' ? { response_format: { type: 'json_object' } } : {}),
    ...(provider === 'deepseek' || provider === 'openrouter' ? { max_tokens: 16_000 } : {}),
    ...(provider === 'openrouter' && search ? { plugins: [{ id: 'web', max_results: 5 }] } : {}),
  } };
}

export class AnswerCutError extends Error {
  constructor() {
    super('Réponse IA coupée avant la fin : ce modèle a atteint sa longueur maximale. Relancez ou choisissez un modèle plus grand.');
    this.name = 'AnswerCutError';
  }
}
const cut = (): Error => new AnswerCutError();
const refused = (): Error => new Error('Génération refusée par le fournisseur.');
const incomplete = (): Error => new Error('Génération IA incomplète.');
/** Reasoning some servers leave in the answer would be mistaken for the design itself. */
const withoutReasoning = (value: string): string => value.replace(/^[\s\S]*?<\/think(?:ing)?>/i, '').trim();

export function parseProviderAnswer(provider: AIProviderId, response: unknown): ProviderAnswer {
  const envelope = record(response), sources: unknown[] = [];
  let answer = '', searched = false;
  if (provider === 'gemini') {
    const candidate = record(list(envelope.candidates)[0]);
    if (record(envelope.promptFeedback).blockReason) throw refused();
    const reason = text(candidate.finishReason);
    if (reason === 'MAX_TOKENS') throw cut();
    if (reason && reason !== 'STOP') throw ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(reason) ? refused() : incomplete();
    answer = list(record(candidate.content).parts).map(record).filter(part => part.thought !== true).map(part => text(part.text)).join('');
    const grounding = record(candidate.groundingMetadata);
    searched = list(grounding.webSearchQueries).length > 0 || list(grounding.groundingChunks).length > 0;
    sources.push(...list(grounding.groundingChunks).map(chunk => ({ url: record(record(chunk).web).uri })));
  } else if (provider === 'xai') {
    if (envelope.status === 'incomplete') throw record(envelope.incomplete_details).reason === 'max_output_tokens' ? cut() : incomplete();
    if (envelope.error || envelope.status !== undefined && envelope.status !== 'completed') throw incomplete();
    for (const item of list(envelope.output).map(record)) {
      if (text(item.type).startsWith('web_search')) searched = true;
      if (item.type !== 'message') continue;
      const blocks = list(item.content).map(record);
      if (blocks.some(block => block.type === 'refusal')) throw refused();
      answer = blocks.map(block => text(block.text)).join('');
      sources.push(...blocks.flatMap(block => list(block.annotations)));
    }
    sources.push(...list(envelope.citations).map(item => typeof item === 'string' ? { url: item } : item));
    searched ||= sources.length > 0;
  } else if (provider === 'ollama') {
    if (envelope.done_reason === 'length') throw cut();
    if (envelope.error || envelope.done !== true) throw incomplete();
    answer = text(record(envelope.message).content);
  } else {
    const choice = record(list(envelope.choices)[0]), message = record(choice.message), reason = text(choice.finish_reason);
    if (reason === 'length' || reason === 'model_length') throw cut();
    if (reason === 'content_filter' || text(message.refusal)) throw refused();
    if (envelope.error || !Object.keys(choice).length || reason === 'error') throw incomplete();
    // Some services return the text as typed blocks, reasoning included.
    answer = Array.isArray(message.content)
      ? message.content.map(record).filter(block => block.type === undefined || block.type === 'text').map(block => text(block.text)).join('')
      : text(message.content);
    sources.push(...list(message.annotations).map(item => record(record(item).url_citation)));
    searched = sources.length > 0;
  }
  answer = withoutReasoning(answer);
  if (!answer) throw new Error('Le modèle a renvoyé une réponse vide. Relancez ou choisissez un autre modèle.');
  return { text: answer, sources, searched };
}

/**
 * node:http instead of fetch for the user's own servers: fetch gives up after five
 * minutes without headers, less than a large local model may need to read the prompt.
 */
function localFetch(url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
  return new Promise((resolve, reject) => {
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const call = send(url, { method: init.method, signal: init.signal,
      headers: { ...init.headers, ...(init.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(init.body)) }) } }, response => {
      const status = response.statusCode ?? 502;
      if (status < 200 || status > 599 || status === 204 || status === 304) { response.resume(); reject(new Error('Réponse HTTP inattendue.')); return; }
      resolve(new Response(Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>, { status,
        headers: Object.entries(response.headers).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] as [string, string][] : []) }));
    });
    call.on('error', reject);
    call.end(init.body);
  });
}
export function providerFetch(provider: AIProviderId, url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }): Promise<Response> {
  return isLocalProvider(provider) ? localFetch(url, init) : fetch(url, { ...init, redirect: 'error' });
}

export interface AnswerProgress { received: number; thinking: boolean }
/**
 * Reads the answer under a byte ceiling. Streamed chunks are merged into the envelope the
 * same service returns without streaming, so parsing, accounting and archives see one shape.
 */
export async function readProviderAnswer(provider: AIProviderId, response: Response, limit: number, report: (progress: AnswerProgress) => void): Promise<string> {
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('Réponse trop volumineuse.'); }
  if (!response.body) throw new Error('Réponse vide.');
  const events = provider === 'lmstudio' && /event-stream/i.test(response.headers.get('content-type') ?? '');
  const streamed = provider === 'ollama' || events;
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let raw = '', pending = '', content = '', reasoning = 0, last: Row = {}, usage: unknown, finish: unknown = null;
  const accept = (line: string): void => {
    const body = events ? line.startsWith('data:') ? line.slice(5).trim() : '' : line.trim();
    if (!body || body === '[DONE]') return;
    const chunk = record(JSON.parse(body));
    if (chunk.error) throw new Error('Le serveur IA a interrompu sa réponse.');
    if (events) {
      const choice = record(list(chunk.choices)[0]), delta = record(choice.delta);
      content += text(delta.content); reasoning += text(delta.reasoning_content).length + text(delta.reasoning).length;
      finish = choice.finish_reason ?? finish; usage = chunk.usage ?? usage;
    } else {
      const message = record(chunk.message);
      content += text(message.content); reasoning += text(message.thinking).length;
    }
    last = { ...last, ...chunk };
    report({ received: content.length + reasoning, thinking: !content && reasoning > 0 });
  };
  // A streamed token costs some 150 bytes of wrapping: the ceiling applies to the text it carries.
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit * (streamed ? 32 : 1) || content.length > limit) throw new Error('Réponse trop volumineuse.');
      const part = decoder.decode(chunk.value, { stream: true });
      if (!streamed) { raw += part; continue; }
      const lines = (pending + part).split('\n');
      pending = lines.pop() ?? '';
      lines.forEach(accept);
    }
    if (!streamed) return raw + decoder.decode();
    accept(pending + decoder.decode());
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  if (!events) return JSON.stringify({ ...last, message: { role: 'assistant', content } });
  return JSON.stringify({ id: last.id, model: last.model, object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }], usage });
}

/** One plain sentence, with the next thing to do. Provider prose is never shown nor trusted. */
export function connectionError(provider: AIProviderId): Error {
  const name = providerName(provider);
  if (provider === 'ollama' || provider === 'lmstudio') return new Error(`${name} ne répond pas. Ouvrez ${name} sur l’ordinateur indiqué dans Paramètres, puis réessayez.`);
  return new Error('Connexion IA impossible ou délai dépassé.');
}
export function httpError(provider: AIProviderId, status: number): Error {
  if (status === 401 || status === 403) return new Error('Clé refusée ou accès fournisseur non autorisé.');
  if (status === 402 || status === 429) return new Error('Quota IA ou limite de requêtes atteint.');
  if (status === 404) return new Error('Ce modèle est introuvable chez ce fournisseur. Choisissez-en un autre dans Paramètres.');
  if (usesCompactPrompt(provider) && (status === 400 || status === 413 || status === 422)) {
    return new Error(`Demande refusée par ${providerName(provider)} (HTTP ${status}). Ce modèle ne convient peut-être pas ou accepte trop peu de texte : essayez-en un autre.`);
  }
  return new Error(`Fournisseur IA indisponible (HTTP ${status}).`);
}

/** Context the loaded prompt needs, or a clear refusal before an answer built on half a catalogue. */
export function assertContextFits(needed: number, available: number | undefined): void {
  if (available !== undefined && available < needed) {
    throw new Error(`Ce modèle lit au maximum ${available} jetons à la fois et cette demande en exige environ ${needed}. Choisissez un modèle avec une plus grande mémoire de contexte.`);
  }
}
export async function localContextTokens(connection: ProviderConnection, signal: AbortSignal): Promise<number | undefined> {
  if (connection.provider !== 'ollama' && connection.provider !== 'lmstudio') return undefined;
  const models = await listProviderModels(connection, signal);
  return models.find(model => model.id === connection.model || model.id === `${connection.model}:latest`)?.contextTokens;
}

/** OpenRouter's public list alone weighs about one megabyte. */
const MAX_LIST_BYTES = 12 * 1024 * 1024;
async function readJson(connection: ProviderConnection, url: string, signal: AbortSignal): Promise<Row> {
  let response: Response;
  try { response = await providerFetch(connection.provider, url, { method: 'GET', headers: { accept: 'application/json', ...authentication(connection) }, signal }); }
  catch { throw connectionError(connection.provider); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw response.status === 404 ? new Error('Ce service ne publie pas sa liste de modèles à cette adresse. Vérifiez l’adresse ou saisissez le nom du modèle.') : httpError(connection.provider, response.status);
  }
  try {
    const reader = response.body!.getReader(), buffers: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > MAX_LIST_BYTES) throw new RangeError();
        buffers.push(chunk.value);
      }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    return record(JSON.parse(Buffer.concat(buffers).toString('utf8')));
  } catch { throw new Error('Liste de modèles illisible.'); }
}

/** Speech, image and embedding models share the same lists but cannot write a rig. */
const NOT_TEXT = /embed|whisper|transcri|(?:^|[-/])tts|speech|dall-e|image|imagen|(?:^|[-/])veo|video|audio|realtime|(?:^|[-/])live|moderation|guard|sora|rerank|(?:^|[-/])ocr|lyria|computer-use|robotics|(?:^|[-/])aqa/i;
const OPENAI_LEGACY = /^(?:babbage|davinci|curie|ada|text-|code-|gpt-3\.5-turbo-instruct|omni-)|(?:^|-)search-/i;

export async function listProviderModels(connection: ProviderConnection, signal: AbortSignal): Promise<AIModelInfo[]> {
  const { provider } = connection, root = base(connection);
  let models: (AIModelInfo & { created?: number })[] = [];
  if (provider === 'gemini') {
    let page = '';
    for (let index = 0; index < 5; index++) {
      const body = await readJson(connection, `${root}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, signal);
      models.push(...list(body.models).map(record).filter(model => list(model.supportedGenerationMethods).includes('generateContent'))
        .map(model => ({ id: text(model.name).replace(/^models\//, ''), name: text(model.displayName), contextTokens: positive(model.inputTokenLimit) })));
      page = text(body.nextPageToken);
      if (!page) break;
    }
  } else if (provider === 'ollama') {
    models = list((await readJson(connection, `${root}/api/tags`, signal)).models).map(record)
      .filter(model => !Array.isArray(model.capabilities) || model.capabilities.includes('completion'))
      .map(model => { const details = record(model.details); return { id: text(model.name) || text(model.model),
        size: [text(details.parameter_size), text(details.quantization_level)].filter(Boolean).join(' · '), contextTokens: positive(details.context_length) }; });
  } else if (provider === 'lmstudio') {
    let body: Row;
    try {
      body = await readJson(connection, `${root}/api/v1/models`, signal);
      if (!Array.isArray(body.models)) throw new TypeError();
      models = body.models.map(record).filter(model => model.type === undefined || model.type === 'llm').map(model => {
        const loaded = record(list(model.loaded_instances)[0]);
        return { id: text(model.key), name: text(model.display_name), size: text(model.params_string), loaded: Object.keys(loaded).length > 0,
          // A loaded model answers with the context it was loaded with, not its maximum.
          contextTokens: positive(record(loaded.config).context_length) ?? positive(model.max_context_length) };
      });
    } catch {
      body = await readJson(connection, `${root}/v1/models`, signal);
      models = list(body.data).map(record).map(model => ({ id: text(model.id) }));
    }
  } else {
    const body = await readJson(connection, `${root}/models${provider === 'anthropic' ? '?limit=1000' : ''}`, signal);
    models = list(body.data).map(record).filter(model => {
      const capabilities = record(model.capabilities), output = record(model.architecture).output_modalities;
      return model.active !== false && capabilities.completion_chat !== false && (!Array.isArray(output) || output.includes('text')) &&
        !(provider === 'openai' && OPENAI_LEGACY.test(text(model.id)));
    }).map(model => {
      const pricing = record(model.pricing), id = text(model.id);
      const price = (value: unknown): number | undefined => { const each = positive(value); return each === undefined ? undefined : Math.round(each * 1e9) / 1e3; };
      return { id, name: text(model.display_name) || text(model.name), created: positive(model.created) ?? (Date.parse(text(model.created_at)) / 1000 || undefined),
        contextTokens: positive(model.context_length) ?? positive(model.context_window) ?? positive(model.max_context_length) ?? positive(model.max_input_tokens),
        ...(provider === 'openrouter' ? { inputPrice: price(pricing.prompt), outputPrice: price(pricing.completion) } : {}) };
    });
  }
  const seen = new Set<string>();
  return models.filter(model => MODEL_ID.test(model.id) && (provider === 'ollama' || provider === 'custom' || !NOT_TEXT.test(model.id)) && !seen.has(model.id) && seen.add(model.id))
    .sort((a, b) => Number(b.loaded ?? false) - Number(a.loaded ?? false) || (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
    .slice(0, 2000)
    .map(({ created: _created, name, size, ...model }) => ({ ...model, ...(name && name !== model.id ? { name: name.slice(0, 120) } : {}), ...(size ? { size: size.slice(0, 60) } : {}) }));
}
