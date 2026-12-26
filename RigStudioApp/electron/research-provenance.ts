/** Recover dated research only from the immutable trace attached to an unchanged rig. */
import { isAIProvider } from '../src/ai-providers.js';
import type { Rig } from '../src/domain.js';
import { contentHash, MAX_AI_PROMPT_BYTES } from './ai-context.js';
import { assertTraceSafe, rigGenerationHash, type GenerationTrace } from './generation-trace.js';
import type { ResearchReceipt } from './research-cache.js';

const MAX_RECEIPT_BYTES = 512 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type ResponseParser = (provider: string, envelope: unknown, searchRequired: boolean) => {text: string; sources: string[]};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validDate(value: unknown, latest: number): value is string {
  if (typeof value !== 'string') return false;
  const date = Date.parse(value);
  return Number.isFinite(date) && date <= latest && new Date(date).toISOString() === value;
}

function receipt(value: unknown, latest: number): ResearchReceipt | undefined {
  const item = record(value);
  if (!item || typeof item.subjectKey !== 'string' || !HASH.test(item.subjectKey) ||
      !validDate(item.researchedAt, latest) || typeof item.responseText !== 'string' || !item.responseText.trim() ||
      !Array.isArray(item.sources) || !item.sources.length || item.sources.length > 20) return undefined;
  for (const source of item.sources) {
    if (typeof source !== 'string' || /[\u0000-\u0020\u007f]/.test(source)) return undefined;
    try {
      const url = new URL(source);
      if (url.protocol !== 'https:' || url.username || url.password) return undefined;
    } catch { return undefined; }
  }
  const result: ResearchReceipt = {subjectKey: item.subjectKey, researchedAt: item.researchedAt,
    responseText: item.responseText, sources: [...item.sources] as string[]};
  return Buffer.byteLength(JSON.stringify(result)) <= MAX_RECEIPT_BYTES ? result : undefined;
}

/** Historical source evidence has no cache TTL; its original date stays explicit and never renewed. */
export async function recoverResearchEvidence(rig: Rig, readTrace: (id: string) => Promise<GenerationTrace>,
  parseResponse: ResponseParser): Promise<ResearchReceipt | undefined> {
  try {
    const summary = rig.generationTrace;
    if (!summary || !ID.test(summary.id) || !HASH.test(summary.rigSha256) ||
        rigGenerationHash(rig) !== summary.rigSha256) return undefined;
    const trace = await readTrace(summary.id);
    assertTraceSafe(trace);
    if (trace.status !== 'accepted' || !isAIProvider(trace.provider) || trace.rigId !== rig.id || trace.id !== summary.id ||
        trace.createdAt !== summary.createdAt || trace.provider !== summary.provider || trace.model !== summary.model ||
        trace.variant !== summary.variant || trace.rigSha256 !== summary.rigSha256 ||
        !HASH.test(summary.catalogueSha256) || !HASH.test(summary.resourcesSha256) ||
        trace.manifest.catalogueSha256 !== summary.catalogueSha256 || trace.manifest.resourcesSha256 !== summary.resourcesSha256 ||
        !validDate(trace.createdAt, Date.now()) || trace.response.redacted ||
        trace.response.httpStatus !== undefined && (!Number.isInteger(trace.response.httpStatus) || trace.response.httpStatus < 200 || trace.response.httpStatus >= 300) ||
        typeof trace.response.raw !== 'string' || Buffer.byteLength(trace.response.raw) > MAX_RESPONSE_BYTES ||
        trace.response.sha256 !== undefined && trace.response.sha256 !== contentHash(trace.response.raw)) return undefined;
    const envelope: unknown = JSON.parse(trace.response.raw), latest = Date.parse(trace.createdAt);
    const attached = receipt(trace.researchEvidence, latest);
    if (attached) {
      // New traces retain research even when their own response is only a bounded correction.
      if (!parseResponse(trace.provider, envelope, false).text.trim()) return undefined;
      return attached;
    }
    try {
      const searched = parseResponse(trace.provider, envelope, true);
      return receipt({subjectKey: contentHash({researchTraceId: trace.id}), researchedAt: trace.createdAt,
        responseText: searched.text, sources: searched.sources}, latest);
    } catch {
      // A completed response without a new search may carry previously verified research.
      // Invalid/incomplete provider responses must not promote an input receipt.
      if (!parseResponse(trace.provider, envelope, false).text.trim()) return undefined;
      if (typeof trace.request.prompt !== 'string' || Buffer.byteLength(trace.request.prompt) > MAX_AI_PROMPT_BYTES) return undefined;
      return receipt(record(JSON.parse(trace.request.prompt))?.researchEvidence, latest);
    }
  } catch {
    // Missing, unreadable or mismatched evidence causes a normal cache miss, never a network retry.
    return undefined;
  }
}
