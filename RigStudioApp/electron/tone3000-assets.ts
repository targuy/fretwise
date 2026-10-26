/** Immutable TONE3000 sidecars and original public images; no credentials or device writes. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, link, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import { canonicalToneUrl } from './tone3000.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_METADATA_BYTES = 256 * 1024;
const DIGEST = /^[a-f0-9]{64}$/;
const IMAGE_WARNING = 'Fichier et métadonnées conservés ; image TONE3000 non récupérée.';
const INTEGRITY_ERROR = 'Métadonnées ou image TONE3000 locales modifiées. Réimportez la ressource.';
type LocalFile = NonNullable<ToneResource['localFile']>;
type ImageFormat = 'png' | 'jpg' | 'webp';
export interface Tone3000ImageAsset { sha256: string; format: ImageFormat; byteLength: number }
export interface Tone3000AssetReference {
  schema: 1; metadataSha256: string; image?: Tone3000ImageAsset;
  imageStatus: 'retained' | 'absent' | 'failed';
}
export interface Tone3000RetainedAssets { metadata: Tone3000AssetReference; warning?: string }
export interface Tone3000AssetBytes { metadataBytes: Uint8Array; image?: { bytes: Uint8Array; format: ImageFormat } }
interface Options { fetch?: typeof fetch }
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function imageUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s%]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && ['api.tone3000.com', 'www.tone3000.com'].includes(url.hostname) &&
        !url.port && !url.username && !url.password && !url.search && !url.hash &&
        /^\/storage\/v1\/object\/public\/images\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp)$/i.test(url.pathname)) return url;
  } catch { /* An untrusted image location is never requested. */ }
  return undefined;
}

/** Recognize raster containers from bytes, never filenames or MIME labels alone. */
function imageFormat(bytes: Uint8Array): ImageFormat {
  const data = Buffer.from(bytes);
  if (data.length >= 45 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      data.readUInt32BE(8) === 13 && data.toString('ascii', 12, 16) === 'IHDR' && data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0 &&
      data.readUInt32BE(data.length - 12) === 0 && data.toString('ascii', data.length - 8, data.length - 4) === 'IEND') return 'png';
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff && data[data.length - 2] === 0xff && data[data.length - 1] === 0xd9) return 'jpg';
  if (data.length >= 20 && data.toString('ascii', 0, 4) === 'RIFF' && data.readUInt32LE(4) === data.length - 8 &&
      data.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(data.toString('ascii', 12, 16))) return 'webp';
  throw new Error('Image raster TONE3000 invalide.');
}

async function safeDirectory(path: string): Promise<void> {
  let current = resolve(path);
  while (true) {
    try { const info = await lstat(current); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(INTEGRITY_ERROR); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
}

function fileReference(value: LocalFile): LocalFile {
  if (!value || !DIGEST.test(value.sha256) || !['nam', 'wav'].includes(value.format) || !Number.isSafeInteger(value.byteLength) ||
      value.byteLength < 1 || value.byteLength > 64 * 1024 * 1024 || typeof value.fileName !== 'string' ||
      !value.fileName || value.fileName.length > 255 || /[\\/:\x00-\x1f]/.test(value.fileName) || !value.fileName.toLowerCase().endsWith(`.${value.format}`)) {
    throw new Error('Référence de fichier TONE3000 invalide.');
  }
  return { sha256: value.sha256, byteLength: value.byteLength, fileName: value.fileName, format: value.format };
}

function imageReference(value: unknown): Tone3000ImageAsset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INTEGRITY_ERROR);
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !['sha256', 'format', 'byteLength'].includes(key)) || typeof row.sha256 !== 'string' || !DIGEST.test(row.sha256) ||
      !['png', 'jpg', 'webp'].includes(String(row.format)) || !Number.isSafeInteger(row.byteLength) || Number(row.byteLength) < 1 || Number(row.byteLength) > MAX_IMAGE_BYTES) throw new Error(INTEGRITY_ERROR);
  return { sha256: row.sha256, format: row.format as ImageFormat, byteLength: Number(row.byteLength) };
}

