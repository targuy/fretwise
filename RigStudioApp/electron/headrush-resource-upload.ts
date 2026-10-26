/** Native Wi-Fi import of a verified TONE3000 NAM. Never writes or loads a rig. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import type { ResourceFileVault } from './resource-files.js';
import { canonicalToneUrl, downloadToneModel } from './tone3000.js';
import { validateHeadrushHost, type HeadrushConnection } from './headrush-connection.js';
import { assertTone3000NamA2 } from './nam-a2.js';

const ROOT = 'Neural Amp Modeler/Tone 3000';
const FIRMWARE = '5.2.0.2a405ee';
const TTL = 5 * 60_000;
const DOWNLOAD_META = { argumentsMeta: [{ type: 'integer' }, { type: 'string' }, { type: 'string' }], resultMeta: { type: 'string' } };
const LS_META = { argumentsMeta: [{ type: 'string' }, { type: 'integer' }], resultMeta: { items: { type: 'string' }, type: 'array' } };
const UNCERTAIN = 'Résultat d’envoi HeadRush non confirmé. Vérifiez l’import avant toute nouvelle tentative.';
const PENDING = 'Un import NAM HeadRush attend une vérification. Vérifiez son résultat avant un nouvel envoi.';
const hashes = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Réponse HeadRush invalide.');
  return value as Record<string, unknown>;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'undefined';
}
function publicNamUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === 'https:' && url.hostname === 'api.tone3000.com' && !url.port && !url.username && !url.password && !url.search && !url.hash &&
      /^\/storage\/v1\/object\/public\/models\/[a-zA-Z0-9_-]+\.nam$/.test(url.pathname) && url.href === input;
  } catch { return false; }
}
function modelName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Nom du fichier NAM HeadRush requis.');
  const name = value.trim().replace(/\.nam$/i, '');
  if (!name || name.length > 150 || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) || /[. ]$/.test(name) || name === '.' || name === '..') {
    throw new Error('Nom NAM HeadRush invalide : 1 à 150 caractères, sans séparateur de dossier.');
  }
  return name;
}
interface Snapshot {
  deviceName: string; firmware: string; product: string; rigHash: string; patchHash: string; files: string[];
}
export interface HeadRushResourceUploadPreview {
  previewId: string; expiresAt: string; resourceId: string; fileName: string; path: string;
  deviceName: string; firmware: string; byteLength: number; sha256: string;
}
export interface HeadRushResourceUploadResult {
  resource: ToneResource; path: string; verified: true; verificationLevel: 'name-index';
  contentVerified: false; audioQualified: false;
}
export interface HeadRushResourceUploadPending {
  resourceId: string; path: string; deviceName: string; firmware: string; host: string;
  sha256: string; startedAt: string; status: 'sent' | 'verified';
}
interface Journal extends HeadRushResourceUploadPending {
  schemaVersion: 1; connectionRevision: number; modelId: string;
}
interface Prepared {
  public: HeadRushResourceUploadPreview; epoch: number; connection: HeadrushConnection;
  resourceHash: string; sourceUrl: string; modelId: string; name: string; snapshot: Snapshot;
}
export interface HeadRushResourceUploadOptions {
  vault: Pick<ResourceFileVault, 'read'>;
  connection: () => HeadrushConnection;
  journalDirectory: string;
  accessToken?: () => Promise<string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
}

/** A one-use preview, durable pending import and explicit post-persistence completion. */
export class HeadRushResourceUploader {
  private readonly request: typeof fetch;
  private readonly now: () => number;
  private readonly previews = new Map<string, Prepared>();
  private readonly journalPath: string;
  private busy = false;
  private epoch = 0;

