/** Import exactly one user-supplied Tone bookmark. No catalogue crawling or audio downloads. */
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
  const match = /^\/tones\/((?:[a-z0-9]+(?:-[a-z0-9]+)*-)?([1-9][0-9]{0,11}))\/?$/.exec(url.pathname);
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
    metadata: { source: 'tone3000-public-page', toneId: canonical.id, gearType, categories, keywords: Array.isArray(product.keywords) ? product.keywords.filter(value => typeof value === 'string').slice(0, 40) : [], attribution: 'Powered by TONE3000', installationVerified: false },
    retrievedAt: new Date().toISOString(), bindings: [], revision: 0,
  });
}

function parseToneApi(value: unknown, input: string): ToneResource {
  const canonical = canonicalToneUrl(input);
  const envelope = object(value);
  const tone = envelope.tone ? object(envelope.tone) : envelope;
  if (String(tone.id) !== canonical.id) throw new Error('Identité du tone API incohérente.');
  const creator = tone.user && typeof tone.user === 'object' ? tone.user as Record<string, unknown> : tone.creator && typeof tone.creator === 'object' ? tone.creator as Record<string, unknown> : {};
  const format = String(tone.format ?? '').toLowerCase();
  return validateResource({
    id: `tone3000:${canonical.id}`, url: canonical.url, name: short(tone.name, 300), description: short(tone.description, 20000) ?? '',
    kind: format === 'nam' || format === 'ir' ? format : 'unknown', creator: short(creator.username) ?? short(creator.name) ?? short(tone.creator),
    license: short(tone.license), image: safeImage(tone.image_url) ?? safeImage(tone.image),
    metadata: { source: 'tone3000-api-v1', toneId: canonical.id, gearType: short(tone.gear_type) ?? 'unknown', attribution: 'Powered by TONE3000', installationVerified: false },
    retrievedAt: new Date().toISOString(), bindings: [], revision: 0,
  });
}

async function page(canonical: { url: string; id: string }): Promise<ToneResource> {
  const response = await fetch(canonical.url, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { accept: 'text/html' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) { await response.body?.cancel(); throw new Error('Page TONE3000 indisponible ou redirection refusée.'); }
  const html = await readBoundedResponse(response, 3 * 1024 * 1024);
  return parseToneHtml(html, canonical.url);
}

export async function importTone(input: string): Promise<ToneResource> {
  const canonical = canonicalToneUrl(input);
  let token: string | undefined;
  try {
    const settings = readPrivateJson(process.env.FRETWISE_TONE3000_TOKEN_FILE || join(homedir(), '.fretwise', 'tone3000_token.json'));
    if (typeof settings.access_token === 'string' && /^[\x21-\x7e]{16,8192}$/.test(settings.access_token) && (settings.expires_at === undefined || (typeof settings.expires_at === 'number' && settings.expires_at > Date.now() / 1000 + 60))) token = settings.access_token;
  } catch { /* A missing/unreadable optional credential uses the public page; never copy or refresh secrets. */ }
  if (token) {
    try {
      const response = await fetch(`https://www.tone3000.com/api/v1/tones/${canonical.id}`, { redirect: 'error', signal: AbortSignal.timeout(30000), headers: { accept: 'application/json', Authorization: `Bearer ${token}` } });
      if (response.ok) {
        const raw = await readBoundedResponse(response, 512 * 1024);
        const payload: unknown = JSON.parse(raw);
        if (raw.includes(token) || JSON.stringify(payload).includes(token)) throw new Error('credential reflection');
        return parseToneApi(payload, canonical.url);
      }
      await response.body?.cancel();
    } catch { /* Public metadata retrieval remains possible when the optional API token has expired. */ }
  }
  try { return await page(canonical); }
  catch { throw new Error('Import TONE3000 impossible : vérifier l’URL et la connexion. Aucun fichier audio téléchargé.'); }
}