function reference(value: unknown): Tone3000AssetReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INTEGRITY_ERROR);
  const row = value as Record<string, unknown>;
  if (row.schema !== 1 || Object.keys(row).some(key => !['schema', 'metadataSha256', 'image', 'imageStatus'].includes(key)) ||
      typeof row.metadataSha256 !== 'string' || !DIGEST.test(row.metadataSha256) || !['retained', 'absent', 'failed'].includes(String(row.imageStatus)) ||
      (row.imageStatus === 'retained') !== (row.image !== undefined)) throw new Error(INTEGRITY_ERROR);
  return { schema: 1, metadataSha256: row.metadataSha256, imageStatus: row.imageStatus as Tone3000AssetReference['imageStatus'], ...(row.image !== undefined ? { image: imageReference(row.image) } : {}) };
}

/** Copy bounded source metadata while dropping credentials, model URLs and local vault references. */
function sourceMetadata(input: unknown): unknown {
  let visited = 0;
  const visit = (value: unknown, depth: number): unknown => {
    if (++visited > 10000 || depth > 12) throw new Error('Métadonnées TONE3000 trop volumineuses.');
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'string') return /(?:Bearer\s|t3k_cs_)/i.test(value) ? undefined : value;
    if (Array.isArray(value)) return value.map(item => visit(item, depth + 1)).filter(item => item !== undefined);
    if (!value || typeof value !== 'object') return undefined;
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      if (/token|secret|authorization|password|cookie|credential|devicecode|codeverifier|modelurl|downloadurl|localassets|localfile/.test(key.toLowerCase().replace(/[^a-z]/g, ''))) continue;
      const child = visit((value as Record<string, unknown>)[key], depth + 1); if (child !== undefined) result[key] = child;
    }
    return result;
  };
  return visit(input, 0);
}

async function fetchImage(url: URL, request: typeof fetch): Promise<{ bytes: Uint8Array; format: ImageFormat }> {
  const response = await request(url.href, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'image/png,image/jpeg,image/webp' } });
  if (response.status !== 200 || response.redirected || !response.body) { await response.body?.cancel(); throw new Error(IMAGE_WARNING); }
  if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) { await response.body.cancel(); throw new Error(IMAGE_WARNING); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > MAX_IMAGE_BYTES) throw new Error(IMAGE_WARNING); chunks.push(part.value); }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const bytes = Buffer.concat(chunks), format = imageFormat(bytes);
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const expected = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
  if (mime && mime !== expected && mime !== 'application/octet-stream') throw new Error(IMAGE_WARNING);
  return { bytes, format };
}

/** Content addresses preserve independent provenance for identical audio from different tones. */
export class Tone3000AssetVault {
  constructor(readonly directory: string) {}

  private path(collection: 'metadata' | 'images', digest: string, extension: string): string {
    if (!DIGEST.test(digest) || (collection === 'metadata' ? extension !== 'json' : !['png', 'jpg', 'webp'].includes(extension))) throw new Error(INTEGRITY_ERROR);
    return join(this.directory, collection, `${digest}.${extension}`);
  }

