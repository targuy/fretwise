/** User-initiated TONE3000 access: authenticated API or bounded public-page observations. */
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { ToneResource } from '../src/domain.js';
import { readBoundedResponse, readPrivateJson } from './ai.js';
import { object, validateResource } from './store.js';

export function canonicalToneUrl(input: unknown): { url: string; id: string } {
  if (typeof input !== 'string' || input.length > 2048 || /[\s\\%]/.test(input)) throw new Error('URL TONE3000 invalide.');
  let url: URL;
  try { url = new URL(input); } catch { throw new Error('URL TONE3000 invalide.'); }
  if (url.protocol !== 'https:' || !['tone3000.com', 'www.tone3000.com'].includes(url.hostname) || url.port || url.username || url.password || url.search || url.hash) throw new Error('Utiliser une URL https://www.tone3000.com/tones/nom-identifiant.');
  // Official slugs can preserve repeated hyphens (for example a trailing space
  // in the title). The final numeric ID remains the authoritative identity.
  const match = /^\/tones\/((?:[a-z0-9]+(?:-+[a-z0-9]+)*-+)?([1-9][0-9]{0,11}))\/?$/.exec(url.pathname);
  if (!match) throw new Error('URL de tone attendue, avec identifiant numérique.');
  return { url: `https://www.tone3000.com/tones/${match[1]}`, id: match[2] };
}

function entity(value: string): string {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|quot|apos|lt|gt|nbsp);/gi, (original, code: string) => {
    if (!code.startsWith('#')) return named[code.toLowerCase()] ?? original;
    const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '';
  });
}

function safeImage(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && ['api.tone3000.com', 'www.tone3000.com', 'tone3000.com'].includes(url.hostname)) return url.href;
  } catch { /* Untrusted remote image URL ignored. */ }
  return undefined;
}

function short(value: unknown, max = 500): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** Public-page metadata remains an observation of the page, never evidence of installed bytes. */
export function parseToneHtml(html: string, input: string): ToneResource {
  const canonical = canonicalToneUrl(input);
  const meta: Record<string, string> = {};
  for (const match of html.matchAll(/<meta\s+[^>]{1,10000}>/gi)) {
    const attributes: Record<string, string> = {};
    for (const attribute of match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[attribute[1].toLowerCase()] = entity(attribute[2] ?? attribute[3]);
    const key = attributes.property ?? attributes.name;
    if (key && attributes.content !== undefined) meta[key] = attributes.content;
  }
  let product: Record<string, unknown> = {};
  let breadcrumb: unknown[] = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value = object(JSON.parse(match[1]));
      if (value['@type'] === 'Product') product = value;
      if (value['@type'] === 'BreadcrumbList' && Array.isArray(value.itemListElement)) breadcrumb = value.itemListElement;
    } catch { /* Malformed optional structured metadata does not replace valid OpenGraph fields. */ }
  }
  const remoteUrl = short(product.url) ?? meta['og:url'];
  if (!remoteUrl || canonicalToneUrl(remoteUrl).id !== canonical.id) throw new Error('La page ne correspond pas au tone demandé.');
  const title = short(product.name) ?? short(meta['og:title']?.replace(/\s+(?:NAM|IR)\s+Profiles? by @.*$/i, ''));
  if (!title) throw new Error('La page TONE3000 ne fournit pas de nom exploitable.');
  const categories = breadcrumb.map(row => row && typeof row === 'object' ? short((row as Record<string, unknown>).name) ?? '' : '');
  const kind: ToneResource['kind'] = categories.includes('NAM') ? 'nam' : categories.includes('IR') ? 'ir' : /\bNAM\b/.test(meta['og:title'] ?? '') ? 'nam' : /\bIR\b/.test(meta['og:title'] ?? '') ? 'ir' : 'unknown';
  const gearType = categories.includes('Amp + Cab') ? 'amp_cab' : categories.includes('Amp Head') ? 'amp' : categories.includes('Cabinet') ? 'cab' : 'unknown';
  const readable = entity(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
  const license = /\bLicense:\s*(T3K|CC(?:0| BY(?:-NC)?(?:-SA|-ND)?)(?:\s*[\d.]+)?)/i.exec(readable)?.[1];
  const manufacturer = product.manufacturer && typeof product.manufacturer === 'object' ? product.manufacturer as Record<string, unknown> : {};
  const creator = short(manufacturer.name) ?? /\bby @([^\s]+)/.exec(meta['og:title'] ?? '')?.[1];
  return validateResource({
    id: `tone3000:${canonical.id}`, url: canonical.url, name: title,
    description: short(product.description, 20000) ?? short(meta['og:description'], 20000) ?? '', kind,
    creator, license, image: safeImage(product.image) ?? safeImage(meta['og:image']),
    metadata: { source: 'tone3000-public-page', toneId: canonical.id, gearType, categories, keywords: Array.isArray(product.keywords) ? product.keywords.filter(value => typeof value === 'string').slice(0, 40) : [],
      tone3000Description: { description: short(product.description, 20000) ?? short(meta['og:description'], 20000) ?? '', url: canonical.url },
      attribution: 'Powered by TONE3000', installationVerified: false },
    retrievedAt: new Date().toISOString(), bindings: [], revision: 0,
  });
}

