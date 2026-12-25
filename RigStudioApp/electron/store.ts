/** Validated local library. SQLite snapshots are atomically published before memory changes. */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type { AdaptationVariant, Block, Equipment, Rig, ToneResource, ValetonBleInventory, ValetonInventorySyncSummary } from '../src/domain.js';
import { TONE_PRESET_MAX_BYTES } from '../src/domain.js';
import { equipmentResourceKind } from '../src/resource-policy.js';
import { isGenericArtKey } from '../src/generic-art.js';
import { headRushNativeCalibrationFingerprint, isHeadRushNamCalibrationPath } from '../src/nam-rig-calibration.js';
import { planValetonInventorySync, validateValetonInventory } from './valeton-inventory.js';

const MAX_DOCUMENT = 512 * 1024;
const MAX_DATABASE = 64 * 1024 * 1024;
export type VersionedResource = ToneResource & { revision?: number };

export interface RigSettingIssue {
  equipmentId: string; model: string; key: string; label: string;
  problem: 'unknown-key' | 'type' | 'range' | 'choice';
  expectedType?: 'number' | 'string' | 'boolean';
  got?: string; min?: number; max?: number; unit?: string;
  allowedValues?: string[]; allowedKeys?: string[];
  /** The same keys as read by a person or a model: a numeric device key says nothing alone. */
  allowedNames?: string[];
}

function describeSettingIssue(issue: RigSettingIssue): string {
  if (issue.problem === 'unknown-key') {
    return `Paramètre inconnu : ${issue.key} pour ${issue.model}. Réglages autorisés : ${(issue.allowedNames ?? issue.allowedKeys ?? []).join(', ')}.`;
  }
  const where = `${issue.model} (${issue.equipmentId}), réglage ${issue.key}`;
  const bounds = issue.min !== undefined && issue.max !== undefined
    ? ` entre ${issue.min} et ${issue.max}${issue.unit ? ' ' + issue.unit : ''}` : '';
  const choices = (issue.allowedValues ?? []).join(' / ');
  if (issue.problem === 'range') return `Réglage hors limites : ${issue.label}. ${where} attend un nombre${bounds}, reçu ${issue.got}.`;
  if (issue.problem === 'choice') return `Choix invalide : ${issue.label}. ${where} attend une de ces valeurs : ${choices}, reçu ${issue.got}.`;
  const expected = issue.expectedType === 'number' ? `un nombre${bounds}`
    : issue.expectedType === 'boolean' ? 'true ou false' : `une de ces valeurs : ${choices}`;
  return `Type invalide : ${issue.label}. ${where} attend ${expected}, reçu ${issue.got}.`;
}

/**
 * Every rejected setting of a document, with what the catalogue expects for it.
 * A generator that misreads one control — a named position written into a knob
 * exposed as a number — is told which control and what it takes, so a single
 * bounded correction can replace the value. Nothing is coerced here: an
 * out-of-range or mistyped value never becomes a different sound silently.
 */
export class RigSettingError extends Error {
  constructor(readonly issues: RigSettingIssue[]) {
    super(issues.map(describeSettingIssue).join('\n'));
    this.name = 'RigSettingError';
  }
}

export function object(value: unknown, label = 'Objet'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} invalide.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max = 500, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new Error(`${label} invalide.`);
  }
  return value;
}

function identity(value: unknown, label: string): string {
  const result = text(value, label, 128);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(result)) throw new Error(`${label} invalide.`);
  return result;
}