  private async readBlob(collection: 'metadata' | 'images', digest: string, extension: string, limit: number): Promise<Buffer> {
    const path = this.path(collection, digest, extension); await safeDirectory(dirname(path));
    const before = await lstat(path); if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > limit) throw new Error(INTEGRITY_ERROR);
    const handle = await open(path, 'r');
    try {
      const opened = await handle.stat(); if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error(INTEGRITY_ERROR);
      const bytes = Buffer.alloc(opened.size); let position = 0;
      while (position < bytes.length) { const part = await handle.read(bytes, position, bytes.length - position, position); if (!part.bytesRead) throw new Error(INTEGRITY_ERROR); position += part.bytesRead; }
      const extra = await handle.read(Buffer.alloc(1), 0, 1, position), after = await handle.stat(), pathAfter = await lstat(path);
      if (extra.bytesRead || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || pathAfter.isSymbolicLink() || pathAfter.dev !== opened.dev || pathAfter.ino !== opened.ino || hash(bytes) !== digest) throw new Error(INTEGRITY_ERROR);
      return bytes;
    } finally { await handle.close(); }
  }

  private async publish(collection: 'metadata' | 'images', bytes: Uint8Array, extension: string): Promise<string> {
    const digest = hash(bytes), path = this.path(collection, digest, extension), limit = collection === 'metadata' ? MAX_METADATA_BYTES : MAX_IMAGE_BYTES;
    if (!bytes.length || bytes.length > limit) throw new Error(INTEGRITY_ERROR);
    await safeDirectory(dirname(path)); await mkdir(dirname(path), { recursive: true }); await safeDirectory(dirname(path));
    try { await this.readBlob(collection, digest, extension, limit); return digest; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const temporary = join(dirname(path), `.${randomUUID()}.tmp`), handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes); await handle.sync(); await handle.close(); await safeDirectory(dirname(path));
      try { await link(temporary, path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; await this.readBlob(collection, digest, extension, limit); }
    } finally { await handle.close().catch(() => undefined); await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
    return digest;
  }

  async retain(resource: ToneResource, localFile: LocalFile, options: Options = {}): Promise<Tone3000RetainedAssets> {
    const file = fileReference(localFile), sourceUrl = canonicalToneUrl(resource.url).url;
    if (typeof resource.name !== 'string' || resource.name.length > 300 || typeof resource.description !== 'string' || resource.description.length > 20000 || !['nam', 'ir', 'snaptone', 'unknown'].includes(resource.kind) ||
        resource.creator !== undefined && (typeof resource.creator !== 'string' || resource.creator.length > 500) || resource.license !== undefined && (typeof resource.license !== 'string' || resource.license.length > 500)) throw new Error('Métadonnées TONE3000 invalides.');
    const location = imageUrl(resource.image);
    const snapshot = { schema: 1 as const, sourceUrl, name: resource.name, description: resource.description, kind: resource.kind,
      ...(resource.creator !== undefined ? { creator: resource.creator } : {}), ...(resource.license !== undefined ? { license: resource.license } : {}),
      ...(location ? { imageUrl: location.href } : {}), file, sourceMetadata: sourceMetadata(resource.metadata) };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_METADATA_BYTES - 1024) throw new Error('Métadonnées TONE3000 trop volumineuses.');
    let image: Tone3000ImageAsset | undefined, imageStatus: Tone3000AssetReference['imageStatus'] = resource.image ? 'failed' : 'absent';
    if (location) {
      try { const fetched = await fetchImage(location, options.fetch ?? fetch); image = { sha256: await this.publish('images', fetched.bytes, fetched.format), format: fetched.format, byteLength: fetched.bytes.byteLength }; imageStatus = 'retained'; }
      catch { /* Audio and metadata stay usable when the separately requested image fails. */ }
    }
    const bytes = Buffer.from(JSON.stringify({ ...snapshot, imageStatus, ...(image ? { image } : {}) }));
    const metadataSha256 = await this.publish('metadata', bytes, 'json');
    return { metadata: { schema: 1, metadataSha256, imageStatus, ...(image ? { image } : {}) }, ...(imageStatus === 'failed' ? { warning: IMAGE_WARNING } : {}) };
  }

  async read(value: Tone3000AssetReference): Promise<Tone3000AssetBytes> {
    const expected = reference(value), metadataBytes = await this.readBlob('metadata', expected.metadataSha256, 'json', MAX_METADATA_BYTES);
    let document: Record<string, unknown>;
    try { document = JSON.parse(metadataBytes.toString('utf8')) as Record<string, unknown>; }
    catch { throw new Error(INTEGRITY_ERROR); }
    if (!document || typeof document !== 'object' || Array.isArray(document) || document.schema !== 1 || document.imageStatus !== expected.imageStatus ||
        JSON.stringify(document.image) !== JSON.stringify(expected.image)) throw new Error(INTEGRITY_ERROR);
    if (!expected.image) return { metadataBytes };
    const image = expected.image, bytes = await this.readBlob('images', image.sha256, image.format, MAX_IMAGE_BYTES);
    if (bytes.byteLength !== image.byteLength || imageFormat(bytes) !== image.format) throw new Error(INTEGRITY_ERROR);
    return { metadataBytes, image: { bytes, format: image.format } };
  }
}
