/** GP-150 names and retained upload originals; never download audio or restore a binding. */
import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import type { ValetonBleInventory } from '../src/domain.js';
import type { ResourceAuditAccept, ResourceAuditRemoteFile } from './resource-audit-input.js';
import { validateValetonInventory } from './valeton-inventory.js';

const MAX_SOURCE = 64 * 1024 * 1024;
const MAX_JOURNAL = 128 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Objet de journal invalide.');
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Texte de journal invalide.');
  return value;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Empreinte de journal invalide.');
  return value;
}

/** Name observations retain namespaces and indices; duplicate names remain separate entries. */
export function auditValetonFiles(value: ValetonBleInventory): ResourceAuditRemoteFile[] {
  const inventory = validateValetonInventory(value), files: ResourceAuditRemoteFile[] = [];
  for (const row of inventory.nams) {
    if (row.empty || row.invalidName || row.slot < 1 || row.slot > 20) continue;
    files.push({ target: 'valeton', location: `NAM:${row.slot}`, name: row.name, kind: 'nam',
      observedAt: inventory.observedAt!, verification: 'name-index' });
  }
  for (const row of inventory.irs) {
    if (row.empty || row.invalidName) continue;
    files.push({ target: 'valeton', location: `IR:${row.slot + 1}`, name: row.name, kind: 'ir',
      observedAt: inventory.observedAt!, verification: 'name-index' });
  }
  return files;
}

/** An occupied slot with an unreadable name never establishes absence from the native index. */
export function isValetonAuditComplete(value: ValetonBleInventory): boolean {
  const inventory = validateValetonInventory(value);
  return !inventory.nams.some(row => row.slot >= 1 && row.slot <= 20 && row.invalidName)
    && !inventory.irs.some(row => row.invalidName);
}

async function directory(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Dossier de journal non régulier.');
  // Reject junctions/symlinks in the supplied root and its derived child paths.
  if ((await realpath(path)).toLocaleLowerCase() !== resolve(path).toLocaleLowerCase()) throw new Error('Dossier de journal redirigé.');
}