export function parseToneApi(value: unknown, input: string): ToneResource {
  const canonical = canonicalToneUrl(input);
  const envelope = object(value);
  const tone = envelope.tone ? object(envelope.tone) : envelope;
  if (String(tone.id) !== canonical.id) throw new Error('Identité du tone API incohérente.');
  const creator = tone.user && typeof tone.user === 'object' ? tone.user as Record<string, unknown> : tone.creator && typeof tone.creator === 'object' ? tone.creator as Record<string, unknown> : {};
  const format = String(tone.format ?? tone.platform ?? '').toLowerCase();
  const names = (value: unknown): string[] => {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.slice(0, 40).flatMap(entry => {
      const candidate = typeof entry === 'string' ? entry : entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>).name : undefined;
      return typeof candidate === 'string' && candidate.trim().length <= 150 && !/[\x00-\x1f\x7f]/.test(candidate) && candidate.trim() ? [candidate.trim()] : [];
    }))];
  };
  const publicFacts: Record<string, unknown> = { tags: names(tone.tags), makes: names(tone.makes) };
  for (const [source, field] of [['downloads_count', 'downloadsCount'], ['favorites_count', 'favoritesCount'], ['models_count', 'modelsCount']] as const) {
    const count = tone[source]; if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) publicFacts[field] = count;
  }
  for (const [source, field] of [['created_at', 'createdAt'], ['published_at', 'publishedAt']] as const) {
    const date = tone[source];
    if (typeof date === 'string' && date.length <= 40 && /^\d{4}-\d\d-\d\dT[0-9:.+Z-]+$/.test(date) && Number.isFinite(Date.parse(date))) publicFacts[field] = date;
  }
  const image = safeImage(tone.image_url) ?? safeImage(tone.image) ?? (Array.isArray(tone.images) ? tone.images.map(safeImage).find(Boolean) : undefined);
  const gearType = short(tone.gear_type ?? tone.gear) ?? 'unknown';
  const role = gearType === 'amp' ? 'amp' : gearType === 'cab' ? 'cab' : gearType === 'amp-cab' ? 'amp_cab' : 'unknown';
  return validateResource({
    id: `tone3000:${canonical.id}`, url: canonical.url, name: short(tone.name ?? tone.title, 300), description: short(tone.description, 20000) ?? '',
    kind: format === 'nam' || format === 'ir' ? format : 'unknown', creator: short(creator.username) ?? short(creator.name) ?? short(tone.creator),
    license: short(tone.license), image, role,
    metadata: { source: 'tone3000-api-v1', toneId: canonical.id, gearType, ...(role !== 'unknown' ? { roleSource: 'tone3000-gear' } : {}), publicFacts,
      tone3000Description: { description: short(tone.description, 20000) ?? '', url: canonical.url },
      attribution: 'Powered by TONE3000', installationVerified: false },
    retrievedAt: new Date().toISOString(), bindings: [], revision: 0,
  });
}

