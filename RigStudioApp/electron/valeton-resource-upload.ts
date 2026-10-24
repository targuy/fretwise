/** File selection, immutable originals and single-use GP-150 resource upload approvals. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, link, unlink } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Rig, ToneResource, ValetonBleResourcePicked, ValetonBleResourcePreview,
  ValetonBleResourceSource, ValetonBleResourceUploadResult, ValetonResourceVerification,
  ValetonBleResourceDeletePreview, ValetonBleResourceDeleteResult } from '../src/domain.js';
import { ValetonBluetooth } from './valeton-bluetooth.js';

const MAX_FILE = 64 * 1024 * 1024;
const TTL = 10 * 60 * 1000;
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Réponse d’import GP-150 invalide.');
  return value as Record<string, unknown>;
};
function text(value: unknown, maximum = 2000): string {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw new Error('Texte d’import GP-150 invalide.');
  return value;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Empreinte d’import GP-150 invalide.');
  return value;
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) throw new Error('Aperçu d’import GP-150 invalide ou expiré.');
  return value;
}
function deviceAddress(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{2}(?::[a-f0-9]{2}){5}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(value)) throw new Error('Sélectionnez un GP-150 détecté par Bluetooth.');
  return value;
}
function warnings(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 256) throw new Error('Avertissements d’import GP-150 invalides.');
  return value.map(item => text(item, 4000));
}
function verification(value: unknown): ValetonResourceVerification {
  if (value === 'name' || value === 'ack-name-slot') return 'ack-name-slot';
  if (value === 'binary' || value === 'none') return value;
  throw new Error('Niveau de vérification GP-150 inconnu.');
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('État d’import GP-150 incomplet.');
  return value;
}
function conversion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return text(value, 16000);
  const details = object(value);
  if (typeof details.sourceSampleRate === 'number' && typeof details.outputSampleRate === 'number') {
    return `WAV ${details.sourceSampleRate} Hz, ${details.sourceChannels} canal(aux), ${details.sourceBitsPerSample} bits → `
      + `${details.outputSampleRate} Hz, ${details.outputChannels} canal, ${details.outputBitsPerSample} bits, ${details.outputSamples} échantillons.`
      + (details.cropped === true ? ` ${details.croppedSamples} échantillons retirés pour le format GP-150.` : '');
  }
  const profile = typeof details.profile === 'string' ? details.profile : '';
  if (profile.startsWith('nam-')) return 'Capture NAM convertie vers le profil GP-150 compatible. Fichier original conservé.';
  if (profile.includes('snaptone') || profile.includes('clo')) return 'Capture SnapTone préparée pour le GP-150. Fichier original conservé.';
  return 'Fichier préparé pour le GP-150. Fichier original conservé.';
}
function resourceName(value: unknown, kind: ValetonBleResourceSource['kind']): string {
  const limit = kind === 'ir' ? 10 : kind === 'nam' ? 15 : 14;
  if (typeof value !== 'string' || !value || value.length > limit || !/^[\x20-\x7e]+$/.test(value)
      || /[\\/]/.test(value) || value.trim() !== value) throw new Error(`Nom de ressource GP-150 : 1 à ${limit} caractères ASCII imprimables, sans slash ni espaces aux extrémités.`);
  return value;
}
function observedName(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Texte d’import GP-150 invalide.');
  // Display only: keep the original bytes in the native approval/report. Never turn a
  // corrupt name into a plausible identity by stripping its control characters.
  return value.length > 300 || /[\x00-\x1f\x7f\ufffd]/.test(value) ? 'Nom illisible' : value;
}
function targetSlot(value: unknown, kind: ValetonBleResourceSource['kind']): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > (kind === 'snaptone' ? 100 : 20)) throw new Error('Choisissez un emplacement de ressource GP-150 valide.');
  return Number(value);
}
function safeEvidence(value: unknown, directory: string): string {
  const path = text(value, 4096), inside = relative(resolve(directory), resolve(path));
  if (!isAbsolute(path) || !inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) throw new Error('Chemin de preuve GP-150 invalide.');
  return path;
}

interface RetainedFile { path: string; fileName: string; format: ValetonBleResourceSource['format']; byteLength: number; sha256: string }
interface PickedFile { retained: RetainedFile; source: ValetonBleResourceSource; preparedSha256?: string }
interface Approval { nativePreviewId: string; nativePlanSha256: string; address: string; file: PickedFile; backup?: PickedFile; preview: ValetonBleResourcePreview; libraryHash: string }
interface DeleteApproval {
  nativePreviewId: string; nativePlanSha256: string; address: string; nativeName: string;
  backup?: PickedFile; backupSha256?: string; preview: ValetonBleResourceDeletePreview; libraryHash: string;
}
export interface ValetonResourceUploadOutcome {
  result: ValetonBleResourceUploadResult;
  association?: { address: string; slot: number; kind: ValetonBleResourceSource['kind']; resource: ToneResource };
}
export interface ValetonResourceDeleteOutcome {
  result: ValetonBleResourceDeleteResult;
  deletedTarget?: { address: string; slot: number; kind: ValetonBleResourceSource['kind'] };
}
/** Forget only a proven deleted installation; the library document remains reusable. */
export function valetonDeletionUpdates(resources: readonly ToneResource[], target: { kind: ValetonBleResourceSource['kind']; slot: number }, observedAt: string): ToneResource[] {
  return resources.filter(resource => resource.kind === target.kind
    && resource.bindings.some(binding => binding.target === 'valeton' && binding.slot === target.slot && binding.confirmed))
    .map(resource => ({ ...resource, bindings: resource.bindings.map(binding => binding.target === 'valeton' && binding.slot === target.slot ? { ...binding, confirmed: false } : binding),
      metadata: { ...resource.metadata, valetonObservation: { ...(resource.metadata.valetonObservation as Record<string, unknown> ?? {}),
        present: false, status: 'deleted-on-device', observedAt } } }));
}
interface Runtime {
  bluetooth: ValetonBluetooth; directory: string;
  resources: () => ToneResource[]; rigs: () => Rig[]; now?: () => number;
}

