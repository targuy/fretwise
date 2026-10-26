/** User-triggered, bounded keyword search through the official authenticated API. */
import { readBoundedResponse } from './ai.js';
import { canonicalToneUrl, type ToneAccessOptions } from './tone3000.js';

export interface Tone3000SearchInput { query: string; format: 'nam' | 'ir'; page?: number }
export interface Tone3000SearchResult {
  id: string; url: string; name: string; creator?: string; gearType?: string; modelsCount?: number;
}
export interface Tone3000SearchReport {
  query: string; format: 'nam' | 'ir'; source: 'api'; results: Tone3000SearchResult[];
  total: number; page: number; totalPages: number;
}
export type Tone3000SearchErrorCode = 'invalid-input' | 'authentication-required' | 'authentication-refused'
  | 'permission-denied' | 'rate-limited' | 'unavailable' | 'invalid-response' | 'transport';
const messages: Record<Tone3000SearchErrorCode, string> = {
  'invalid-input': 'Recherche TONE3000 invalide.',
  'authentication-required': 'Connectez TONE3000 dans les paramètres avant de rechercher.',
  'authentication-refused': 'Session TONE3000 expirée ou refusée. Reconnectez votre compte.',
  'permission-denied': 'Recherche API TONE3000 non autorisée pour ce compte.',
  'rate-limited': 'Limite de recherche TONE3000 atteinte. Réessayez plus tard.',
  unavailable: 'Recherche TONE3000 indisponible.',
  'invalid-response': 'Réponse de recherche TONE3000 invalide.',
  transport: 'Recherche TONE3000 impossible ou délai dépassé.',
};
export class Tone3000SearchError extends Error {
  constructor(readonly code: Tone3000SearchErrorCode) { super(messages[code]); }
}
function fail(code: Tone3000SearchErrorCode): never { throw new Tone3000SearchError(code); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid-response');
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum = 300): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim();
  return clean && clean.length <= maximum && !/[\x00-\x1f\x7f]/.test(clean) ? clean : undefined;
}
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }

/** One request per explicit search/page action; no automatic pagination or HTML scraping. */
export async function searchTone3000(input: Tone3000SearchInput, options: ToneAccessOptions): Promise<Tone3000SearchReport> {
  if (!input || typeof input !== 'object' || typeof input.query !== 'string' ||
    /[\x00-\x1f\x7f]/.test(input.query) || !['nam', 'ir'].includes(input.format) ||
    Object.keys(input).some(key => !['query', 'format', 'page'].includes(key))) fail('invalid-input');
  const query = input.query.trim().replace(/\s+/g, ' '), page = input.page ?? 1;
  if (query.length < 2 || query.length > 200 || !Number.isInteger(page) || page < 1 || page > 5) fail('invalid-input');
  let token: string | undefined;
  try { token = await options?.accessToken?.(); } catch { fail('authentication-required'); }
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(token) || token.startsWith('t3k_cs_')) fail('authentication-required');
  const url = new URL('https://www.tone3000.com/api/v1/tones/search');
  for (const [key, value] of Object.entries({ query, page: String(page), page_size: '10', format: input.format, sort: 'best-match' })) url.searchParams.set(key, value);
  if (input.format === 'nam') url.searchParams.set('architecture', '2');
  try {
    const response = await (options.fetch ?? fetch)(url.href, { redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { accept: 'application/json', Authorization: `Bearer ${token}` } });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) fail('authentication-refused');
      if (response.status === 403) fail('permission-denied');
      if (response.status === 429) fail('rate-limited');
      fail('unavailable');
    }
    const raw = await readBoundedResponse(response, 1024 * 1024);
    if (raw.includes(token)) fail('invalid-response');
    let payload: Record<string, unknown>;
    try { payload = object(JSON.parse(raw)); } catch { fail('invalid-response'); }
    if (!Array.isArray(payload.data) || payload.data.length > 10 || !integer(payload.total) ||
      !integer(payload.total_pages) || !integer(payload.page) || payload.page !== page ||
      (payload.total === 0 && payload.data.length > 0) || payload.total < payload.data.length) fail('invalid-response');
    const results: Tone3000SearchResult[] = [], seen = new Set<string>();
    for (const value of payload.data) {
      const row = object(value), id = String(row.id ?? ''), name = text(row.name ?? row.title);
      if (!/^[1-9][0-9]{0,11}$/.test(id) || !name || seen.has(id)) fail('invalid-response');
      seen.add(id);
      let toneUrl = canonicalToneUrl(`https://www.tone3000.com/tones/${id}`).url;
      if (row.url !== undefined) {
        try { const canonical = canonicalToneUrl(row.url); if (canonical.id !== id) fail('invalid-response'); toneUrl = canonical.url; }
        catch { fail('invalid-response'); }
      }
      const creatorRecord = row.user ?? row.creator;
      const creator = typeof creatorRecord === 'string' ? text(creatorRecord) : creatorRecord && typeof creatorRecord === 'object' && !Array.isArray(creatorRecord)
        ? text((creatorRecord as Record<string, unknown>).username ?? (creatorRecord as Record<string, unknown>).name) : undefined;
      const gearType = text(row.gear_type ?? row.gear, 100);
      const modelsCount = integer(row.models_count) ? row.models_count : undefined;
      results.push({ id, url: toneUrl, name, ...(creator ? { creator } : {}), ...(gearType ? { gearType } : {}), ...(modelsCount !== undefined ? { modelsCount } : {}) });
    }
    return { query, format: input.format, source: 'api', results, total: payload.total, page, totalPages: payload.total_pages };
  } catch (error) {
    if (error instanceof Tone3000SearchError) throw error;
    fail('transport');
  }
}