export interface ToneAccessOptions {
  /** Explicit provider overrides legacy plaintext credentials, including when disconnected. */
  accessToken?: () => Promise<string | undefined>;
  /** Renew saved OAuth credentials once after an authenticated API read returns 401. */
  refreshAccessToken?: () => Promise<string | undefined>;
  fetch?: typeof fetch;
}
export interface ToneModelAccess {
  id: string; name: string; format: 'nam' | 'wav'; architectureVersion?: string;
  /** Public URLs only; authenticated model URLs never cross IPC. */
  url?: string;
}
export interface ToneAccessResult {
  resource: ToneResource; mode: 'api' | 'public-html'; authenticated: boolean;
  models: ToneModelAccess[]; download: 'authenticated-api' | 'public-html' | 'authentication-required';
  apiStatus?: number;
}
interface LocatedModel { model: ToneModelAccess; url: string }

async function page(canonical: { url: string; id: string }, request: typeof fetch): Promise<{ resource: ToneResource; html: string }> {
  const response = await request(canonical.url, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { accept: 'text/html' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) { await response.body?.cancel(); throw new Error('Page TONE3000 indisponible ou redirection refusée.'); }
  const html = await readBoundedResponse(response, 3 * 1024 * 1024);
  return { resource: parseToneHtml(html, canonical.url), html };
}

async function accessToken(options: ToneAccessOptions): Promise<string | undefined> {
  let token: string | undefined;
  try {
    if (options.accessToken) token = await options.accessToken();
    else {
    const settings = readPrivateJson(process.env.FRETWISE_TONE3000_TOKEN_FILE || join(homedir(), '.fretwise', 'tone3000_token.json'));
    if (typeof settings.access_token === 'string' && /^[\x21-\x7e]{16,8192}$/.test(settings.access_token) && (settings.expires_at === undefined || (typeof settings.expires_at === 'number' && settings.expires_at > Date.now() / 1000 + 60))) token = settings.access_token;
    }
  } catch { /* A missing/unreadable optional credential uses the public page; never copy or refresh secrets. */ }
  return typeof token === 'string' && /^[\x21-\x7e]{16,8192}$/.test(token) && !token.startsWith('t3k_cs_') ? token : undefined;
}

interface ReadSession { token?: string; tokens: Set<string>; refreshAttempted: boolean }
async function readSession(options: ToneAccessOptions): Promise<ReadSession> {
  const token = await accessToken(options);
  return { token, tokens: new Set(token ? [token] : []), refreshAttempted: false };
}
function reflectsCredential(value: string | Uint8Array, session: ReadSession): boolean {
  const content = typeof value === 'string' ? value : Buffer.from(value);
  return [...session.tokens].some(token => typeof content === 'string' ? content.includes(token) : content.includes(Buffer.from(token)));
}

/** One shared 401 recovery budget covers detail, listing and file reads, never public requests. */
async function authenticatedRead(target: string, session: ReadSession, options: ToneAccessOptions,
  config: { redirect?: RequestRedirect; accept?: string } = {}): Promise<Response> {
  const url = new URL(target);
  if (!session.token || url.origin !== 'https://www.tone3000.com' || !url.pathname.startsWith('/api/v1/')) throw new Error('authenticated API read required');
  const request = () => (options.fetch ?? fetch)(url.href, { redirect: config.redirect ?? 'error', signal: AbortSignal.timeout(30000),
    headers: { ...(config.accept ? { accept: config.accept } : {}), Authorization: `Bearer ${session.token}` } });
  let response = await request();
  if (response.status === 401 && !session.refreshAttempted && options.refreshAccessToken) {
    session.refreshAttempted = true;
    await response.body?.cancel();
    const renewed = await accessToken({ accessToken: options.refreshAccessToken });
    if (renewed) { session.token = renewed; session.tokens.add(renewed); response = await request(); }
  }
  return response;
}

function modelUrl(value: unknown, publicOnly: boolean): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096 || /[\\\s]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return undefined;
    if (url.hostname === 'api.tone3000.com' && /^\/storage\/v1\/object\/public\/models\/[a-zA-Z0-9_-]+\.(nam|wav)$/.test(url.pathname) && !url.search) return url;
    if (!publicOnly && url.hostname === 'www.tone3000.com' && !url.search &&
      /^\/api\/v1\/models\/[1-9][0-9]{0,15}\/(?:download(?:\/[a-zA-Z0-9_-]+\.(?:nam|wav))?|file)$/.test(url.pathname)) return url;
  } catch { /* Untrusted URLs never receive credentials or file requests. */ }
  return undefined;
}