  constructor(private readonly options: HeadRushResourceUploadOptions) {
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.journalPath = join(options.journalDirectory, 'headrush-nam-pending.json');
  }
  isBusy(): boolean { return this.busy; }
  invalidate(): void { this.epoch++; this.previews.clear(); }
  private connection(): HeadrushConnection {
    const value = this.options.connection();
    if (value.allowWrite !== true || !Number.isSafeInteger(value.revision) || value.revision < 0) throw new Error('Écriture HeadRush désactivée dans la connexion.');
    return { ...value, host: validateHeadrushHost(value.host) };
  }
  private assertConnection(expected: HeadrushConnection, epoch?: number): void {
    if (canonical(this.connection()) !== canonical(expected) || epoch !== undefined && epoch !== this.epoch) {
      throw new Error('Connexion HeadRush modifiée. Refaire l’aperçu d’envoi.');
    }
  }
  private async run<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Un envoi NAM HeadRush est déjà en cours.');
    this.busy = true;
    try { return await action(); } finally { this.busy = false; }
  }
  private async json(host: string, endpoint: string, args?: (string | number)[], timeout = 8000): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.request(`http://${host}/api/v1/${endpoint}`, { redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.timeout(timeout), headers: { Accept: 'application/json', ...(args ? { 'Content-Type': 'application/json' } : {}) },
        ...(args ? { method: 'POST', body: JSON.stringify({ arguments: args }) } : {}) });
    } catch { throw new Error('Lecture HeadRush impossible ou délai dépassé.'); }
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`Lecture HeadRush refusée (HTTP ${response.status}).`); }
    const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
    try {
      if (Number(response.headers.get('content-length')) > 4 * 1024 * 1024) throw new Error('Réponse HeadRush trop volumineuse.');
      while (true) { const part = await reader.read(); if (part.done) break; length += part.value.length;
        if (length > 4 * 1024 * 1024) throw new Error('Réponse HeadRush trop volumineuse.'); chunks.push(part.value); }
      return record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
    } catch { throw new Error('Réponse HeadRush invalide ou trop volumineuse.'); }
    finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
  private async files(host: string): Promise<string[]> {
    const result = await this.json(host, 'object-method/Evil/API/FileAccess/ls', [ROOT, 9]);
    const values = result.methodReturnValue;
    if (!Array.isArray(values) || values.length > 4096 || !values.every(value => typeof value === 'string' && value.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(value)) || new Set(values).size !== values.length) {
      throw new Error('Liste NAM HeadRush invalide.');
    }
    return [...values].sort() as string[];
  }
  private async snapshot(host: string): Promise<Snapshot> {
    const [gui, rigs, patch, meta, fileMeta] = await Promise.all([
      this.json(host, 'object-properties/Evil/Gui'), this.json(host, 'object-properties/Evil/API/Rigs'),
      this.json(host, 'subtree/Evil/Engine/Patch'), this.json(host, 'object-meta/Evil/API/Tone3000'),
      this.json(host, 'object-meta/Evil/API/FileAccess'),
    ]);
    if (canonical(record(meta['x-methods']).downloadModelToDevice) !== canonical(DOWNLOAD_META) ||
      canonical(record(fileMeta['x-methods']).ls) !== canonical(LS_META)) throw new Error('Contrat d’import NAM HeadRush modifié.');
    if (gui.AppVersion !== FIRMWARE || typeof gui.DeviceName !== 'string' || !gui.DeviceName.startsWith('HeadRush Core_') || rigs.product !== 'HV01') {
      throw new Error('Import NAM Wi-Fi qualifié uniquement pour HeadRush Core 5.2.0.2a405ee.');
    }
    if (!Array.isArray(rigs.AllRigIds) || !Array.isArray(rigs.AllRigNames) || typeof rigs.loadedID !== 'string' || typeof rigs.dirty !== 'boolean') throw new Error('État des rigs HeadRush incomplet.');
    const stablePatch = Object.fromEntries(Object.entries(patch).map(([key, value]) => [key,
      Object.fromEntries(Object.entries(record(record(value).value)).filter(([name]) => !/cpu|meter|peak/i.test(name)))]));
    return { deviceName: gui.DeviceName, firmware: gui.AppVersion, product: rigs.product,
      rigHash: hashes(canonical({ ids: rigs.AllRigIds, names: rigs.AllRigNames, loadedID: rigs.loadedID, loadedName: rigs.loadedName, dirty: rigs.dirty })),
      patchHash: hashes(canonical(stablePatch)), files: await this.files(host) };
  }
  private resourceSource(resource: ToneResource): { toneUrl: string; modelId: string } {
    if (resource.kind !== 'nam' || resource.localFile?.format !== 'nam' || resource.id !== `local:${resource.localFile.sha256}`) {
      throw new Error('Choisir un NAM TONE3000 conservé dans la bibliothèque locale.');
    }
    const toneUrl = canonicalToneUrl(resource.metadata.sourceToneUrl).url;
    const modelId = String(resource.metadata.toneModelId ?? '');
    if (!/^[1-9][0-9]{0,15}$/.test(modelId) || !Number.isSafeInteger(Number(modelId))) throw new Error('Identité du modèle NAM TONE3000 absente.');
    return { toneUrl, modelId };
  }
  private async source(resource: ToneResource): Promise<{ sourceUrl: string; modelId: string }> {
    const { toneUrl, modelId } = this.resourceSource(resource);
    const local = await this.options.vault.read(resource.localFile!);
    let model: Record<string, unknown>;
    try { model = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(local).replace(/^\uFEFF/, ''))); }
    catch { throw new Error('NAM local invalide.'); }
    if (model.architecture !== 'SlimmableContainer') throw new Error('Cet envoi exige une capture NAM A2 SlimmableContainer.');
    assertTone3000NamA2(local);
    let sourceUrl: string | undefined;
    const request: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const response = await this.request(input, init);
      // Only the public, token-free file actually fetched by the strict downloader can be sent to the pedal.
      if (publicNamUrl(url) && response.ok) sourceUrl = url;
      return response;
    };
    const downloaded = await downloadToneModel(toneUrl, modelId, { fetch: request, accessToken: this.options.accessToken ?? (async () => undefined) });
    if (!sourceUrl || !publicNamUrl(sourceUrl) || hashes(downloaded.bytes) !== resource.localFile!.sha256 || hashes(local) !== resource.localFile!.sha256 || downloaded.bytes.length !== local.length) {
      throw new Error('Le fichier TONE3000 ne correspond plus à la copie locale. Réimportez le modèle.');
    }
    return { sourceUrl, modelId };
  }
  private async readJournal(): Promise<Journal | undefined> {
    let info;
    try { info = await lstat(this.journalPath); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024) throw new Error('Journal d’envoi HeadRush invalide.');
    const value = record(JSON.parse(await readFile(this.journalPath, 'utf8')));
    if (value.schemaVersion !== 1 || !['sent', 'verified'].includes(String(value.status)) || typeof value.path !== 'string' ||
      !value.path.startsWith(`${ROOT}/`) || value.path.slice(ROOT.length + 1).includes('/') || typeof value.resourceId !== 'string' ||
      typeof value.host !== 'string' || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      typeof value.deviceName !== 'string' || typeof value.firmware !== 'string' || typeof value.startedAt !== 'string' ||
      !Number.isSafeInteger(value.connectionRevision) || typeof value.modelId !== 'string') throw new Error('Journal d’envoi HeadRush invalide.');
    return value as unknown as Journal;
  }
  private async journal(value: Journal, create = false): Promise<void> {
    await mkdir(this.options.journalDirectory, { recursive: true });
    const path = create ? this.journalPath : `${this.journalPath}.${randomUUID()}.tmp`;
    const handle = await open(path, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
    if (!create) {
      try { await rename(path, this.journalPath); }
      finally { await unlink(path).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
    }
  }
  async pending(): Promise<HeadRushResourceUploadPending | undefined> {
    const value = await this.readJournal();
    if (!value) return;
    const { schemaVersion: _schema, connectionRevision: _revision, modelId: _model, ...safe } = value;
    return safe;
  }
  async preview(resource: ToneResource, requestedName?: string): Promise<HeadRushResourceUploadPreview> {
    return this.run(async () => {
      if (await this.readJournal()) throw new Error(PENDING);
      const connection = this.connection(), epoch = this.epoch;
      const name = modelName(requestedName ?? resource.localFile?.fileName ?? resource.name);
      const fileName = `${name}.nam`, path = `${ROOT}/${fileName}`;
      const source = await this.source(resource), snapshot = await this.snapshot(connection.host);
      if (snapshot.files.some(file => file.toLocaleLowerCase('en-US') === fileName.toLocaleLowerCase('en-US'))) throw new Error('Ce nom NAM existe déjà sur le HeadRush. Choisir un autre nom.');
      this.assertConnection(connection, epoch);
      const result: HeadRushResourceUploadPreview = { previewId: randomUUID(), expiresAt: new Date(this.now() + TTL).toISOString(),
        resourceId: resource.id, fileName, path, deviceName: snapshot.deviceName, firmware: snapshot.firmware,
        byteLength: resource.localFile!.byteLength, sha256: resource.localFile!.sha256 };
      this.previews.clear();
      this.previews.set(result.previewId, { public: result, connection, epoch, resourceHash: hashes(canonical(resource)), ...source, name, snapshot });
      return { ...result };
    });
  }
  private linked(resource: ToneResource, journal: Journal): HeadRushResourceUploadResult {
    const updated: ToneResource = { ...resource,
      bindings: [...resource.bindings.filter(binding => binding.target !== 'headrush'), { target: 'headrush', fileName: journal.path, confirmed: true,
        notes: 'Import Wi-Fi et présence dans l’index NAM vérifiés ; contenu stocké et audio non relus.' }],
      metadata: { ...resource.metadata, headrushWifiUpload: { path: journal.path, host: journal.host, deviceName: journal.deviceName,
        firmware: journal.firmware, sourceSha256: journal.sha256, modelId: journal.modelId, observedAt: new Date(this.now()).toISOString(),
        verificationLevel: 'name-index', contentVerified: false, audioQualified: false } },
    };
    return { resource: updated, path: journal.path, verified: true, verificationLevel: 'name-index', contentVerified: false, audioQualified: false };
  }
  async apply(resource: ToneResource, input: { previewId: string; confirm: boolean }): Promise<HeadRushResourceUploadResult> {
    return this.run(async () => {
      if (input.confirm !== true) throw new Error('Confirmation requise pour envoyer le NAM au HeadRush.');
      const prepared = this.previews.get(input.previewId);
      this.previews.delete(input.previewId);
      if (!prepared || Date.parse(prepared.public.expiresAt) <= this.now()) throw new Error('Aperçu d’envoi NAM absent ou expiré.');
      if (await this.readJournal()) throw new Error(PENDING);
      if (prepared.resourceHash !== hashes(canonical(resource))) throw new Error('Ressource modifiée. Refaire l’aperçu d’envoi.');
      this.assertConnection(prepared.connection, prepared.epoch);
      await this.options.vault.read(resource.localFile!);
      const before = await this.snapshot(prepared.connection.host);
      if (canonical(before) !== canonical(prepared.snapshot)) throw new Error('État HeadRush modifié. Refaire l’aperçu d’envoi.');
      this.assertConnection(prepared.connection, prepared.epoch);
      const journal: Journal = { schemaVersion: 1, status: 'sent', resourceId: resource.id, path: prepared.public.path,
        host: prepared.connection.host, deviceName: before.deviceName, firmware: before.firmware,
        connectionRevision: prepared.connection.revision, sha256: prepared.public.sha256,
        startedAt: new Date(this.now()).toISOString(), modelId: prepared.modelId };
      await this.journal(journal, true);
      try {
        const native = await this.json(journal.host, 'object-method/Evil/API/Tone3000/downloadModelToDevice',
          [Number(prepared.modelId), prepared.sourceUrl, prepared.name], 45000);
        const result = record(JSON.parse(String(native.methodReturnValue)));
        if (result.success !== true) throw new Error(UNCERTAIN);
        const after = await this.snapshot(journal.host);
        if (after.deviceName !== before.deviceName || after.firmware !== before.firmware || after.rigHash !== before.rigHash || after.patchHash !== before.patchHash ||
          !after.files.includes(prepared.public.fileName) || before.files.some(file => !after.files.includes(file)) ||
          after.files.filter(file => !before.files.includes(file)).some(file => file !== prepared.public.fileName)) throw new Error(UNCERTAIN);
        this.assertConnection(prepared.connection, prepared.epoch);
        journal.status = 'verified'; await this.journal(journal);
        return this.linked(resource, journal);
      } catch { throw new Error(UNCERTAIN); }
    });
  }
  /** Retry only inventory verification and library persistence; never resend the download. */
  async recover(resource: ToneResource): Promise<HeadRushResourceUploadResult> {
    return this.run(async () => {
      const journal = await this.readJournal();
      if (!journal || journal.resourceId !== resource.id || resource.localFile?.sha256 !== journal.sha256) throw new Error('Aucun envoi NAM à vérifier pour cette ressource.');
      const connection = this.connection();
      if (connection.host !== journal.host) throw new Error('Reconnecter le HeadRush utilisé pour cet envoi NAM.');
      await this.options.vault.read(resource.localFile);
      const observed = await this.snapshot(journal.host);
      if (observed.deviceName !== journal.deviceName || observed.firmware !== journal.firmware || !observed.files.includes(journal.path.slice(ROOT.length + 1))) {
        throw new Error('Import NAM toujours non confirmé sur le HeadRush. Aucun fichier renvoyé.');
      }
      this.assertConnection(connection);
      journal.status = 'verified'; await this.journal(journal);
      return this.linked(resource, journal);
    });
  }
  /** Call only after the updated resource has been saved by the application's catalogue store. */
  async complete(persisted: ToneResource): Promise<void> {
    const journal = await this.readJournal();
    if (!journal || journal.status !== 'verified' || journal.resourceId !== persisted.id || persisted.localFile?.sha256 !== journal.sha256 ||
      !persisted.bindings.some(binding => binding.target === 'headrush' && binding.confirmed && binding.fileName === journal.path)) {
      throw new Error('Liaison NAM HeadRush non enregistrée. Vérifier l’envoi avant de continuer.');
    }
    await unlink(this.journalPath);
  }
}