function array(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${label} invalide.`);
  return value;
}

function bounded(value: unknown): void {
  let raw: string;
  try { raw = JSON.stringify(value); } catch { throw new Error('Document non sérialisable.'); }
  if (!raw || Buffer.byteLength(raw) > MAX_DOCUMENT) throw new Error('Document trop volumineux.');
}

function timestamp(value: unknown): string {
  const result = text(value, 'Date', 40);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(result) || !Number.isFinite(Date.parse(result))) throw new Error('Date invalide.');
  return result;
}

function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error('Révision invalide.');
  return Number(value);
}

function adaptationVariant(value:unknown):AdaptationVariant {
  if(value!=='internal'&&value!=='nam'&&value!=='source')throw new Error('Variante d’adaptation invalide.');
  return value;
}

/** Calibration records preserve the exact edited controls, including later manual overrides. */
function namCalibrationApplication(value: unknown, model: Equipment): NonNullable<Block['namCalibration']> {
  const row = object(value, 'Trace de calibration NAM');
  if (equipmentResourceKind(model) !== 'nam' || row.schema !== 1 || Object.keys(row).some(key => !['schema', 'fingerprint', 'resourceId', 'sha256', 'sourcePath', 'settingsBefore', 'applied'].includes(key))) throw new Error('Trace de calibration NAM invalide.');
  const resourceId = identity(row.resourceId, 'Ressource de calibration NAM');
  const fingerprint = text(row.fingerprint, 'Empreinte de calibration NAM', 768);
  const sha256 = row.sha256 === undefined ? undefined : text(row.sha256, 'Empreinte du fichier NAM', 64);
  const sourcePath = row.sourcePath === undefined ? undefined : text(row.sourcePath, 'Chemin NAM HeadRush', 500);
  if (/^[a-f0-9]{64}$/.test(fingerprint)) {
    if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || sourcePath !== undefined) throw new Error('Trace de calibration NAM invalide.');
  } else if (sha256 !== undefined || !isHeadRushNamCalibrationPath(sourcePath) || fingerprint !== headRushNativeCalibrationFingerprint(resourceId, sourcePath)) throw new Error('Trace de calibration NAM invalide.');
  const before = object(row.settingsBefore, 'Réglages avant calibration NAM'), applied = object(row.applied, 'Réglages de calibration NAM');
  const keys = Object.keys(applied);
  if (keys.length < 1 || keys.length > 3 || Object.keys(before).length !== keys.length || keys.some(key => !Object.hasOwn(before, key) || !['CalibrateInput', 'Input', 'Output', 'inputGain', 'outputGain'].includes(key))) throw new Error('Trace de calibration NAM invalide.');
  if (sourcePath !== undefined && (model.id !== 'headrush:Neural Amp Modeler' || keys.length !== 1 || keys[0] !== 'CalibrateInput')) throw new Error('Trace de calibration NAM invalide.');
  const settingsBefore: Block['settings'] = {}, settingsApplied: Block['settings'] = {};
  for (const key of keys) {
    const control = model.parameters.find(parameter => parameter.key === key);
    if (!control || before[key] === applied[key]) throw new Error('Trace de calibration NAM invalide.');
    for (const entry of [before[key], applied[key]]) {
      if (typeof entry !== typeof control.default || typeof entry === 'number' && (!Number.isFinite(entry) || control.min !== undefined && entry < control.min || control.max !== undefined && entry > control.max)) throw new Error('Trace de calibration NAM invalide.');
    }
    if (key === 'CalibrateInput' ? before[key] !== false || applied[key] !== true : before[key] !== 0 || typeof applied[key] !== 'number') throw new Error('Trace de calibration NAM invalide.');
    settingsBefore[key] = before[key] as number | boolean; settingsApplied[key] = applied[key] as number | boolean;
  }
  return { schema: 1, resourceId, fingerprint, ...(sha256 ? { sha256 } : {}), ...(sourcePath ? { sourcePath } : {}), settingsBefore, applied: settingsApplied };
}

/** Validate both document shape and references to the active equipment/resource catalogues. */
export function validateRig(value: unknown, equipment: Equipment[], resources: ToneResource[]): Rig {
  bounded(value);
  const row = object(value, 'Rig');
  if (!['sound', 'genre', 'song'].includes(String(row.kind))) throw new Error('Type de rig invalide.');
  const ids = new Set<string>();
  const settingIssues: RigSettingIssue[] = [];
  const blocks = array(row.blocks, 'Chaîne', 40).map((item): Block => {
    const block = object(item, 'Bloc');
    const id = identity(block.id, 'Identifiant de bloc');
    if (ids.has(id)) throw new Error('Identifiants de blocs dupliqués.');
    ids.add(id);
    const equipmentId = text(block.equipmentId, 'Référence équipement', 300);
    const model = equipment.find(candidate => candidate.id === equipmentId);
    if (!model) throw new Error('Équipement absent du catalogue.');
    if (typeof block.enabled !== 'boolean') throw new Error('Activation de bloc invalide.');
    const source = object(block.settings, 'Réglages');
    const settings: Block['settings'] = {};
    // Report every rejected setting of the document rather than the first one:
    // a generator correcting its proposal needs the whole list, and a musician
    // reading the message needs the control named, not just its label.
    const describe = (value: unknown): string => {
      const shown = typeof value === 'string' ? JSON.stringify(value) : String(value);
      return shown.length > 80 ? shown.slice(0, 77) + '…' : shown;
    };
    const site = (parameter: { key: string; label: string; min?: number; max?: number; unit?: string; options?: string[] }) =>
      ({ equipmentId, model: model.name, key: parameter.key, label: parameter.label,
         min: parameter.min, max: parameter.max, unit: parameter.unit, allowedValues: parameter.options });
    for (const key of Object.keys(source)) {
      if (!model.parameters.some(parameter => parameter.key === key)) {
        settingIssues.push({ equipmentId, model: model.name, key: key.slice(0, 80), label: key.slice(0, 80),
          problem: 'unknown-key', allowedKeys: model.parameters.map(parameter => parameter.key),
          ...(model.parameters.some(parameter => /^\d+$/.test(parameter.key))
            ? { allowedNames: model.parameters.map(parameter => `clé ${parameter.key} « ${parameter.label} »`) } : {}) });
      }
    }
    for (const parameter of model.parameters) {
      // Native omissions represent opaque/synchronized values kept in the source file.
      // Injecting a catalogue default here would change sound during a save/reopen/export.
      if (/^(?:valeton|headrush|tone3000):/.test(equipmentId) && !Object.hasOwn(source, parameter.key)) continue;
      const current = Object.hasOwn(source, parameter.key) ? source[parameter.key] : parameter.default;
      if (typeof current !== typeof parameter.default) {
        settingIssues.push({ ...site(parameter), problem: 'type',
          expectedType: typeof parameter.default as 'number' | 'string' | 'boolean', got: describe(current) });
      } else if (typeof current === 'number' && (!Number.isFinite(current) || (parameter.min !== undefined && current < parameter.min) || (parameter.max !== undefined && current > parameter.max))) {
        settingIssues.push({ ...site(parameter), problem: 'range', expectedType: 'number', got: describe(current) });
      } else if (typeof current === 'string' && (current.length > 300 || (parameter.options && !parameter.options.includes(current)))) {
        settingIssues.push({ ...site(parameter), problem: 'choice', expectedType: 'string', got: describe(current) });
      } else {
        settings[parameter.key] = current as number | string | boolean;
        continue;
      }
      // The document is rejected below; keep the catalogue value so the rest of
      // the block still validates and reports its own faults in the same pass.
      settings[parameter.key] = parameter.default;
    }
    const result: Block = { id, equipmentId, name: text(block.name, 'Nom du bloc', 160), enabled: block.enabled, settings };
    if (block.toneOrderGroup !== undefined && equipmentId.startsWith('tone3000:')) {
      const group = text(block.toneOrderGroup, 'Segment TONE3000', 80);
      if (!/^(Gauche|Droite):\d+$/.test(group)) throw new Error('Segment TONE3000 invalide.');
      result.toneOrderGroup = group;
    }
    if (block.genericArtKey !== undefined && model.targets.length === 0 && !model.id.replace(/^reference:/, '').includes(':')) {
      if (!isGenericArtKey(block.genericArtKey)) throw new Error('Illustration invalide.');
      result.genericArtKey = block.genericArtKey;
    }
    if (block.resourceId !== undefined && block.resourceId !== '') {
      const resourceId = identity(block.resourceId, 'Ressource');
      const resource = resources.find(candidate => candidate.id === resourceId);
      if (!resource) throw new Error('Référence NAM/IR absente de la bibliothèque.');
      const category = model.category.toLowerCase();
      const nativeKind = equipmentResourceKind(model);
      const isIR = nativeKind==='ir' || category.includes('cab') || category.includes('baffle') || category === 'ir' || equipmentId === 'headrush:Impulse Response';
      const isNAM = nativeKind==='nam' || category.includes('amp') || category.includes('nam');
      if ((!isIR && !isNAM) || !['nam', 'ir'].includes(resource.kind) || (resource.kind === 'ir' && !isIR) || (resource.kind === 'nam' && !isNAM)) throw new Error('Ressource NAM/IR incompatible avec cet équipement.');
      result.resourceId = resourceId;
    }
    if (block.namCalibration !== undefined) result.namCalibration = namCalibrationApplication(block.namCalibration, model);
    return result;
  });
  if (settingIssues.length) throw new RigSettingError(settingIssues);
  const result: Rig = {
    id: identity(row.id, 'Identifiant de rig'), name: text(row.name, 'Nom', 160),
    description: text(row.description, 'Description', 20000, true), kind: row.kind as Rig['kind'],
    tags: array(row.tags, 'Tags', 40).map(tag => text(tag, 'Tag', 80)),
    notes: text(row.notes, 'Notes', 40000, true), blocks,
    createdAt: timestamp(row.createdAt), updatedAt: timestamp(row.updatedAt), revision: revision(row.revision),
  };
  if (row.generationTrace !== undefined) {
    const trace = object(row.generationTrace, 'Trace de conception');
    const keys = ['id','createdAt','provider','model','catalogueSha256','resourcesSha256','rigSha256','variant'];
    if (Object.keys(trace).some(key => !keys.includes(key)) ||
        !/^[a-f0-9-]{36}$/.test(String(trace.id)) ||
        !['catalogueSha256','resourcesSha256','rigSha256'].every(key => /^[a-f0-9]{64}$/.test(String(trace[key])))) {
      throw new Error('Trace de conception invalide.');
    }
    result.generationTrace = {
      id: String(trace.id), createdAt: timestamp(trace.createdAt),
      provider: text(trace.provider, 'Fournisseur IA', 80), model: text(trace.model, 'Modèle IA', 128),
      catalogueSha256: String(trace.catalogueSha256), resourcesSha256: String(trace.resourcesSha256),
      rigSha256: String(trace.rigSha256),
      ...(trace.variant !== undefined ? {variant: adaptationVariant(trace.variant)} : {}),
    };
  }
  if (row.adaptation !== undefined) {
    const source = object(row.adaptation, 'Origine de l’adaptation');
    if (Object.keys(source).some(key => !['sourceRigId','sourceName','sourceRevision','target','adaptedAt','variant','preferred'].includes(key)) || !['headrush','valeton','tone3000'].includes(String(source.target))) throw new Error('Origine de l’adaptation invalide.');
    if(source.preferred!==undefined&&typeof source.preferred!=='boolean')throw new Error('Préférence d’adaptation invalide.');
    if(source.variant!==undefined&&((source.target==='tone3000')!==(adaptationVariant(source.variant)==='source')))throw new Error('Variante incompatible avec cet appareil.');
    result.adaptation = {
      sourceRigId: identity(source.sourceRigId, 'Rig d’origine'),
      sourceName: text(source.sourceName, 'Nom d’origine', 160),
      sourceRevision: revision(source.sourceRevision),
      target: source.target as NonNullable<Rig['adaptation']>['target'],
      adaptedAt: timestamp(source.adaptedAt),
      ...(source.variant!==undefined?{variant:adaptationVariant(source.variant)}:{}),
      ...(source.preferred!==undefined?{preferred:source.preferred as boolean}:{}),
    };
  }
  if (row.native !== undefined) {
    const native = object(row.native, 'Source PRST');
    const dataBase64 = text(native.dataBase64, 'Source PRST', 1600);
    const data = Buffer.from(dataBase64, 'base64');
    if (native.target !== 'valeton' || native.profile !== 'gp150_native_1128_capture_01' || data.length !== 1128 || data.toString('base64') !== dataBase64 || native.sha256 !== createHash('sha256').update(data).digest('hex') || !Number.isInteger(native.slot) || Number(native.slot) < 0 || Number(native.slot) > 199) throw new Error('Source PRST invalide.');
    result.native = { target: 'valeton', profile: 'gp150_native_1128_capture_01', dataBase64, sha256: String(native.sha256), slot: Number(native.slot) };
  }
  if (row.toneNative !== undefined) {
    const native = object(row.toneNative, 'Source TONE3000');
    const fileName = text(native.fileName, 'Nom du fichier source TONE3000', 255);
    if (Object.keys(native).some(key => !['profile','sha256','byteLength','fileName'].includes(key)) || native.profile !== 'tone3000-preset-v1' || typeof native.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(native.sha256) || !Number.isSafeInteger(native.byteLength) || Number(native.byteLength) < 1 || Number(native.byteLength) > TONE_PRESET_MAX_BYTES || /[\\/]/.test(fileName) || !/\.t3kpreset$/i.test(fileName)) throw new Error('Référence de source TONE3000 invalide. Le binaire reste dans la bibliothèque locale.');
    result.toneNative = { profile: 'tone3000-preset-v1', sha256: native.sha256, byteLength: Number(native.byteLength), fileName };
  }
  return result;
}

/** Validate a user-owned Tone bookmark and device-specific declarations, never device writes. */
export function validateResource(value: unknown): VersionedResource {
  bounded(value);
  const row = object(value, 'Ressource');
  const url = text(row.url, 'URL', 2048, true);
  const local = typeof row.id === 'string' ? /^studio:(valeton|headrush):([a-f0-9]{32})$/.exec(row.id) : null;
  const fileIdentity = typeof row.id === 'string' ? /^local:([a-f0-9]{64})$/.exec(row.id) : null;
  let localFile: ToneResource['localFile'];
  if (row.localFile !== undefined) {
    const file=object(row.localFile,'Fichier local');
    const fileName=text(file.fileName,'Nom du fichier local',255);
    if(Object.keys(file).some(key=>!['sha256','byteLength','fileName','format'].includes(key)) || typeof file.sha256!=='string' || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.byteLength) || Number(file.byteLength)<1 || Number(file.byteLength)>64*1024*1024 || typeof file.format!=='string' || !['nam','wav'].includes(file.format) || /[\\/:]/.test(fileName) || !fileName.toLowerCase().endsWith('.'+String(file.format))) throw new Error('Référence de fichier local invalide.');
    localFile={sha256:file.sha256,byteLength:Number(file.byteLength),fileName,format:file.format as 'nam'|'wav'};
    if(row.kind!==(localFile.format==='nam'?'nam':'ir'))throw new Error('Type de ressource incompatible avec le fichier local.');
  }
  if (fileIdentity) {
    if(url!=='' || !localFile || localFile.sha256!==fileIdentity[1] || row.kind!==(localFile.format==='nam'?'nam':'ir')) throw new Error('Identité de fichier local incohérente.');
  } else if (local) {
    const metadata = object(row.metadata, 'Métadonnées');
    if (url !== '' || metadata.source !== `studio-${local[1]}-inventory` || typeof metadata.identity !== 'string' || createHash('sha256').update(metadata.identity).digest('hex').slice(0, 32) !== local[2]) throw new Error('Identité de ressource locale incohérente.');
  } else {
    if (!/^https:\/\/www\.tone3000\.com\/tones\/(?:[a-z0-9]+(?:-[a-z0-9]+)*-)?[1-9][0-9]{0,11}$/.test(url)) throw new Error('URL TONE3000 canonique attendue.');
    const toneId = url.match(/([0-9]+)$/)![1];
    if (row.id !== `tone3000:${toneId}`) throw new Error('Identité TONE3000 incohérente.');
  }
  if (!['nam', 'ir', 'snaptone', 'unknown'].includes(String(row.kind))) throw new Error('Type de ressource invalide.');
  const targets = new Set<string>();
  const bindings = array(row.bindings, 'Affectations', 3).map(item => {
    const binding = object(item, 'Affectation');
    const target = String(binding.target);
    if (!['headrush', 'valeton', 'tone3000'].includes(target) || targets.has(target)) throw new Error('Cible invalide ou dupliquée.');
    targets.add(target);
    if (typeof binding.confirmed !== 'boolean') throw new Error('Confirmation invalide.');
    const result: ToneResource['bindings'][number] = { target: target as ToneResource['bindings'][number]['target'], confirmed: binding.confirmed };
    if (binding.slot !== undefined) {
      if (target !== 'valeton' || !Number.isInteger(binding.slot) || Number(binding.slot) < 1 || Number(binding.slot) > (row.kind === 'snaptone' ? 100 : 20)) throw new Error(row.kind === 'snaptone' ? 'Slot SnapTone GP-150 attendu entre 1 et 100.' : 'Slot NAM/IR GP-150 attendu entre 1 et 20 (distinct du slot de preset 0–199).');
      result.slot = Number(binding.slot);
    }
    if (binding.fileName !== undefined && binding.fileName !== '') {
      result.fileName = text(binding.fileName, 'Nom de fichier', 512);
      if (target === 'headrush') {
        if (/[\\:\u0000]/.test(result.fileName) || result.fileName.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Chemin HeadRush relatif canonique attendu, sans .. ni antislash.');
      } else if (/[\\/\u0000]/.test(result.fileName) || result.fileName === '.' || result.fileName === '..') throw new Error('Indiquer un nom de fichier seul.');
    }
    if (binding.notes !== undefined) result.notes = text(binding.notes, 'Notes de destination', 4000, true);
    if (result.confirmed && (target === 'valeton' ? result.slot === undefined : !result.fileName)) throw new Error('Renseigner le slot ou fichier avant de confirmer son installation.');
    return result;
  });
  const result: VersionedResource = {
    id: String(row.id), url, name: text(row.name, 'Nom', 300), description: text(row.description, 'Description', 20000, true),
    kind: row.kind as ToneResource['kind'], metadata: object(row.metadata, 'Métadonnées'), retrievedAt: timestamp(row.retrievedAt), bindings,
    revision: revision(row.revision ?? 0),
  };
  const role=row.role===undefined?result.metadata.gearType:row.role;
  if(row.role!==undefined&&(typeof row.role!=='string'||!['amp','cab','amp_cab','unknown'].includes(row.role))) throw new Error('Rôle de ressource invalide.');
  if(row.aiEnabled!==undefined&&typeof row.aiEnabled!=='boolean') throw new Error('Activation IA invalide.');
  result.role=typeof role==='string'&&['amp','cab','amp_cab'].includes(role)?role as ToneResource['role']:'unknown';
  result.aiEnabled=row.aiEnabled===undefined?true:row.aiEnabled as boolean;
  if(localFile)result.localFile=localFile;
  for (const key of ['creator', 'license'] as const) if (row[key] !== undefined) result[key] = text(row[key], key, 1000, true);
  if (row.image !== undefined && row.image !== '') {
    const image = text(row.image, 'Image', 2048);
    const parsed = new URL(image);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !['www.tone3000.com', 'api.tone3000.com', 'tone3000.com'].includes(parsed.hostname)) throw new Error('Image TONE3000 non autorisée.');
    result.image = image;
  }
  return structuredClone(result);
}

export class Store {
  private sql?: SqlJsStatic;
  private database?: Database;
  private diskSha256?: string;
  private snapshotPinned = false;
  constructor(private readonly path: string, private readonly equipment: Equipment[] = []) {}

  async initialize(): Promise<void> {
    const require = createRequire(import.meta.url);
    this.sql = await initSqlJs({ locateFile: file => require.resolve(`sql.js/dist/${file}`) });
    const bytes = existsSync(this.path) ? this.readSnapshot() : undefined;
    this.database = this.openSnapshot(bytes);
    this.diskSha256 = bytes ? this.digest(bytes) : undefined;
    if (!bytes) this.publish(this.database);
  }

  private digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }

  private readSnapshot(): Buffer {
    if (statSync(this.path).size > MAX_DATABASE) throw new Error('Bibliothèque trop volumineuse.');
    const bytes = readFileSync(this.path);
    if (bytes.byteLength > MAX_DATABASE) throw new Error('Bibliothèque trop volumineuse.');
    return bytes;
  }

  private openSnapshot(bytes?: Uint8Array): Database {
    const database = new this.sql!.Database(bytes);
    try {
      const check = database.exec('PRAGMA integrity_check');
      if (check[0]?.values[0]?.[0] !== 'ok') throw new Error('Base SQLite endommagée : conserver le fichier pour récupération.');
      const schemaVersion = Number(database.exec('PRAGMA user_version')[0]?.values[0]?.[0] ?? 0);
      if (schemaVersion > 1) throw new Error('Cette bibliothèque exige une version plus récente de RigStudio.');
      database.run('CREATE TABLE IF NOT EXISTS rigs (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL); CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL); PRAGMA user_version = 1;');
      database.run('CREATE TABLE IF NOT EXISTS deleted_resources (id TEXT PRIMARY KEY);');
      database.run('CREATE TABLE IF NOT EXISTS device_inventory (target TEXT PRIMARY KEY, document TEXT NOT NULL);');
      return database;
    } catch (error) { database.close(); throw error; }
  }

  private ready(): Database {
    if (!this.database || !this.sql) throw new Error('Bibliothèque non initialisée.');
    if (this.snapshotPinned) return this.database;
    // sql.js keeps an in-memory snapshot. Inventory imports and restores can publish
    // a newer library while this process is running; never design from stale NAM/IR.
    // Renderer drafts stay independent and their revisions are checked when saved.
    const bytes = this.readSnapshot(), digest = this.digest(bytes);
    if (digest !== this.diskSha256) {
      const next = this.openSnapshot(bytes), previous = this.database;
      this.database = next;
      this.diskSha256 = digest;
      previous.close();
    }
    return this.database;
  }

  /** Validate a whole mutation against one refreshed snapshot, then compare on publish. */
  private withCurrentSnapshot<T>(action: () => T): T {
    this.ready();
    this.snapshotPinned = true;
    try { return action(); } finally { this.snapshotPinned = false; }
  }

  private publish(database: Database): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      const bytes = database.export();
      if (bytes.byteLength > MAX_DATABASE) throw new Error('Bibliothèque trop volumineuse.');
      descriptor = openSync(temp, 'wx', 0o600);
      writeFileSync(descriptor, bytes);
      fsyncSync(descriptor);
      closeSync(descriptor); descriptor = undefined;
      // Reject foreign updates observed immediately before publication, including
      // those published after validation started. This is not a cross-process lock.
      const current = existsSync(this.path) ? this.digest(this.readSnapshot()) : undefined;
      if (current !== this.diskSha256) throw new Error('Bibliothèque modifiée sur disque : rechargez avant de sauvegarder.');
      renameSync(temp, this.path);
      this.diskSha256 = this.digest(bytes);
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      if (existsSync(temp)) unlinkSync(temp);
    }
  }

  private mutate(action: (database: Database) => void): void {
    // Callers have already read/validated their current records. Refreshing here
    // could discard those preconditions; publish performs the final disk check.
    const previous = this.database;
    if (!previous || !this.sql) throw new Error('Bibliothèque non initialisée.');
    const next = new this.sql!.Database(previous.export());
    try {
      action(next);
      this.publish(next);
      this.database = next;
      previous.close();
    } catch (error) { next.close(); throw error; }
  }

  listRigs(): Rig[] { return this.documents<Rig>('rigs'); }
  listResources(): VersionedResource[] { return this.documents<VersionedResource>('resources').map(validateResource); }

  /** Last complete observation, available offline without claiming a fresh connection. */
  lastValetonInventory(): ValetonBleInventory | undefined {
    const row = this.ready().exec("SELECT document FROM device_inventory WHERE target='valeton'")[0]?.values[0]?.[0];
    return typeof row === 'string' ? validateValetonInventory(JSON.parse(row)) : undefined;
  }

  /** Publish observation and installation bindings together after a fresh snapshot read. */
  syncValetonInventory(value: unknown): { resources: VersionedResource[]; summary: ValetonInventorySyncSummary; inventory: ValetonBleInventory } {
    return this.withCurrentSnapshot(() => {
      const plan = planValetonInventorySync(this.listResources(), value), previous = this.lastValetonInventory();
      if (previous && Date.parse(plan.inventory.observedAt!) < Date.parse(previous.observedAt!)) throw new Error('Inventaire GP-150 plus ancien que la dernière lecture enregistrée.');
      if (previous && Date.parse(plan.inventory.observedAt!) === Date.parse(previous.observedAt!) && JSON.stringify(plan.inventory) !== JSON.stringify(previous)) throw new Error('Deux inventaires GP-150 différents portent la même date. Relire l’appareil.');
      if (JSON.stringify(previous) === JSON.stringify(plan.inventory)) return { resources: this.listResources(), summary: plan.summary, inventory: plan.inventory };
      const saved = this.prepareResourcesInSnapshot(plan.updates);
      if (saved.length || JSON.stringify(previous) !== JSON.stringify(plan.inventory)) this.mutate(database => {
        this.writeResources(database, saved);
        database.run('INSERT OR REPLACE INTO device_inventory (target,document) VALUES (?,?)', ['valeton', JSON.stringify(plan.inventory)]);
      });
      return { resources: this.listResources(), summary: plan.summary, inventory: plan.inventory };
    });
  }

  /** A verified write changes the cached preset name, never the resource-read date. */
  recordValetonSavedPreset(address: string, slot: number, name: string): ValetonBleInventory | undefined {
    if (!Number.isInteger(slot) || slot < 0 || slot > 199 || !/^[\x20-\x7e]{1,8}$/.test(name) || name !== name.trim()) throw new Error('Nom ou slot de preset GP-150 invalide.');
    return this.withCurrentSnapshot(() => {
      const inventory = this.lastValetonInventory();
      if (!inventory || inventory.device.id.toLowerCase() !== address.toLowerCase()) return undefined;
      inventory.presets[slot] = { slot, name, empty: false };
      this.mutate(database => database.run('INSERT OR REPLACE INTO device_inventory (target,document) VALUES (?,?)', ['valeton', JSON.stringify(inventory)]));
      return inventory;
    });
  }

  /** Explicit removals are excluded from automatic reference imports across upgrades. */
  deletedResourceIds(): string[] {
    return (this.ready().exec('SELECT id FROM deleted_resources')[0]?.values ?? []).map(row => String(row[0]));
  }

  private documents<T>(table: 'rigs' | 'resources'): T[] {
    const result = this.ready().exec(`SELECT document FROM ${table} ORDER BY rowid DESC`);
    return (result[0]?.values ?? []).map(row => JSON.parse(String(row[0])) as T);
  }

  saveRig(value: unknown): Rig {
    return this.withCurrentSnapshot(() => this.saveRigInSnapshot(value));
  }

  private saveRigInSnapshot(value: unknown): Rig {
    const rig = validateRig(value, this.equipment, this.listResources());
    const current = this.listRigs().find(item => item.id === rig.id);
    if (rig.revision !== (current?.revision ?? 0)) throw new Error('Rig modifié depuis son ouverture : recharger avant de sauvegarder.');
    const now = new Date().toISOString();
    const saved = { ...rig, createdAt: current?.createdAt ?? now, updatedAt: now, revision: rig.revision + 1 };
    const siblings=saved.adaptation?.preferred?this.listRigs().filter(item=>item.id!==saved.id&&item.adaptation?.preferred&&item.adaptation.sourceRigId===saved.adaptation!.sourceRigId&&item.adaptation.target===saved.adaptation!.target):[];
    this.mutate(database => {
      for(const sibling of siblings){
        const updated={...sibling,adaptation:{...sibling.adaptation!,preferred:false},revision:sibling.revision+1,updatedAt:now};
        database.run('UPDATE rigs SET revision=?,document=? WHERE id=?',[updated.revision,JSON.stringify(updated),updated.id]);
      }
      database.run('INSERT OR REPLACE INTO rigs (id,revision,document) VALUES (?,?,?)', [saved.id, saved.revision, JSON.stringify(saved)]);
    });
    return structuredClone(saved);
  }

  /** A preferred adaptation is unique within its musical source and target family. */
  setPreferredRig(id:string):Rig[] {
    return this.withCurrentSnapshot(() => this.setPreferredRigInSnapshot(id));
  }

  private setPreferredRigInSnapshot(id:string):Rig[] {
    identity(id,'Identifiant de rig');
    const rigs=this.listRigs(),chosen=rigs.find(item=>item.id===id);
    if(!chosen?.adaptation)throw new Error('Choisissez une adaptation enregistrée pour cet appareil.');
    const now=new Date().toISOString();
    const family=rigs.filter(item=>item.adaptation?.sourceRigId===chosen.adaptation!.sourceRigId&&item.adaptation.target===chosen.adaptation!.target);
    const updated=family.map(item=>item.adaptation!.preferred===(item.id===id)?item:{...item,adaptation:{...item.adaptation!,preferred:item.id===id},revision:item.revision+1,updatedAt:now});
    this.mutate(database=>{
      for(const item of updated)database.run('UPDATE rigs SET revision=?,document=? WHERE id=?',[item.revision,JSON.stringify(item),item.id]);
    });
    return structuredClone(updated);
  }

  deleteRig(id: string): void {
    this.withCurrentSnapshot(() => {
      identity(id, 'Identifiant de rig');
      this.mutate(database => database.run('DELETE FROM rigs WHERE id = ?', [id]));
    });
  }

  /** Delete library records atomically, preserving files, devices and adaptation provenance. */
  deleteLibraryItems(value: unknown): void {
    const selection = object(value, 'Sélection');
    const rigIds = new Set(array(selection.rigIds, 'Rigs sélectionnés', 10000).map(id => identity(id, 'Identifiant de rig')));
    const resourceIds = new Set(array(selection.resourceIds, 'Ressources sélectionnées', 10000).map(id => identity(id, 'Identifiant de ressource')));
    if (!rigIds.size && !resourceIds.size) throw new Error('Sélectionnez au moins un élément à supprimer.');
    this.withCurrentSnapshot(() => {
      const rigs = this.listRigs(), resources = this.listResources();
      if ([...rigIds].some(id => !rigs.some(rig => rig.id === id)) ||
          [...resourceIds].some(id => !resources.some(resource => resource.id === id))) {
        throw new Error('La sélection a changé : rechargez la bibliothèque avant de supprimer.');
      }
      const usedBy = rigs.filter(rig => !rigIds.has(rig.id) && rig.blocks.some(block => block.resourceId && resourceIds.has(block.resourceId)));
      if (usedBy.length) {
        throw new Error(`Ressource NAM/IR utilisée par un rig conservé : ${usedBy.slice(0, 5).map(rig => rig.name).join(', ')}. Retirez son association ou sélectionnez aussi ce rig.`);
      }
      // Adaptations retain source identity/name as historical provenance, even if
      // their generic source is deleted. Never cascade into another user's rig.
      this.mutate(database => {
        for (const id of rigIds) database.run('DELETE FROM rigs WHERE id = ?', [id]);
        for (const id of resourceIds) {
          database.run('DELETE FROM resources WHERE id = ?', [id]);
          database.run('INSERT OR IGNORE INTO deleted_resources (id) VALUES (?)', [id]);
        }
      });
    });
  }

  saveResource(value: unknown): VersionedResource {
    return this.saveResources([value])[0];
  }

  /** Import a whole validated inventory in one atomic snapshot, or publish nothing. */
  saveResources(values: unknown[]): VersionedResource[] {
    return this.withCurrentSnapshot(() => this.saveResourcesInSnapshot(values));
  }

  /** A bounded library audit publishes its complete reconciliation in one snapshot. */
  saveResourceAudit(values: unknown[]): VersionedResource[] {
    return this.withCurrentSnapshot(() => {
      const saved = this.prepareResourcesInSnapshot(values, 10000);
      this.mutate(database => this.writeResources(database, saved));
      return structuredClone(saved);
    });
  }

  private saveResourcesInSnapshot(values: unknown[]): VersionedResource[] {
    const saved = this.prepareResourcesInSnapshot(values);
    this.mutate(database => this.writeResources(database, saved));
    return structuredClone(saved);
  }

  private prepareResourcesInSnapshot(values: unknown[], maximum = 2000): VersionedResource[] {
    if (!Array.isArray(values) || values.length > maximum) throw new Error('Lot de ressources invalide.');
    const current = new Map(this.listResources().map(item => [item.id, item]));
    const seen = new Set<string>();
    const saved = values.map(value => {
      const resource = validateResource(value);
      if (seen.has(resource.id)) throw new Error('Ressource dupliquée dans le lot.');
      seen.add(resource.id);
      if (resource.revision !== (current.get(resource.id)?.revision ?? 0)) throw new Error('Ressource modifiée : recharger avant de sauvegarder.');
      return { ...resource, revision: (resource.revision ?? 0) + 1 };
    });
    for (const resource of saved) current.set(resource.id, resource);
    const occupied=new Map<string,string>();
    for(const resource of current.values()) for(const binding of resource.bindings) {
      if(binding.target!=='valeton'||!binding.confirmed)continue;
      if(resource.kind==='unknown')throw new Error('Choisir NAM ou IR avant de confirmer un slot GP-150.');
      const key=`${resource.kind}:${binding.slot}`,other=occupied.get(key);
      if(other&&other!==resource.id)throw new Error(`Slot GP-150 ${resource.kind.toUpperCase()} ${binding.slot} déjà confirmé pour une autre ressource. Décochez son installation avant de réaffecter ce slot.`);
      occupied.set(key,resource.id);
    }
    for (const rig of this.listRigs()) validateRig(rig, this.equipment, [...current.values()]);
    return saved;
  }

  private writeResources(database: Database, saved: VersionedResource[]): void {
    for (const resource of saved) {
      database.run('INSERT OR REPLACE INTO resources (id,revision,document) VALUES (?,?,?)', [resource.id, resource.revision ?? 0, JSON.stringify(resource)]);
      database.run('DELETE FROM deleted_resources WHERE id = ?', [resource.id]);
    }
  }

  close(): void { this.database?.close(); this.database = undefined; }
}
