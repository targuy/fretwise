/** Bounded, read-only discovery of musical files and native embedded model caches.
 * Bytes cross only the main-process visitor; this module never extracts to disk or edits a source.
 */
import { createHash } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import type { ResourceAuditAccept, ResourceAuditCandidate } from './resource-audit-input.js';
import { canonicalToneUrl } from './tone3000.js';
import { getToneProperty, parseTonePreset, type ToneTree } from './tone-preset.js';

export interface ResourceScanRoot { path: string; target: 'disk' | 'tone3000' | 'reaper'; allowWav?: boolean }
const MEMBER_LIMIT = 64 * 1024 * 1024;
const CONTAINER_LIMIT = 128 * 1024 * 1024;
const BATCH_LIMIT = 512 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_DEPTH = 12;
const MAX_FILES = 25_000;
const MAX_WARNINGS = 100;
// Nested development environments must not consume the discovery budget before music.
// An explicitly selected root with one of these names is still scanned.
const TECHNICAL_DIRECTORIES = new Set(['.git', '.pixi', 'node_modules', '.venv', '__pycache__']);
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
class VisitorError extends Error { constructor(readonly original: unknown) { super('Resource visitor failed'); } }
class BudgetError extends Error {}
const pathKey = (path: string): string => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
const inside = (path: string, root: string): boolean => {
  const delta = relative(pathKey(root), pathKey(path));
  return delta === '' || delta !== '..' && !delta.startsWith(`..${sep}`) && !isAbsolute(delta);
};

async function regularAncestors(path: string): Promise<void> {
  let current = resolve(path);
  while (true) {
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error('Lien symbolique ignoré.');
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
}
async function readBounded(path: string, limit: number): Promise<Buffer> {
  await regularAncestors(path);
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > limit) throw new Error('Taille ou type de fichier hors limites.');
  const handle = await open(path, 'r');
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error('Source modifiée pendant la lecture.');
    const bytes = Buffer.alloc(opened.size); let position = 0;
    while (position < bytes.length) {
      const result = await handle.read(bytes, position, bytes.length - position, position);
      if (!result.bytesRead) throw new Error('Source tronquée.'); position += result.bytesRead;
    }
    const after = await handle.stat(), final = await lstat(path);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || final.isSymbolicLink() ||
        final.dev !== opened.dev || final.ino !== opened.ino) throw new Error('Source modifiée pendant la lecture.');
    return bytes;
  } finally { await handle.close(); }
}
function modelFormat(bytes: Uint8Array, expected: 'nam' | 'wav'): void {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!raw.length || raw.length > MEMBER_LIMIT) throw new Error('Modèle vide ou supérieur à 64 Mio.');
  if (expected === 'wav') {
    if (raw.length < 12 || raw.toString('ascii', 0, 4) !== 'RIFF' || raw.toString('ascii', 8, 12) !== 'WAVE' ||
        raw.readUInt32LE(4) !== raw.length - 8) throw new Error('Cache IR incompatible avec un conteneur WAV RIFF complet.');
  } else {
    let value: unknown;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/^\uFEFF/, '')) as unknown; }
    catch { throw new Error('Modèle NAM JSON UTF-8 invalide.'); }
    if (typeof record(value).architecture !== 'string' || !String(record(value).architecture).trim()) throw new Error('Architecture absente du modèle NAM.');
  }
}
function text(value: unknown, maximum: number): string {
  return typeof value === 'string' && !/(?:Bearer\s|t3k_(?:pub|cs)_)/i.test(value)
    ? value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, maximum) : '';
}
function modelName(value: unknown, id: string, format: 'nam' | 'wav'): string {
  const clean = text(value, 180).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\.(?:nam|wav)$/i, '').replace(/[. ]+$/g, '').trim();
  return `${clean || `model-${id}`}.${format}`;
}
function safeTone(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length > 256 * 1024) return {};
  let tone: Record<string, unknown>;
  try { tone = record(JSON.parse(raw)); } catch { return {}; }
  let url = '';
  try { url = canonicalToneUrl(tone.url).url; } catch { /* Local captures need no public page. */ }
  const names = (value: unknown) => Array.isArray(value) ? value.slice(0, 100).flatMap(item => {
    const name = text(typeof item === 'string' ? item : record(item).name, 200); return name ? [name] : [];
  }) : [];
  const image = Array.isArray(tone.images) ? tone.images.find(value => typeof value === 'string' &&
    /^https:\/\/api\.tone3000\.com\/storage\/v1\/object\/public\/images\/[\w-]+\.(?:png|jpe?g|webp)$/i.test(value)) : undefined;
  return { title: text(tone.title, 300), description: text(tone.description, 20000),
    creator: text(record(tone.user).username, 200), license: text(tone.license, 500),
    gear: text(tone.gear, 100), ...(url ? { sourceToneUrl: url } : {}), ...(image ? { image } : {}),
    tags: names(tone.tags), makes: names(tone.makes) };
}

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let value = 0; value < 256; value++) {
      let item = value; for (let bit = 0; bit < 8; bit++) item = item & 1 ? 0xedb88320 ^ item >>> 1 : item >>> 1;
      crcTable[value] = item >>> 0;
    }
  }
  let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}