async function boundedFile(path: string, maximum: number): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > maximum) throw new Error('Fichier de journal non régulier ou trop volumineux.');
  const handle = await open(path, 'r');
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error('Fichier de journal changé pendant la lecture.');
    const bytes = Buffer.alloc(opened.size);
    let position = 0;
    while (position < bytes.length) {
      const read = await handle.read(bytes, position, bytes.length - position, position);
      if (!read.bytesRead) throw new Error('Fichier de journal tronqué.');
      position += read.bytesRead;
    }
    const after = await handle.stat(), current = await lstat(path);
    const extra = await handle.read(Buffer.alloc(1), 0, 1, position);
    if (extra.bytesRead || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || current.isSymbolicLink()
      || current.dev !== before.dev || current.ino !== before.ino || current.size !== before.size || current.mtimeMs !== before.mtimeMs) throw new Error('Fichier de journal changé pendant la lecture.');
    return bytes;
  } finally { await handle.close(); }
}
async function json(path: string): Promise<Record<string, unknown>> {
  return record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await boundedFile(path, MAX_JOURNAL))));
}
function timestamp(name: string, fallback: string): string {
  const match = /^resource-upload-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{0,6})Z-/.exec(name);
  if (!match) return fallback;
  const date = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7].padEnd(3, '0').slice(0, 3)}Z`;
  return Number.isFinite(Date.parse(date)) ? date : fallback;
}

/** Recover only bounded, hash-checked originals inside the caller's GP-150 journal directory.
 * Deletion never suppresses a useful local original, and recovery never recreates installation state.
 */
export async function recoverValetonUploadSources(root: string, accept: ResourceAuditAccept): Promise<{ scanned: number; warnings: string[] }> {
  let scanned = 0;
  const warnings: string[] = [];
  if (!isAbsolute(root)) throw new Error('Dossier de journaux GP-150 absolu requis.');
  try { await directory(root); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { scanned, warnings };
    throw error;
  }
  const children = (await readdir(root, { withFileTypes: true })).filter(child => child.name.startsWith('resource-upload-')).sort((a, b) => a.name.localeCompare(b.name));
  if (children.length > 10000) throw new Error('Trop de journaux GP-150 à vérifier.');
  for (const child of children) {
    try {
      if (!/^resource-upload-[A-Za-z0-9-]{1,140}$/.test(child.name) || !child.isDirectory() || child.isSymbolicLink()) throw new Error('Dossier d’envoi GP-150 invalide.');
      const run = join(root, child.name);
      await directory(run);
      const reportPath = join(run, 'report.json'), report = await json(reportPath);
      if (report.schema !== 'rigstudio.gp150.resource-upload.v1') throw new Error('Schéma d’envoi GP-150 inconnu.');
      if (report.kind === 'snaptone') continue;
      if (report.kind !== 'nam' && report.kind !== 'ir') throw new Error('Type de ressource GP-150 invalide.');
      const slot = report.slot;
      if (!Number.isInteger(slot) || (slot as number) < 1 || (slot as number) > 20) throw new Error('Slot GP-150 invalide.');
      let plan: Record<string, unknown>;
      try { plan = await json(join(run, 'plan.json')); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const previewId = text(report.previewId, 36);
        if (!UUID.test(previewId)) throw new Error('Identifiant de préparation GP-150 invalide.');
        const preview = join(root, `resource-preview-${previewId}`);
        await directory(preview);
        plan = await json(join(preview, 'plan.json'));
        if (plan.nativePreviewId !== previewId) throw new Error('Préparation GP-150 incohérente.');
      }
      if (plan.schema !== 'rigstudio.gp150.resource-preview.v1' || plan.kind !== report.kind || plan.slot !== slot
        || plan.name !== report.name || plan.address !== report.address) throw new Error('Rapport et préparation GP-150 incohérents.');
      const source = record(plan.source), format = report.kind === 'nam' ? 'nam' : 'wav';
      // NAMB cannot reconstruct its Full NAM original, and SnapTone is a separate format.
      if (source.format !== format) continue;
      if (source.kind !== report.kind) throw new Error('Source GP-150 de type incohérent.');
      const sourceSha256 = hash(source.sha256);
      if (hash(report.sourceSha256) !== sourceSha256) throw new Error('Empreintes source GP-150 incohérentes.');
      if (!Number.isInteger(source.byteLength) || (source.byteLength as number) < 1 || (source.byteLength as number) > MAX_SOURCE) throw new Error('Taille source GP-150 invalide.');
      const sourceName = text(source.name, 1000), basename = win32.basename(sourceName.replaceAll('/', '\\'));
      if (!basename.toLowerCase().endsWith(`.${format}`) || !basename.trim()) throw new Error('Nom de source GP-150 invalide.');
      const fileName = basename.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_');
      const sourcePath = join(run, 'source.bin');
      scanned++;
      const bytes = await boundedFile(sourcePath, MAX_SOURCE);
      if (bytes.length !== source.byteLength || digest(bytes) !== sourceSha256) throw new Error('Original GP-150 modifié ou tronqué.');
      const info = await lstat(sourcePath), address = typeof report.address === 'string' ? text(report.address, 200) : undefined;
      await accept({ target: 'disk', location: sourcePath, fileName, format, bytes,
        metadata: { auditUploadHistory: { slot, ...(address ? { address } : {}), kind: report.kind,
          reportedName: text(report.name), uploadedAt: timestamp(child.name, info.mtime.toISOString()), sourceSha256, reportPath,
          uploaded: report.uploaded === true, verified: report.verified === true, remoteContentVerified: false } } });
    } catch (error) {
      warnings.push(`Original local GP-150 ignoré : ${child.name}. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { scanned, warnings };
}