function locateModels(value: unknown, kind: ToneResource['kind'], publicOnly: boolean): LocatedModel[] {
  if (!Array.isArray(value) || value.length > 900) return [];
  const result: LocatedModel[] = [], seen = new Set<string>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const entry = row as Record<string, unknown>, id = String(entry.id ?? '');
    const url = modelUrl(entry.model_url, publicOnly);
    if (!/^[1-9][0-9]{0,15}$/.test(id) || !url || seen.has(id)) continue;
    const routedId = /^\/api\/v1\/models\/([1-9][0-9]{0,15})\//.exec(url.pathname)?.[1];
    if (routedId !== undefined && routedId !== id) continue;
    const format = url.pathname.endsWith('.wav') ? 'wav' : url.pathname.endsWith('.nam') ? 'nam' : kind === 'ir' ? 'wav' : kind === 'nam' ? 'nam' : undefined;
    if (!format || kind === 'nam' && format !== 'nam' || kind === 'ir' && format !== 'wav') continue;
    const architectureVersion = short(String(entry.architecture_version ?? ''), 30);
    seen.add(id);
    result.push({ model: { id, name: short(entry.name, 300) ?? id, format,
      ...(architectureVersion ? { architectureVersion } : {}), ...(publicOnly ? { url: url.href } : {}) }, url: url.href });
  }
  return result;
}

/** Read JSON data only from Next's public hydration stream; no script evaluation or endpoint guessing. */
export function publicToneModels(html: string, input: string): ToneModelAccess[] {
  const canonical = canonicalToneUrl(input), parts: string[] = [];
  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g)) {
    try { parts.push(JSON.parse(match[1]) as string); } catch { /* Optional hydration record ignored. */ }
  }
  const records = new Map<string, unknown>(), stream = parts.join(''); let scanned = 0;
  const starts = /(?:^|\n|[\]}])([a-f0-9]+):(?=[\[{])/g;
  for (let match = starts.exec(stream); match && records.size < 10000; match = starts.exec(stream)) {
    const begin = starts.lastIndex; let depth = 0, quoted = false, escaped = false;
    for (let end = begin; end < stream.length; end++) {
      if (++scanned > stream.length * 4) return [];
      const char = stream[end];
      if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; }
      else if (char === '"') quoted = true;
      else if (char === '[' || char === '{') depth++;
      else if (char === ']' || char === '}') {
        depth--;
        if (depth === 0) {
          try { records.set(match[1], JSON.parse(stream.slice(begin, end + 1))); } catch { /* Non-JSON Flight records are not data. */ }
          starts.lastIndex = end; break;
        }
      }
    }
  }
  const dereference = (initial: unknown): unknown => {
    let value = initial;
    for (let step = 0; step < 8 && typeof value === 'string'; step++) {
      const reference = /^\$([a-f0-9]+)$/.exec(value); if (!reference) break;
      value = records.get(reference[1]);
    }
    return value;
  };
  let visited = 0;
  for (const record of records.values()) {
    try {
      const stack: Array<{ value: unknown; depth: number }> = [{ value: record, depth: 0 }];
      while (stack.length && ++visited < 200000) {
        const { value, depth } = stack.pop()!;
        if (!value || typeof value !== 'object' || depth > 80) continue;
        const row = value as Record<string, unknown>;
        if (!Array.isArray(value) && String(row.id) === canonical.id && row.is_public === true && row.is_deleted !== true) {
          const models = dereference(row.models);
          if (Array.isArray(models)) return locateModels(models.map(dereference), row.platform === 'nam' ? 'nam' : row.platform === 'ir' ? 'ir' : 'unknown', true).map(item => item.model);
        }
        for (const child of Object.values(value)) if (child && typeof child === 'object') stack.push({ value: child, depth: depth + 1 });
      }
    } catch { /* Framework changes fall back to metadata; never infer an absent model. */ }
  }
  return [];
}