interface ZipEntry { name: string; rawName: Buffer; flags: number; method: number; crc: number; compressed: number; size: number; offset: number; symlink: boolean }

/** Audit bounded sources sequentially. `scanned` counts physical source files opened.
 * Visitor failures propagate and are never hidden as scan warnings.
 */
export async function scanResourceFiles(roots: ResourceScanRoot[], accept: ResourceAuditAccept,
  options: { exclude?: string[] } = {}): Promise<{ scanned: number; warnings: string[] }> {
  if (!Array.isArray(roots) || roots.length > 64 || roots.some(root => !root || !isAbsolute(root.path) ||
      !['disk', 'tone3000', 'reaper'].includes(root.target))) throw new Error('Racines musicales absolues requises (64 maximum).');
  const exclusions = (options.exclude ?? []).map(path => resolve(path));
  const excluded = (path: string): boolean => exclusions.some(root => inside(path, root));
  const warnings: string[] = []; let omittedWarnings = 0, scanned = 0, walked = 0, emitted = 0, total = 0, stopped = false;
  const sources = new Set<string>(), locations = new Set<string>();
  const warn = (message: string) => { if (warnings.length < MAX_WARNINGS) warnings.push(message); else omittedWarnings++; };
  async function emit(candidate: ResourceAuditCandidate): Promise<void> {
    if (locations.has(`${candidate.target}:${candidate.location}`)) return;
    modelFormat(candidate.bytes, candidate.format);
    if (++emitted > MAX_ENTRIES || total + candidate.bytes.byteLength > BATCH_LIMIT) throw new BudgetError('Limite de collecte atteinte : 4096 modèles ou 512 Mio.');
    total += candidate.bytes.byteLength; locations.add(`${candidate.target}:${candidate.location}`);
    try { await accept(candidate); } catch (error) { throw new VisitorError(error); }
  }
  async function embedded(root: ResourceScanRoot, path: string, document: ToneTree, sourceSha256: string, sourcePath = path): Promise<void> {
    let blocks = 0;
    const visit = async (node: ToneTree): Promise<void> => {
      const type = getToneProperty(node, 'type');
      if (node.type === 'ChainBlock' && (type === 'nam' || type === 'ir')) {
        if (++blocks > MAX_ENTRIES) throw new Error('Trop de blocs audio dans la source.');
        const format = type === 'nam' ? 'nam' : 'wav', active = getToneProperty(node, 'activeModelId');
        const rawId = getToneProperty(node, 'id'), blockId = text(rawId, 200) || String(blocks);
        const toneRaw = getToneProperty(node, 'toneJson'), metadata = safeTone(toneRaw);
        let models: Record<string, unknown>[] = [];
        if (typeof toneRaw === 'string' && toneRaw.length <= 256 * 1024) {
          try { const rawModels = record(JSON.parse(toneRaw)).models; if (Array.isArray(rawModels)) models = rawModels.slice(0, 4096).map(record); } catch { /* Optional author metadata. */ }
        }
        const caches = node.children.filter(child => child.type === 'ModelCache');
        if (caches.length > 1) { warn(`${path} : cache de bloc ambigu, ignoré.`); return; }
        const values = (caches[0]?.children ?? []).filter(child => child.type === 'CachedModel');
        const ids = values.map(value => getToneProperty(value, 'modelId'));
        if (ids.some(id => typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id > 0x7fffffff) || new Set(ids).size !== ids.length) {
          warn(`${path} : identifiants de modèles dupliqués ou invalides, bloc ignoré.`); return;
        }
        const cached = new Set<string>();
        for (const value of values) {
          const id = String(getToneProperty(value, 'modelId')), properties = value.properties.filter(value => value.name === 'data');
          if (properties.length !== 1 || properties[0].value.type !== 'binary') { warn(`${path} : modèle ${id}, données binaires absentes.`); continue; }
          const model = models.find(value => String(value.id) === id), bytes = properties[0].value.data;
          try {
            await emit({ target: root.target, location: `${path}#block=${encodeURIComponent(blockId)}&model=${id}`,
              fileName: modelName(model?.name ?? metadata.title, id, format), format, bytes, embedded: true,
              metadata: { ...metadata, source: root.target === 'reaper' ? 'reaper-tone3000-cache' : 'tone3000-preset-cache',
                containerPath: sourcePath, containerSha256: sourceSha256, blockId, modelId: Number(id),
                active: id === String(active), sourceByteLength: bytes.length, sourceSha256: hash(bytes) } });
            cached.add(id);
          } catch (error) {
            if (error instanceof VisitorError || error instanceof BudgetError) throw error;
            warn(`${path} : modèle ${id} incompatible avec le type déclaré, ignoré.`);
          }
        }
        if (!cached.has(String(active))) warn(`${path} : modèle actif ${String(active).slice(0, 20)} absent du cache binaire valide.`);
        // Never follow URLs to arbitrary files or the network. Only explicit audit roots are trusted.
        for (const model of models) {
          const id = String(model.id);
          if (cached.has(id) || typeof model.model_url !== 'string' || !model.model_url.startsWith('file:')) continue;
          try {
            const url = new URL(model.model_url);
            if (url.hostname && url.hostname !== 'localhost' || url.search || url.hash) throw new Error('Référence locale non canonique.');
            const external = resolve(fileURLToPath(url));
            if (excluded(external) || !roots.some(candidate => inside(external, candidate.path))) throw new Error('Référence hors des racines de collecte.');
            const bytes = await readBounded(external, MEMBER_LIMIT);
            await emit({ target: root.target, location: `${path}#block=${encodeURIComponent(blockId)}&model=${encodeURIComponent(id)}&external`,
              fileName: modelName(model.name, id, format), format, bytes, metadata: { ...metadata,
                source: 'tone3000-local-reference', containerPath: sourcePath, containerSha256: sourceSha256,
                externalPath: external, blockId, modelId: Number.isSafeInteger(Number(id)) ? Number(id) : id,
                active: id === String(active), sourceSha256: hash(bytes) } });
          } catch (error) {
            if (error instanceof VisitorError || error instanceof BudgetError) throw error;
            warn(`${path} : référence locale du modèle ignorée (absente, hors périmètre ou invalide).`);
          }
        }
        return;
      }
      for (const child of node.children) await visit(child);
    };
    await visit(document);
  }
  async function zip(root: ResourceScanRoot, path: string): Promise<void> {
    await regularAncestors(path); const info = await lstat(path);
    if (!info.isFile() || info.size < 22 || info.size > BATCH_LIMIT) throw new Error('Archive ZIP hors limites.');
    const handle = await open(path, 'r');
    const initial = await handle.stat();
    const read = async (offset: number, size: number): Promise<Buffer> => {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > initial.size || size > MEMBER_LIMIT) throw new Error('Segment ZIP hors limites.');
      const bytes = Buffer.alloc(size); let position = 0;
      while (position < size) { const part = await handle.read(bytes, position, size - position, offset + position); if (!part.bytesRead) throw new Error('ZIP tronqué.'); position += part.bytesRead; }
      const after = await handle.stat(), final = await lstat(path);
      if (after.size !== initial.size || after.mtimeMs !== initial.mtimeMs || final.isSymbolicLink() || final.dev !== initial.dev || final.ino !== initial.ino) throw new Error('Archive modifiée pendant la lecture.');
      return bytes;
    };
    try {
      if (initial.dev !== info.dev || initial.ino !== info.ino || initial.size !== info.size) throw new Error('Archive modifiée.');
      const tailOffset = Math.max(0, initial.size - 65_557), tail = await read(tailOffset, initial.size - tailOffset);
      let end = -1;
      for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { end = i; break; }
      if (end < 0 || tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw new Error('ZIP multivolume ou fin invalide.');
      const count = tail.readUInt16LE(end + 10), directorySize = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
      if (count > MAX_ENTRIES || count !== tail.readUInt16LE(end + 8) || directorySize > 8 * 1024 * 1024 ||
          offset === 0xffffffff || offset + directorySize !== tailOffset + end) throw new Error('Annuaire ZIP hors limites ou ZIP64 non pris en charge.');
      const directory = await read(offset, directorySize), entries: ZipEntry[] = [], names = new Set<string>(); let cursor = 0;
      for (let index = 0; index < count; index++) {
        if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Annuaire ZIP invalide.');
        const nameLength = directory.readUInt16LE(cursor + 28), extraLength = directory.readUInt16LE(cursor + 30), commentLength = directory.readUInt16LE(cursor + 32);
        if (cursor + 46 + nameLength + extraLength + commentLength > directory.length || directory.readUInt16LE(cursor + 34)) throw new Error('Entrée ZIP tronquée ou multivolume.');
        const rawName = directory.subarray(cursor + 46, cursor + 46 + nameLength), flags = directory.readUInt16LE(cursor + 8);
        let name: string;
        try { name = new TextDecoder('utf-8', { fatal: true }).decode(rawName); }
        catch { if (flags & 0x800) throw new Error('Nom ZIP UTF-8 invalide.'); name = rawName.toString('latin1'); }
        const parts = name.replaceAll('\\', '/').replace(/\/$/, '').split('/');
        if (!name || name.length > 4096 || /[\x00-\x1f\x7f:]/.test(name) || /^[\\/]/.test(name) || parts.some(part => !part || part === '.' || part === '..')) throw new Error('Chemin ZIP non canonique.');
        const key = name.replaceAll('\\', '/'); if (names.has(key)) throw new Error('Nom ZIP dupliqué.'); names.add(key);
        const entry: ZipEntry = { name: key, rawName, flags, method: directory.readUInt16LE(cursor + 10), crc: directory.readUInt32LE(cursor + 16),
          compressed: directory.readUInt32LE(cursor + 20), size: directory.readUInt32LE(cursor + 24), offset: directory.readUInt32LE(cursor + 42),
          symlink: (directory.readUInt32LE(cursor + 38) >>> 16 & 0xf000) === 0xa000 };
        cursor += 46 + nameLength + extraLength + commentLength;
        // macOS resource forks are metadata, even when they inherit a model extension.
        const appleMetadata = parts.includes('__MACOSX') || parts[parts.length - 1].startsWith('._');
        if (!appleMetadata && !key.endsWith('/') && (extname(key).toLowerCase() === '.nam' || root.allowWav && extname(key).toLowerCase() === '.wav')) entries.push(entry);
      }
      if (cursor !== directory.length) throw new Error('Données ZIP inattendues dans l’annuaire.');
      for (const entry of entries) {
        if (entry.symlink) { warn(`${path} : lien symbolique ZIP ignoré.`); continue; }
        if (entry.flags & ~0x80e || ![0, 8].includes(entry.method)) { warn(`${path} : modèle ZIP chiffré ou compression non prise en charge.`); continue; }
        if (entry.size < 1 || entry.size > MEMBER_LIMIT || entry.compressed > MEMBER_LIMIT) { warn(`${path} : modèle ZIP supérieur à 64 Mio ou vide.`); continue; }
        const local = await read(entry.offset, 30);
        if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== entry.flags || local.readUInt16LE(8) !== entry.method) throw new Error('Entêtes ZIP local et central incohérents.');
        const nameLength = local.readUInt16LE(26), extraLength = local.readUInt16LE(28);
        if (!(await read(entry.offset + 30, nameLength)).equals(entry.rawName)) throw new Error('Nom ZIP local incohérent.');
        if (!(entry.flags & 8) && (local.readUInt32LE(14) !== entry.crc || local.readUInt32LE(18) !== entry.compressed || local.readUInt32LE(22) !== entry.size)) throw new Error('Tailles ZIP incohérentes.');
        const dataOffset = entry.offset + 30 + nameLength + extraLength;
        if (dataOffset + entry.compressed > offset) throw new Error('Données ZIP hors du conteneur.');
        if (total + entry.size > BATCH_LIMIT || emitted >= MAX_ENTRIES) throw new BudgetError('Limite de collecte atteinte : 4096 modèles ou 512 Mio.');
        const compressed = await read(dataOffset, entry.compressed);
        const bytes = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.min(entry.size, MEMBER_LIMIT) });
        if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw new Error('CRC ou taille ZIP différent de l’annuaire.');
        const format = extname(entry.name).toLowerCase() === '.nam' ? 'nam' : 'wav';
        // A malformed model must not hide later valid members. Integrity/header,
        // visitor and budget failures stay outside this narrow format-only catch.
        try { modelFormat(bytes, format); }
        catch { warn(`${path}!/${entry.name} : format de modèle invalide, membre ignoré.`); continue; }
        await emit({ target: root.target, location: `${path}!/${entry.name}`, fileName: modelName(basename(entry.name), 'zip-model', format), format, bytes, embedded: true,
          metadata: { source: 'zip-member', archivePath: path, archiveEntry: entry.name, archiveCrc32: entry.crc.toString(16).padStart(8, '0'),
            sourceSha256: hash(bytes), sourceByteLength: bytes.length } });
      }
    } finally { await handle.close(); }
  }
  async function rpp(root: ResourceScanRoot, path: string, bytes: Buffer): Promise<void> {
    const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r?\n/); let plugins = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*<VST\b.*TONE3000/i.test(lines[i])) continue;
      if (++plugins > 32) throw new Error('Plus de 32 instances TONE3000 dans le RPP.');
      let end = i + 1; while (end < lines.length && lines[end].trim() !== '>') end++;
      if (end === lines.length) throw new Error('État de plugin RPP tronqué.');
      const encoded = lines.slice(i + 1, end).map(line => line.trim()).filter(line => /^[A-Za-z0-9+/=]{16,}$/.test(line)).join('');
      if (encoded.length > 180 * 1024 * 1024 || encoded.length % 4) throw new Error('État TONE3000 RPP hors limites.');
      const state = Buffer.from(encoded, 'base64'), signature = Buffer.from('T3KBTONE3000State\0'), start = state.indexOf(signature);
      const componentSize = start >= 8 ? state.readUInt32LE(start - 8) : 0;
      if (start < 8 || start > 512 || state.readUInt32LE(start - 4) !== 1 || componentSize < signature.length ||
          componentSize > CONTAINER_LIMIT || start + componentSize > state.length || state.length > CONTAINER_LIMIT ||
          state.toString('base64') !== encoded) { warn(`${path} : état TONE3000 RPP non qualifié, ignoré.`); i = end; continue; }
      // Reuse the bounded ValueTree reader on a private copy with only its root type renamed.
      const document = parseTonePreset(Buffer.concat([Buffer.from('T3KBT3KPreset\0'), state.subarray(start + signature.length, start + componentSize)]));
      if (getToneProperty(document.root, 'schemaVersion') !== 1) throw new Error('Schéma TONE3000 RPP non qualifié.');
      await embedded({ ...root, target: 'reaper' }, `${path}#tone-instance=${plugins}`, document.root, hash(bytes), path);
      i = end;
    }
  }
  async function source(root: ResourceScanRoot, path: string): Promise<void> {
    const extension = extname(path).toLowerCase();
    if (!['.nam', '.t3kpreset', '.zip', '.rpp'].includes(extension) && !(root.allowWav && extension === '.wav')) return;
    const key = `${root.target}:${pathKey(path)}`; if (sources.has(key)) return; sources.add(key); scanned++;
    try {
      if (extension === '.zip') await zip(root, path);
      else {
        const bytes = await readBounded(path, extension === '.nam' || extension === '.wav' ? MEMBER_LIMIT : CONTAINER_LIMIT);
        if (extension === '.t3kpreset') {
          const document = parseTonePreset(bytes);
          if (getToneProperty(document.root, 'schemaVersion') !== 1) throw new Error('Schéma de preset TONE3000 non qualifié.');
          await embedded(root, path, document.root, hash(bytes));
        } else if (extension === '.rpp') await rpp(root, path, bytes);
        else await emit({ target: root.target, location: path, fileName: basename(path), format: extension === '.nam' ? 'nam' : 'wav',
          bytes, metadata: { source: 'local-file-scan', sourceSha256: hash(bytes) } });
      }
    } catch (error) {
      if (error instanceof VisitorError) throw error;
      if (error instanceof BudgetError) { stopped = true; warn(error.message); return; }
      warn(`${path} : ${error instanceof Error ? error.message.slice(0, 250) : 'source illisible.'}`);
    }
  }
  async function walk(root: ResourceScanRoot, path: string, depth: number): Promise<void> {
    if (stopped || excluded(path)) return;
    if (++walked > MAX_FILES) { stopped = true; warn('Limite de parcours atteinte : 25 000 entrées.'); return; }
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) { warn(`${path} : lien symbolique ignoré.`); return; }
      if (info.isFile()) { await source(root, path); return; }
      if (!info.isDirectory()) return;
      if (depth >= MAX_DEPTH) { warn(`${path} : profondeur supérieure à 12, dossier ignoré.`); return; }
      await regularAncestors(path);
      const entries = await readdir(path, { withFileTypes: true });
      for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (stopped) break;
        if (entry.isDirectory() && TECHNICAL_DIRECTORIES.has(entry.name.toLowerCase())) continue;
        await walk(root, resolve(path, entry.name), depth + 1);
      }
    } catch (error) {
      if (error instanceof VisitorError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(`${path} : dossier ou fichier non accessible.`);
    }
  }
  try { for (const root of roots) { if (stopped) break; await walk(root, resolve(root.path), 0); } }
  catch (error) { if (error instanceof VisitorError) throw error.original; throw error; }
  if (omittedWarnings) warnings.push(`${omittedWarnings} avertissements supplémentaires non affichés.`);
  return { scanned, warnings };
}