/** No renderer-provided paths. Native inspector independently validates copied content. */
export class ValetonResourceUploads {
  private files = new Map<string, PickedFile>();
  private approvals = new Map<string, Approval>();
  private deleteApprovals = new Map<string, DeleteApproval>();
  private readonly now: () => number;
  constructor(private readonly runtime: Runtime) {
    if (!isAbsolute(runtime.directory)) throw new Error('Dossier de fichiers GP-150 absolu requis.');
    this.now = runtime.now ?? Date.now;
  }

  private async read(path: string): Promise<Buffer> {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > MAX_FILE) throw new Error('Fichier GP-150 attendu, de 1 octet à 64 Mio.');
    const handle = await open(path, 'r');
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.size !== info.size || before.size < 1 || before.size > MAX_FILE) throw new Error('Fichier modifié pendant la lecture.');
      const bytes = Buffer.alloc(before.size); let position = 0;
      while (position < bytes.length) {
        const part = await handle.read(bytes, position, bytes.length - position, position);
        if (!part.bytesRead) throw new Error('Fichier modifié pendant la lecture.');
        position += part.bytesRead;
      }
      const extra = await handle.read(Buffer.alloc(1), 0, 1, position), after = await handle.stat();
      if (extra.bytesRead || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('Fichier modifié pendant la lecture.');
      return bytes;
    } finally { await handle.close(); }
  }

  private async retain(path: string): Promise<RetainedFile> {
    const format = extname(path).slice(1).toLowerCase();
    if (!['nam', 'namb', 'wav', 'clo', 'vtsi'].includes(format)) throw new Error('Choisir un fichier NAM, NAMB, WAV, CLO ou VTSI.');
    const bytes = await this.read(path), digest = sha(bytes);
    await mkdir(this.runtime.directory, { recursive: true });
    const target = join(this.runtime.directory, `${digest}.${format}`), temporary = `${target}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes); await handle.sync(); await handle.close();
      try { await link(temporary, target); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      const saved = await this.read(target);
      if (sha(saved) !== digest) throw new Error('Copie GP-150 existante endommagée : aucun fichier écrasé.');
    } finally {
      await handle.close().catch(() => undefined);
      await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
    }
    return { path: target, fileName: basename(path), format: format as RetainedFile['format'], byteLength: bytes.length, sha256: digest };
  }

  private async verifyFile(file: PickedFile): Promise<void> {
    const bytes = await this.read(file.retained.path);
    if (bytes.length !== file.retained.byteLength || sha(bytes) !== file.retained.sha256) throw new Error('Copie locale GP-150 modifiée. Réimportez le fichier original.');
  }
  private sourcePayload(file: PickedFile): Record<string, unknown> {
    return { sourcePath: file.retained.path, sourceSha256: file.retained.sha256, sourceFormat: file.retained.format, sourceName: file.retained.fileName };
  }
  private source(value: unknown, retained: RetainedFile): { source: ValetonBleResourceSource; preparedSha256?: string } {
    const source = object(value), kind = source.kind;
    const expectedKind = retained.format === 'nam' || retained.format === 'namb' ? 'nam' : retained.format === 'wav' ? 'ir' : 'snaptone';
    if (kind !== expectedKind || hash(source.sha256) !== retained.sha256 || source.byteLength !== retained.byteLength
        || text(source.name ?? source.fileName, 300) !== retained.fileName) throw new Error('Le fichier inspecté ne correspond pas à la copie locale.');
    return { source: { fileName: retained.fileName, kind: expectedKind, byteLength: retained.byteLength, sha256: retained.sha256,
      format: retained.format, ...(source.conversion === undefined ? {} : { conversion: conversion(source.conversion) }) },
      ...(source.preparedSha256 === undefined ? {} : { preparedSha256: hash(source.preparedSha256) }) };
  }
  private libraryState() {
    const resources = this.runtime.resources(), rigs = this.runtime.rigs();
    return { resources, rigs, hash: sha(JSON.stringify({ resources: [...resources].sort((a, b) => a.id.localeCompare(b.id)), rigs: [...rigs].sort((a, b) => a.id.localeCompare(b.id)) })) };
  }
  private localDependencies(kind: ValetonBleResourceSource['kind'], slot: number, library: ReturnType<ValetonResourceUploads['libraryState']>) {
    const resourceIds = new Set(library.resources.filter(resource => resource.kind === kind && resource.bindings.some(binding => binding.target === 'valeton' && binding.slot === slot && binding.confirmed)).map(resource => resource.id));
    const nativeId = kind === 'nam' ? `valeton:3:${0x10000000 + slot - 1}` : kind === 'ir' ? `valeton:6:${0x0a100000 + slot - 1}` : undefined;
    return library.rigs.flatMap(rig => {
      const matches = rig.blocks.filter(block => (nativeId && block.equipmentId === nativeId) || (block.resourceId && resourceIds.has(block.resourceId)));
      return matches.length ? [{ id: rig.id, name: rig.name, revision: rig.revision, enabled: matches.some(block => block.enabled) }] : [];
    });
  }

  /** Called only with a path returned by the main-process native file picker. */
  async pick(path: string): Promise<ValetonBleResourcePicked> {
    return this.runtime.bluetooth.resourceOperation(false, async operation => {
      const retained = await this.retain(path), partial = { retained } as PickedFile;
      const response = await operation.request('gp150.resource.inspect', { ...this.sourcePayload(partial), evidenceDir: operation.evidenceDirectory });
      const inspected = this.source(response.source, retained), file = { retained, ...inspected }, fileId = randomUUID();
      this.files.set(fileId, file);
      while (this.files.size > 32) this.files.delete(this.files.keys().next().value!);
      const limit = file.source.kind === 'ir' ? 10 : file.source.kind === 'nam' ? 15 : 14;
      const suggested = basename(retained.fileName, extname(retained.fileName)).normalize('NFKD').replace(/[^\x20-\x7e]|[\\/]/g, '').trim().slice(0, limit).trim() || 'RESOURCE';
      return { fileId, source: file.source, suggestedName: suggested };
    });
  }

  async preview(input: { fileId: unknown; address: unknown; slot: unknown; name: unknown; backupFileId?: unknown; backupOriginalConfirmed?: unknown }): Promise<ValetonBleResourcePreview> {
    const file = this.files.get(identifier(input.fileId));
    if (!file) throw new Error('Fichier GP-150 absent de cette session. Choisissez-le à nouveau.');
    const address = deviceAddress(input.address), slot = targetSlot(input.slot, file.source.kind), name = resourceName(input.name, file.source.kind);
    let backup: PickedFile | undefined;
    if (input.backupFileId !== undefined) {
      backup = this.files.get(identifier(input.backupFileId));
      if (!backup || input.backupOriginalConfirmed !== true) throw new Error('Choisissez et confirmez le fichier original actuellement installé dans cet emplacement.');
      if (backup.source.kind !== file.source.kind) throw new Error('Le fichier de sauvegarde doit être du même type que le nouveau fichier.');
    } else if (input.backupOriginalConfirmed === true) throw new Error('Choisissez le fichier original à sauvegarder.');
    return this.runtime.bluetooth.resourceOperation(false, async operation => {
      await this.verifyFile(file);
      if (backup) await this.verifyFile(backup);
      const library = this.libraryState();
      const response = await operation.request('gp150.resource.preview', { ...this.sourcePayload(file), address, slot, name, evidenceDir: operation.evidenceDirectory,
        ...(backup ? { backupSourcePath: backup.retained.path, backupSourceSha256: backup.retained.sha256,
          backupSourceFormat: backup.retained.format, backupSourceName: backup.retained.fileName, backupConfirmed: true } : {}) });
      if (this.libraryState().hash !== library.hash) throw new Error('La bibliothèque a changé pendant l’aperçu. Préparez à nouveau l’import.');
      const device = object(response.device), expiry = Date.parse(text(response.expiresAt, 80));
      if (deviceAddress(device.id).toLowerCase() !== address.toLowerCase() || response.slot !== slot || response.displaySlot !== slot || response.name !== name
          || response.presetsScanned !== 200 || !Number.isFinite(expiry) || expiry <= this.now()) throw new Error('Aperçu GP-150 incomplet ou différent de la destination demandée.');
      const inspected = this.source(response.source, file.retained);
      const backupSource = backup && response.backupSource != null ? this.source(response.backupSource, backup.retained).source : undefined;
      if (backup && response.occupied === true && response.allowed === true && !backupSource) throw new Error('Preuve du fichier original absent de l’aperçu GP-150.');
      const occupied = boolean(response.occupied), backupAvailable = boolean(response.backupAvailable), allowed = boolean(response.allowed);
      if (!Array.isArray(response.dependentPresets) || response.dependentPresets.length > 201) throw new Error('Liste des presets dépendants GP-150 incomplète.');
      const dependentPresets = response.dependentPresets.map(value => {
        const row = object(value), index = row.slot ?? row.slot0;
        if (!Number.isInteger(index) || Number(index) < 0 || Number(index) > 199) throw new Error('Preset dépendant GP-150 invalide.');
        return { slot: Number(index), name: text(row.name, 80), ...(typeof row.enabled === 'boolean' ? { enabled: row.enabled } : {}) };
      });
      const id = randomUUID();
      const preview: ValetonBleResourcePreview = {
        id, expiresAt: new Date(Math.min(expiry, this.now() + TTL)).toISOString(), source: inspected.source,
        device: { id: address, name: text(device.name, 200), ...(device.firmware === undefined ? {} : { firmware: text(device.firmware, 80) }) },
        slot, displaySlot: slot, name, occupied, backupAvailable, dependentPresets,
        dependentLibraryRigs: this.localDependencies(file.source.kind, slot, library), verificationLevel: verification(response.verificationLevel),
        allowed: allowed && (!occupied || backupAvailable), warnings: [...warnings(response.warnings), ...warnings(object(response.source).warnings)],
        ...(response.occupiedName === undefined && response.replacedName === undefined ? {} : { occupiedName: observedName(response.occupiedName ?? response.replacedName) }),
        ...(response.blockedReason === undefined ? {} : { blockedReason: text(response.blockedReason, 4000) }),
        ...(backupSource ? { backupSource } : {}),
        ...(response.backupRestoreName == null ? {} : { backupRestoreName: resourceName(response.backupRestoreName, file.source.kind) }),
        ...(['empty-slot', 'previous-rigstudio-upload', 'user-supplied-original', 'unavailable'].includes(String(response.backupKind))
          ? { backupProvenance: response.backupKind as ValetonBleResourcePreview['backupProvenance'] } : {}),
      };
      if (occupied && !backupAvailable) preview.blockedReason ??= 'Emplacement occupé sans copie récupérable : choisissez un emplacement libre.';
      for (const [key, approval] of this.approvals) if (Date.parse(approval.preview.expiresAt) <= this.now()) this.approvals.delete(key);
      this.approvals.set(id, { nativePreviewId: identifier(response.nativePreviewId), nativePlanSha256: hash(response.nativePlanSha256),
        address, file: { ...file, ...inspected }, backup, preview, libraryHash: library.hash });
      while (this.approvals.size > 32) this.approvals.delete(this.approvals.keys().next().value!);
      return structuredClone(preview);
    });
  }

  private association(approval: Approval, result: ValetonBleResourceUploadResult): ToneResource {
    const file = approval.file, identity = `gp150-local-upload:${file.retained.sha256}`;
    const id = `studio:valeton:${sha(identity).slice(0, 32)}`, previous = this.runtime.resources().find(resource => resource.id === id);
    const now = new Date(this.now()).toISOString();
    return { ...(previous ?? { id, url: '', name: file.retained.fileName, description: 'Fichier local envoyé au GP-150. Rôle sonore à qualifier.',
      kind: file.source.kind, role: 'unknown', aiEnabled: false, retrievedAt: now, revision: 0 }),
      metadata: { ...previous?.metadata, source: 'studio-valeton-inventory', identity,
        valetonUpload: { sourceSha256: file.retained.sha256, sourceFileName: file.retained.fileName, format: file.retained.format,
          byteLength: file.retained.byteLength, sourcePath: file.retained.path, preparedSha256: file.preparedSha256,
          uploadedAt: now, programName: approval.preview.name, slot: approval.preview.slot,
          verificationLevel: result.verificationLevel, contentVerified: result.verificationLevel === 'binary', reportPath: result.reportPath },
        valetonObservation: { source: 'gp150-bluetooth', observedAt: now, deviceId: approval.address, deviceName: approval.preview.device.name,
          kind: file.source.kind, slot: approval.preview.slot, rawSlot: file.source.kind === 'ir' ? approval.preview.slot - 1 : approval.preview.slot,
          reportedName: approval.preview.name, present: true, status: 'observed', contentIdentityVerified: result.verificationLevel === 'binary', matchMethod: 'local-file-upload' } },
      bindings: [...previous?.bindings.filter(binding => binding.target !== 'valeton') ?? [], { target: 'valeton', slot: approval.preview.slot, fileName: approval.preview.name, confirmed: true }],
    };
  }

  async apply(input: { previewId: unknown; confirmed: unknown; acknowledgementOccupied: unknown }): Promise<ValetonResourceUploadOutcome> {
    // Validation errors before dispatch remain known non-writes and can be retried after a new preview.
    let approval: Approval;
    try {
      if (input.confirmed !== true) throw new Error('Confirmez l’envoi du fichier vers le GP-150.');
      const found = this.approvals.get(identifier(input.previewId));
      if (!found || Date.parse(found.preview.expiresAt) <= this.now()) throw new Error('Aperçu d’import GP-150 invalide ou expiré.');
      if (!found.preview.allowed) throw new Error(found.preview.blockedReason ?? 'Cet emplacement GP-150 ne peut pas être remplacé.');
      if ((found.preview.occupied || found.preview.dependentPresets.length || found.preview.dependentLibraryRigs?.length) && input.acknowledgementOccupied !== true) throw new Error('Confirmez le remplacement et les rigs qui utilisent cet emplacement.');
      if (this.libraryState().hash !== found.libraryHash) throw new Error('La bibliothèque a changé depuis l’aperçu. Préparez à nouveau l’import.');
      await this.verifyFile(found.file); if (found.backup) await this.verifyFile(found.backup); approval = found;
    } catch (error) {
      return { result: { ok: false, uploaded: false, verified: false, verificationLevel: 'none', recoveryRequired: false, writeStarted: false,
        preflightFailed: true, message: error instanceof Error ? error.message : 'Préparation GP-150 invalide.' } };
    }
    return this.runtime.bluetooth.resourceOperation(true, async operation => {
      if (!this.approvals.delete(approval.preview.id)) throw new Error('Cet aperçu GP-150 a déjà été utilisé.');
      if (this.libraryState().hash !== approval.libraryHash) return { result: { ok: false, uploaded: false, verified: false,
        verificationLevel: 'none', recoveryRequired: false, writeStarted: false, preflightFailed: true,
        message: 'La bibliothèque a changé depuis l’aperçu. Préparez à nouveau l’import.' } };
      operation.beginWrite();
      const response = await operation.request('gp150.resource.apply', { nativePreviewId: approval.nativePreviewId, nativePlanSha256: approval.nativePlanSha256, address: approval.address,
        evidenceDir: operation.evidenceDirectory, confirmed: true, acknowledgementOccupied: input.acknowledgementOccupied === true });
      if (response.preflightFailed === true && response.writeStarted === false && response.uploaded !== true
          && response.verified !== true && response.ok !== true && response.contentVerified !== true && response.recoveryRequired !== true) {
        const message = text(response.message); operation.finishWrite(false);
        return { result: { ok: false, uploaded: false, verified: false, verificationLevel: 'none', recoveryRequired: false,
          writeStarted: false, preflightFailed: true, message, warnings: warnings(response.warnings) } };
      }
      const ok = boolean(response.ok), uploaded = boolean(response.uploaded), verified = boolean(response.verified);
      const level = verification(response.verificationLevel), recoveryRequired = boolean(response.recoveryRequired ?? false);
      const restored = response.restored === undefined ? undefined : boolean(response.restored);
      const contentVerified = boolean(response.contentVerified);
      if (deviceAddress(response.address).toLowerCase() !== approval.address.toLowerCase() || response.slot !== approval.preview.slot
          || response.kind !== approval.file.source.kind || response.name !== approval.preview.name
          || hash(response.sourceSha256) !== approval.file.retained.sha256
          || approval.file.preparedSha256 && hash(response.preparedSha256) !== approval.file.preparedSha256) {
        throw new Error('Le reçu GP-150 ne correspond pas au fichier et à la destination confirmés.');
      }
      if (ok !== (uploaded && verified && !recoveryRequired) || uploaded && (!verified || level === 'none' || restored === true)
          || contentVerified !== (verified && level === 'binary') || ok && typeof response.reportPath !== 'string') throw new Error('Résultat d’import GP-150 incohérent. Vérifiez l’appareil avant toute nouvelle tentative.');
      const result: ValetonBleResourceUploadResult = { ok, uploaded, verified, verificationLevel: level, recoveryRequired,
        message: text(response.message, 4000), warnings: warnings(response.warnings), contentVerified,
        sourcePath: approval.file.retained.path,
        ...(restored === undefined ? {} : { restored }),
        ...(response.writeStarted === undefined ? {} : { writeStarted: boolean(response.writeStarted) }),
        ...(response.backupPath === undefined ? {} : { backupPath: safeEvidence(response.backupPath, operation.evidenceDirectory) }),
        ...(response.reportPath === undefined ? {} : { reportPath: safeEvidence(response.reportPath, operation.evidenceDirectory) }),
        ...(response.pendingPath === undefined ? {} : { pendingPath: safeEvidence(response.pendingPath, operation.evidenceDirectory) }),
      };
      operation.finishWrite(recoveryRequired || (!uploaded && restored !== true));
      const outcome: ValetonResourceUploadOutcome = { result };
      if (uploaded && verified) try {
        outcome.association = { address: approval.address, slot: approval.preview.slot, kind: approval.file.source.kind, resource: this.association(approval, result) };
      } catch {
        result.warnings = [...result.warnings ?? [], 'Le fichier a été envoyé au GP-150, mais sa fiche locale doit être actualisée.'];
      }
      return outcome;
    });
  }

  /** Deleting audio content has a separate approval; upload approvals can never authorize it. */
  async deletePreview(input: { address: unknown; kind: unknown; slot: unknown; backupFileId?: unknown; backupOriginalConfirmed?: unknown }): Promise<ValetonBleResourceDeletePreview> {
    if (!['nam', 'ir', 'snaptone'].includes(String(input.kind))) throw new Error('Type de ressource GP-150 invalide.');
    const kind = input.kind as ValetonBleResourceSource['kind'], address = deviceAddress(input.address), slot = targetSlot(input.slot, kind);
    let backup: PickedFile | undefined;
    if (input.backupFileId !== undefined) {
      backup = this.files.get(identifier(input.backupFileId));
      if (!backup || input.backupOriginalConfirmed !== true) throw new Error('Choisissez et confirmez le fichier original actuellement installé dans cet emplacement.');
      if (backup.source.kind !== kind) throw new Error('Le fichier de sauvegarde doit être du même type que le nouveau fichier.');
    } else if (input.backupOriginalConfirmed === true) throw new Error('Choisissez le fichier original à sauvegarder.');
    return this.runtime.bluetooth.resourceOperation(false, async operation => {
      if (backup) await this.verifyFile(backup);
      const library = this.libraryState();
      const response = await operation.request('gp150.resource.delete.preview', { address, kind, slot, evidenceDir: operation.evidenceDirectory,
        ...(backup ? { backupSourcePath: backup.retained.path, backupSourceSha256: backup.retained.sha256,
          backupSourceFormat: backup.retained.format, backupSourceName: backup.retained.fileName, backupConfirmed: true } : {}) });
      if (this.libraryState().hash !== library.hash) throw new Error('La bibliothèque a changé pendant l’aperçu. Préparez à nouveau l’import.');
      const device = object(response.device), expiry = Date.parse(text(response.expiresAt, 80));
      if (deviceAddress(device.id).toLowerCase() !== address.toLowerCase() || response.kind !== kind || response.slot !== slot
          || response.presetsScanned !== 200 || !Number.isFinite(expiry) || expiry <= this.now()
          || response.verificationLevel !== 'empty-slot') throw new Error('Aperçu GP-150 incomplet ou différent de la destination demandée.');
      const nativeName = response.name;
      const displayName = observedName(nativeName);
      const occupied = boolean(response.occupied), backupAvailable = boolean(response.backupAvailable), allowed = boolean(response.allowed);
      const backupSource = backup && response.backupSource != null ? this.source(response.backupSource, backup.retained).source : undefined;
      if (backup && occupied && allowed && !backupSource) throw new Error('Preuve du fichier original absent de l’aperçu GP-150.');
      const backupSha256 = response.backupSha256 == null ? undefined : hash(response.backupSha256);
      if (allowed && (!occupied || !backupAvailable || !backupSha256)) throw new Error('Suppression GP-150 refusée sans ressource occupée et sauvegarde vérifiable.');
      if (!Array.isArray(response.dependentPresets) || response.dependentPresets.length > 201) throw new Error('Liste des presets dépendants GP-150 incomplète.');
      const dependentPresets = response.dependentPresets.map(value => {
        const row = object(value), index = row.slot ?? row.slot0;
        if (!Number.isInteger(index) || Number(index) < 0 || Number(index) > 199) throw new Error('Preset dépendant GP-150 invalide.');
        return { slot: Number(index), name: observedName(row.name), ...(typeof row.enabled === 'boolean' ? { enabled: row.enabled } : {}) };
      });
      const id = randomUUID(), preview: ValetonBleResourceDeletePreview = {
        id, expiresAt: new Date(Math.min(expiry, this.now() + TTL)).toISOString(),
        device: { id: address, name: text(device.name, 200), ...(device.firmware === undefined ? {} : { firmware: text(device.firmware, 80) }) },
        kind, slot, displaySlot: slot, name: displayName, occupied, backupAvailable, allowed: allowed && occupied && backupAvailable && !!backupSha256,
        dependentPresets, dependentLibraryRigs: this.localDependencies(kind, slot, library), presetsScanned: 200, verificationLevel: 'empty-slot', warnings: warnings(response.warnings),
        ...(backupSha256 ? { backupSha256 } : {}), ...(backupSource ? { backupSource } : {}),
        ...(response.backupRestoreName == null ? {} : { backupRestoreName: resourceName(response.backupRestoreName, kind) }),
        ...(response.blockedReason === undefined ? {} : { blockedReason: text(response.blockedReason, 4000) }),
        ...(response.backupPath === undefined ? {} : { backupPath: safeEvidence(response.backupPath, operation.evidenceDirectory) }),
        ...(response.reportPath === undefined ? {} : { reportPath: safeEvidence(response.reportPath, operation.evidenceDirectory) }),
        ...(['previous-rigstudio-upload', 'user-supplied-original', 'unavailable', 'empty-slot'].includes(String(response.backupKind))
          ? { backupProvenance: response.backupKind as ValetonBleResourceDeletePreview['backupProvenance'] } : {}),
      };
      for (const [key, approval] of this.deleteApprovals) if (Date.parse(approval.preview.expiresAt) <= this.now()) this.deleteApprovals.delete(key);
      this.deleteApprovals.set(id, { nativePreviewId: identifier(response.nativePreviewId), nativePlanSha256: hash(response.nativePlanSha256),
        address, nativeName: nativeName as string, backup, backupSha256, preview, libraryHash: library.hash });
      while (this.deleteApprovals.size > 32) this.deleteApprovals.delete(this.deleteApprovals.keys().next().value!);
      return structuredClone(preview);
    });
  }

  async deleteApply(input: { previewId: unknown; confirmed: unknown; acknowledgementUsed: unknown }): Promise<ValetonResourceDeleteOutcome> {
    const nonwrite = (message: string): ValetonResourceDeleteOutcome => ({ result: { ok: false, deleted: false, verified: false,
      verificationLevel: 'none', recoveryRequired: false, writeStarted: false, preflightFailed: true, message } });
    let approval: DeleteApproval;
    try {
      if (input.confirmed !== true) throw new Error('Confirmez la suppression du fichier sur le GP-150.');
      const found = this.deleteApprovals.get(identifier(input.previewId));
      if (!found || Date.parse(found.preview.expiresAt) <= this.now()) throw new Error('Aperçu d’import GP-150 invalide ou expiré.');
      if (!found.preview.allowed || !found.preview.occupied || !found.backupSha256) throw new Error(found.preview.blockedReason ?? 'Suppression GP-150 refusée sans ressource occupée et sauvegarde vérifiable.');
      if ((found.preview.dependentPresets.length || found.preview.dependentLibraryRigs?.length) && input.acknowledgementUsed !== true) throw new Error('Confirmez la suppression et les rigs qui utilisent cet emplacement.');
      if (this.libraryState().hash !== found.libraryHash) throw new Error('La bibliothèque a changé depuis l’aperçu. Préparez à nouveau l’import.');
      if (found.backup) await this.verifyFile(found.backup);
      approval = found;
    } catch (error) { return nonwrite(error instanceof Error ? error.message : 'Préparation GP-150 invalide.'); }
    return this.runtime.bluetooth.resourceOperation(true, async operation => {
      if (!this.deleteApprovals.delete(approval.preview.id)) return nonwrite('Cet aperçu GP-150 a déjà été utilisé.');
      if (this.libraryState().hash !== approval.libraryHash) return nonwrite('La bibliothèque a changé depuis l’aperçu. Préparez à nouveau l’import.');
      operation.beginWrite();
      const response = await operation.request('gp150.resource.delete.apply', { nativePreviewId: approval.nativePreviewId,
        nativePlanSha256: approval.nativePlanSha256, address: approval.address, evidenceDir: operation.evidenceDirectory,
        confirmed: true, acknowledgementUsed: input.acknowledgementUsed === true });
      if (response.preflightFailed === true && response.writeStarted === false && response.deleted !== true && response.verified !== true
          && response.ok !== true && response.recoveryRequired !== true) {
        const outcome = nonwrite(text(response.message, 4000)); outcome.result.warnings = warnings(response.warnings);
        operation.finishWrite(false); return outcome;
      }
      const ok = boolean(response.ok), deleted = boolean(response.deleted), verified = boolean(response.verified), restored = boolean(response.restored);
      const recoveryRequired = boolean(response.recoveryRequired), level = response.verificationLevel;
      if (response.mode !== 'delete' || deviceAddress(response.address).toLowerCase() !== approval.address.toLowerCase()
          || response.kind !== approval.preview.kind || response.slot !== approval.preview.slot || response.name !== approval.nativeName
          || hash(response.backupSha256) !== approval.backupSha256) throw new Error('Le reçu GP-150 ne correspond pas à la suppression confirmée.');
      if (!['empty-slot', 'none'].includes(String(level)) || ok !== (deleted && verified && !recoveryRequired)
          || deleted && (!verified || level !== 'empty-slot' || restored) || verified && !deleted
          || ok && typeof response.reportPath !== 'string') throw new Error('Résultat de suppression GP-150 incohérent. Vérifiez l’appareil avant toute nouvelle tentative.');
      const result: ValetonBleResourceDeleteResult = { ok, deleted, verified, restored, recoveryRequired, verificationLevel: level as 'empty-slot' | 'none',
        message: text(response.message, 4000), warnings: warnings(response.warnings),
        ...(approval.backup ? { sourcePath: approval.backup.retained.path } : {}),
        ...(response.writeStarted === undefined ? {} : { writeStarted: boolean(response.writeStarted) }),
        ...(response.backupPath === undefined ? {} : { backupPath: safeEvidence(response.backupPath, operation.evidenceDirectory) }),
        ...(response.reportPath === undefined ? {} : { reportPath: safeEvidence(response.reportPath, operation.evidenceDirectory) }),
        ...(response.pendingPath === undefined ? {} : { pendingPath: safeEvidence(response.pendingPath, operation.evidenceDirectory) }) };
      operation.finishWrite(recoveryRequired || (!deleted && !restored));
      return { result, ...(deleted && verified ? { deletedTarget: { address: approval.address, slot: approval.preview.slot, kind: approval.preview.kind } } : {}) };
    });
  }
}