async function inspect(input: string, options: ToneAccessOptions, session?: ReadSession): Promise<{ result: ToneAccessResult; located: LocatedModel[]; token?: string }> {
  const canonical = canonicalToneUrl(input), request = options.fetch ?? fetch, reads = session ?? await readSession(options);
  let apiStatus: number | undefined;
  let apiResource: ToneResource | undefined;
  if (reads.token) {
    try {
      const response = await authenticatedRead(`https://www.tone3000.com/api/v1/tones/${canonical.id}?architecture=2`, reads, options, { accept: 'application/json' });
      apiStatus = response.status;
      if (response.ok) {
        const raw = await readBoundedResponse(response, 512 * 1024);
        const payload: unknown = JSON.parse(raw);
        if (reflectsCredential(raw, reads) || reflectsCredential(JSON.stringify(payload), reads)) throw new Error('credential reflection');
        const resource = parseToneApi(payload, canonical.url), located: LocatedModel[] = [];
        apiResource = resource;
        const seen = new Set<string>();
        for (let pageNumber = 1; pageNumber <= 10; pageNumber++) {
          const url = new URL('https://www.tone3000.com/api/v1/models');
          url.searchParams.set('tone_id', canonical.id); url.searchParams.set('page', String(pageNumber)); url.searchParams.set('page_size', '100');
          if (resource.kind === 'nam') url.searchParams.set('architecture', '2');
          const listed = await authenticatedRead(url.href, reads, options, { accept: 'application/json' });
          if (!listed.ok) { apiStatus = listed.status; await listed.body?.cancel(); throw new Error('model listing unavailable'); }
          const modelRaw = await readBoundedResponse(listed, 1024 * 1024);
          if (reflectsCredential(modelRaw, reads)) throw new Error('credential reflection');
          const envelope = object(JSON.parse(modelRaw)), models = locateModels(envelope.data, resource.kind, false);
          for (const model of models) if (!seen.has(model.model.id)) { seen.add(model.model.id); located.push(model); }
          if (located.length > 900) throw new Error('model budget exceeded');
          const totalPages = Number(envelope.total_pages ?? 1);
          if (!Number.isSafeInteger(totalPages) || totalPages < 1 || totalPages > 10) throw new Error('pagination invalid');
          if (pageNumber >= totalPages) return { result: { resource, mode: 'api', authenticated: true, models: located.map(item => item.model), download: 'authenticated-api', apiStatus }, located, token: reads.token };
        }
      }
      else await response.body?.cancel();
    } catch { /* Public metadata retrieval remains possible when the optional API token has expired. */ }
  }
  try {
    const { resource, html } = await page(canonical, request), models = publicToneModels(html, canonical.url);
    if (reflectsCredential(html, reads) || reflectsCredential(JSON.stringify(resource), reads)) throw new Error('credential reflection');
    return { result: { resource, mode: 'public-html', authenticated: false, models,
      download: models.length ? 'public-html' : 'authentication-required', ...(apiStatus ? { apiStatus } : {}) },
      located: models.map(model => ({ model, url: model.url! })) };
  }
  catch {
    if (apiResource) return { result: { resource: apiResource, mode: 'api', authenticated: true, models: [], download: 'authentication-required', apiStatus }, located: [] };
    throw new Error('Import TONE3000 impossible : vérifier l’URL et la connexion. Aucun fichier audio téléchargé.');
  }
}

export async function inspectToneAccess(input: string, options: ToneAccessOptions = {}): Promise<ToneAccessResult> {
  return (await inspect(input, options)).result;
}

export async function importTone(input: string, options: ToneAccessOptions = {}): Promise<ToneResource> {
  return (await inspect(input, options)).result.resource;
}

/** Calibration maintenance needs author metadata, not every model page in a large capture pack. */
export async function readToneAuthor(input: string, options: ToneAccessOptions = {}): Promise<ToneResource> {
  const canonical = canonicalToneUrl(input), session = await readSession(options);
  if (session.token) {
    try {
      const response = await authenticatedRead(`https://www.tone3000.com/api/v1/tones/${canonical.id}?architecture=2`, session, options, { accept: 'application/json' });
      if (response.ok) {
        const raw = await readBoundedResponse(response, 512 * 1024), parsed: unknown = JSON.parse(raw);
        if (reflectsCredential(raw, session) || reflectsCredential(JSON.stringify(parsed), session)) throw new Error('credential reflection');
        return parseToneApi(parsed, canonical.url);
      }
      await response.body?.cancel();
    } catch { /* A validated public author page remains available without the optional API. */ }
  }
  const result = await page(canonical, options.fetch ?? fetch);
  if (reflectsCredential(result.html, session) || reflectsCredential(JSON.stringify(result.resource), session)) throw new Error('Import TONE3000 impossible : vérifier l’URL et la connexion. Aucun fichier audio téléchargé.');
  return result.resource;
}

/** Re-resolve a model ID server-side; never accept renderer-controlled download URLs. */
async function downloadSelectedModel(input: string, modelId: string, options: ToneAccessOptions): Promise<{ bytes: Uint8Array; fileName: string; resource: ToneResource; modelId: string }> {
  if (typeof modelId !== 'string' || !/^[1-9][0-9]{0,15}$/.test(modelId)) throw new Error('Modèle TONE3000 invalide.');
  const reads = await readSession(options), access = await inspect(input, options, reads), chosen = access.located.find(item => item.model.id === modelId);
  if (!chosen) throw new Error('Fichier TONE3000 indisponible. Connectez votre compte ou ouvrez la page du tone.');
  const url = modelUrl(chosen.url, access.result.mode === 'public-html');
  if (!url) throw new Error('Adresse du fichier TONE3000 refusée.');
  const request = options.fetch ?? fetch;
  const authenticatedFile = Boolean(access.token && url.hostname === 'www.tone3000.com');
  const apiBasename = /^\/api\/v1\/models\/[1-9][0-9]{0,15}\/download\/([a-zA-Z0-9_-]+\.(?:nam|wav))$/.exec(url.pathname)?.[1];
  let response = authenticatedFile
    ? await authenticatedRead(url.href, reads, options, { redirect: apiBasename ? 'manual' : 'error' })
    : await request(url.href, { redirect: 'error', signal: AbortSignal.timeout(30000), headers: {} });
  if (response.status === 302 && authenticatedFile && apiBasename) {
    const target = modelUrl(response.headers.get('location'), true);
    await response.body?.cancel();
    if (!target || target.pathname.split('/').pop() !== apiBasename) throw new Error('Adresse du fichier TONE3000 refusée.');
    // The authenticated API hands off to the same public file. No credential follows it.
    response = await request(target.href, { redirect: 'error', signal: AbortSignal.timeout(30000), headers: {} });
  }
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Téléchargement TONE3000 indisponible.'); }
  const max = 64 * 1024 * 1024;
  if (Number(response.headers.get('content-length')) > max) { await response.body.cancel(); throw new Error('Fichier TONE3000 supérieur à 64 Mio.'); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      length += part.value.length; if (length > max) throw new Error('Fichier TONE3000 supérieur à 64 Mio.'); chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length || reflectsCredential(bytes, reads)) throw new Error('Fichier TONE3000 invalide.');
  if (chosen.model.format === 'nam') {
    try { object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''))); }
    catch { throw new Error('Fichier NAM TONE3000 invalide.'); }
  } else if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Fichier WAV TONE3000 invalide.');
  const name = chosen.model.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 150) || modelId;
  return { bytes, fileName: `${name}.${chosen.model.format}`, resource: access.result.resource, modelId };
}

export async function downloadToneModel(input: string, modelId: string, options: ToneAccessOptions = {}): Promise<{ bytes: Uint8Array; fileName: string; resource: ToneResource; modelId: string }> {
  const safeErrors = new Set(['Modèle TONE3000 invalide.', 'Fichier TONE3000 indisponible. Connectez votre compte ou ouvrez la page du tone.',
    'Adresse du fichier TONE3000 refusée.', 'Téléchargement TONE3000 indisponible.', 'Fichier TONE3000 supérieur à 64 Mio.',
    'Fichier TONE3000 invalide.', 'Fichier NAM TONE3000 invalide.', 'Fichier WAV TONE3000 invalide.']);
  try { return await downloadSelectedModel(input, modelId, options); }
  catch (error) { throw new Error(error instanceof Error && safeErrors.has(error.message) ? error.message : 'Téléchargement TONE3000 impossible ou délai dépassé.'); }
}
