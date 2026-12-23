/** Offline native adapters. No function in this module sends a hardware mutation. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat, access, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import type { Rig, Block, Equipment, Capability, ToneResource, Target, Locale } from '../src/domain';
import { translate, translateMessage } from '../src/i18n.js';
import definitions from './valeton-catalog.json';
import { headrushEquipment, exportHeadrushBinding } from './headrush.js';
import { requestHeadrush } from './headrush-runtime.js';
import { rigHtml } from './pdf.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { assertAdaptationVariant, assertResourceChain } from '../src/resource-policy.js';
export { previewHeadrush, applyHeadrush } from './headrush.js';

interface NativeParameter {
  index: number; name: string; minimum: number; maximum: number; step: number;
  value: number; widget: number; sync: number;
}
interface NativeModel {
  module: number; moduleName: string; uid: number; name: string; kind: string;
  origin: string; parameters: NativeParameter[];
}
export interface DeviceOptions {
  sourcePath?: string; name?: string; slot?: number; resources?: ToneResource[];
  donorPaths?: string[]; donors?: ValetonDonor[]; format?: 'native' | 'transfer';
}
export interface ValetonDonor { sha256: string; dataBase64: string; fileName: string; modelIds: string[] }
/** 200 immutable references plus up to 200 explicitly imported personal sources. */
export const MAX_VALETON_COMBINED_DONORS = 400;
export interface DeviceExport { data: Uint8Array; fileName: string; message: string }
const models = definitions.models as NativeModel[];
const PRST_SIZE = 1128;
const RECORD_START = 132;
const RECORD_SIZE = 68;
const nativeId = (module: number, uid: number) => `valeton:${module}:${uid}`;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const offset = (module: number) => RECORD_START + RECORD_SIZE * module;
const resourceKind = (module: number, uid: number): 'nam' | 'ir' | undefined =>
  module === 3 && uid >= 0x10000000 && uid <= 0x10000013 ? 'nam' :
    module === 6 && uid >= 0x0a100000 && uid <= 0x0a100013 ? 'ir' : undefined;
const nativeModel = (module: number, uid: number): NativeModel | undefined => {
  const matches = models.filter(model => model.module === module && model.uid === uid);
  return matches.length === 1 ? matches[0] : undefined;
};
const editable = (p: NativeParameter): boolean => [0, 1, 2].includes(p.widget) && p.name.toLowerCase() !== 'sync';
const unresolved = (module: number, uid: number): boolean =>
  module === 3 && uid !== 0x06000003 && resourceKind(module, uid) !== 'nam';

/** None/ambiguous records remain importable, but cannot describe a new sound. */
export function isValetonPlayableEquipment(id: string): boolean {
  const match = /^valeton:(\d{1,2}):(\d{1,10})$/.exec(id);
  if (!match) return false;
  const module = Number(match[1]), uid = Number(match[2]);
  const model = nativeModel(module, uid);
  return Boolean(model && !unresolved(module, uid) && model.kind.toLowerCase() !== 'none');
}

/** The always-present volume stage alone does not constitute a designed sound. */
export function hasValetonSound(rig: { blocks: Pick<Block, 'equipmentId' | 'enabled'>[] }): boolean {
  return rig.blocks.some(block => block.enabled && isValetonPlayableEquipment(block.equipmentId) &&
    Number(block.equipmentId.split(':')[1]) !== 11);
}

/** A source may contain opaque/synchronized words that must not become AI defaults. */
function qualifiedSettings(data: Buffer, module: number, model: NativeModel): Record<string, number> {
  const settings: Record<string, number> = {}, start = offset(module);
  for (const p of model.parameters.filter(editable)) {
    const value = data.readFloatLE(start + 8 + 4 * p.index);
    if (Number.isFinite(value) && value >= p.minimum && value <= p.maximum &&
        (p.sync < 0 || data.readFloatLE(start + 8 + 4 * p.sync) === 0)) settings[String(p.index)] = value;
  }
  return settings;
}

/** Reflected CRC-16/MODBUS, initial 0xffff, no final XOR. */
export function crc16(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? ((crc >>> 1) ^ 0xa001) : crc >>> 1;
  }
  return crc;
}

function checksum(bytes: Buffer): number {
  const covered = Buffer.from(bytes.subarray(12, 1124));
  covered.fill(0, 2, 4);
  return crc16(covered);
}

/** Validate fixed measured profile before using any offsets. */
export function validatePrst(bytes: Uint8Array): Buffer {
  const data = Buffer.from(bytes);
  if (data.length !== PRST_SIZE) throw new Error('PRST GP-150 attendu : exactement 1128 octets.');
  const expected: [number, number][] = [
    [0, 0x3011], [2, 1124], [6, 0], [8, 0x3010], [10, 1112], [12, 0x1500],
    [16, 0xffff], [18, 12], [32, 0x3020], [34, 80], [116, 0x3030], [118, 828],
    [948, 0x3050], [950, 12], [964, 0x3060], [966, 112], [1080, 0x3070],
    [1082, 4], [1088, 0x3080], [1090, 36],
  ];
  if (expected.some(([position, value]) => data.readUInt16LE(position) !== value) ||
      data.readUInt16LE(4) > 199 || data.readUInt32LE(1124) !== 0) {
    throw new Error('Profil PRST inconnu : structure ou slot GP-150 invalide.');
  }
  if (checksum(data) !== data.readUInt16BE(14)) throw new Error('Checksum PRST invalide.');
  if ([...data.subarray(120, 132)].sort((a, b) => a - b).some((v, i) => v !== i)) {
    throw new Error('Ordre des 12 modules PRST invalide.');
  }
  let mask = 0;
  for (let module = 0; module < 12; module++) {
    const start = offset(module), enabled = data.readUInt16LE(start);
    if (enabled > 1 || data.readUInt16LE(start + 2) !== 0) throw new Error('Activation PRST inconnue.');
    mask |= enabled << module;
  }
  if (mask !== data.readUInt32LE(1092)) throw new Error('Masque activation PRST incohérent.');
  return data;
}

async function boundedRead(path: string): Promise<Buffer> {
  const info = await stat(path);
  if (!info.isFile() || info.size !== PRST_SIZE) throw new Error('Choisir un fichier PRST GP-150 de 1128 octets.');
  return validatePrst(await readFile(path));
}

function donorBytes(donor: ValetonDonor): Buffer {
  if (!donor || typeof donor.dataBase64 !== 'string' || donor.dataBase64.length !== 1504 ||
      !/^[a-f0-9]{64}$/.test(donor.sha256)) throw new Error('Source PRST donneur invalide.');
  const data = validatePrst(Buffer.from(donor.dataBase64, 'base64'));
  if (sha256(data) !== donor.sha256) throw new Error('Empreinte du PRST donneur modifiée. Réimporter la banque.');
  return data;
}

/** Main process persists these small, validated donor snapshots in the app's userData. */
export async function importValetonDonors(paths: string[]): Promise<ValetonDonor[]> {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 200 || paths.some(p => typeof p !== 'string')) {
    throw new Error('Importer entre 1 et 200 fichiers PRST GP-150.');
  }
  const result = new Map<string, ValetonDonor>();
  // Sequential bounded reads avoid opening hundreds of handles concurrently.
  for (const path of paths) {
    const data = await boundedRead(path), hash = sha256(data);
    const modelIds = Array.from({length:12},(_,module)=>nativeId(module,data.readUInt32LE(offset(module)+4)));
    result.set(hash, {sha256:hash,dataBase64:data.toString('base64'),fileName:basename(path),modelIds});
  }
  return [...result.values()];
}

/** Derive allowed IDs from verified bytes, never trusting stored metadata alone. */
export function valetonDonorEquipmentIds(donors: ValetonDonor[]): string[] {
  if (!Array.isArray(donors) || donors.length > MAX_VALETON_COMBINED_DONORS) throw new Error('Banques PRST combinées limitées à 400 sources.');
  const ids = new Set<string>();
  for (const donor of donors) {
    const data=donorBytes(donor);
    for(let module=0;module<12;module++) ids.add(nativeId(module,data.readUInt32LE(offset(module)+4)));
  }
  return [...ids];
}

/** Native raw-value equipment, separate from musical reference controls. */
export function localDeviceEquipment(): Equipment[] {
  const distinct = [...new Map(models.map(model => [nativeId(model.module, model.uid), model])).values()];
  return [...headrushEquipment(), ...distinct.map(model => ({
    id: nativeId(model.module, model.uid), name: `GP-150 ${model.moduleName} · ${model.name}`,
    manufacturer: 'Valeton', category: `GP-150 ${model.moduleName}`,
    valetonModel: { kind: model.kind, usable: isValetonPlayableEquipment(nativeId(model.module, model.uid)) },
    description: `${model.origin && model.origin !== '/' ? `Référence fabricant : ${model.origin}. ` : ''}` +
      'Paramètres natifs bruts du GP-150. Export exige un PRST donneur contenant ce modèle. ' +
      'Valeurs non converties en unités des pédales physiques.',
    targets: ['valeton'], parameters: (!nativeModel(model.module, model.uid) || unresolved(model.module, model.uid) || model.kind.toLowerCase() === 'none'
      ? [] : model.parameters.filter(editable)).map(p => ({
      key: String(p.index), label: p.name, min: p.minimum, max: p.maximum,
      step: p.step, default: p.value, unit: 'brut GP-150',
    })),
  }))];
}

/** Actual source/donor records are the generation authority, never their supplied modelIds.
 * Order deliberately matches composeValetonPrst: source first, then the first donor
 * containing a model. A later, less synchronized donor cannot silently authorize
 * settings that the composer would write into an earlier opaque record.
 */
export function valetonGenerationEquipment(source: Uint8Array, donors: ValetonDonor[] = []): Equipment[] {
  if (!Array.isArray(donors) || donors.length > MAX_VALETON_COMBINED_DONORS) throw new Error('Banques PRST combinées limitées à 400 sources.');
  const originals = [validatePrst(source), ...donors.map(donorBytes)];
  const catalogue = new Map(localDeviceEquipment().filter(item => item.id.startsWith('valeton:')).map(item => [item.id, item]));
  const selected = new Map<string, Equipment>();
  for (const data of originals) {
    for (let module = 0; module < 12; module++) {
      const uid = data.readUInt32LE(offset(module) + 4), id = nativeId(module, uid);
      if (selected.has(id) || !isValetonPlayableEquipment(id)) continue;
      const model = nativeModel(module, uid)!, equipment = catalogue.get(id)!;
      const settings = qualifiedSettings(data, module, model);
      selected.set(id, { ...equipment,
        description: equipment.description + ' Modèle présent dans une source PRST vérifiée ; seuls les réglages qualifiés de ce record sont proposés.',
        parameters: equipment.parameters.filter(parameter => Object.hasOwn(settings, parameter.key))
          .map(parameter => ({ ...parameter, default: settings[parameter.key] })),
      });
    }
  }
  // NAM/IR slot identities share a verified loader record. The compiler already
  // supports rebinding this record to a confirmed resource slot. Expose those
  // identical, qualified selector models too, otherwise hydration can produce a
  // valid slot UID (e.g. AC30 slot 9) rejected by this pre-hydration catalogue.
  // Resolve exact donor first, family donor second, matching composeValetonPrst.
  for (const [id, equipment] of catalogue) {
    if (selected.has(id)) continue;
    const { module, uid } = parseId(id), kind = resourceKind(module, uid);
    if (!kind || !qualifiedFamily(module, uid)) continue;
    const donor = originals.find(data => resourceKind(module, data.readUInt32LE(offset(module) + 4)) === kind &&
      qualifiedFamily(module, data.readUInt32LE(offset(module) + 4)));
    if (!donor) continue;
    const settings = qualifiedSettings(donor, module, nativeModel(module, uid)!);
    selected.set(id, { ...equipment,
      description: equipment.description + ' Sélecteur de slot NAM/IR compatible avec le record donneur vérifié. Une ressource avec installation et slot confirmés est obligatoire.',
      parameters: equipment.parameters.filter(parameter => Object.hasOwn(settings, parameter.key))
        .map(parameter => ({ ...parameter, default: settings[parameter.key] })),
    });
  }
  return [...selected.values()];
}

/** Import complete native bytes so opaque data survives database persistence. */
export function decodeValetonPrst(bytes: Uint8Array): Rig {
  const data = validatePrst(bytes), now = new Date().toISOString();
  const name = data.subarray(44, 60).toString('ascii').replace(/\0.*$/, '').trim() || 'GP-150';
  const blocks: Block[] = [...data.subarray(120, 132)].map(module => {
    const start = offset(module), uid = data.readUInt32LE(start + 4), model = nativeModel(module, uid);
    const settings = model && isValetonPlayableEquipment(nativeId(module, uid)) ? qualifiedSettings(data, module, model) : {};
    return { id: randomUUID(), equipmentId: nativeId(module, uid),
      name: model?.name || `Module ${module} / ${uid}`, enabled: data.readUInt16LE(start) === 1, settings };
  });
  return { id: randomUUID(), name, description: `Preset natif GP-150, slot ${data.readUInt16LE(4)}.`,
    kind: 'sound', tags: ['GP-150', 'import PRST'], notes: 'Paramètres bruts. Champs opaques conservés; validation sonore séparée.',
    blocks, createdAt: now, updatedAt: now, revision: 0,
    native: { target: 'valeton', profile: 'gp150_native_1128_capture_01',
      dataBase64: data.toString('base64'), sha256: sha256(data), slot: data.readUInt16LE(4) },
  };
}

export async function importValetonPrst(path: string): Promise<Rig> {
  return decodeValetonPrst(await boundedRead(path));
}

function parseId(id: string): { module: number; uid: number } {
  const match = /^valeton:(\d{1,2}):(\d{1,10})$/.exec(id);
  if (!match || Number(match[1]) > 11 || Number(match[2]) > 0xffffffff) {
    throw new Error(`Pas de correspondance native qualifiée pour « ${id} ». Exporter la fiche de transfert.`);
  }
  return { module: Number(match[1]), uid: Number(match[2]) };
}

function validatedResource(block: Block, module: number, uid: number, resources: ToneResource[]): number {
  if (!block.resourceId) return uid; // Existing native reference remains unchanged.
  const kind = resourceKind(module, uid), resource = resources.find(r => r.id === block.resourceId);
  if (!kind || !resource || resource.kind !== kind) throw new Error('Ressource incompatible avec le bloc natif sélectionné.');
  const binding = resource.bindings.filter(b => b.target === 'valeton' && b.confirmed);
  if (binding.length !== 1 || !Number.isInteger(binding[0].slot) || binding[0].slot! < 1 || binding[0].slot! > 20) {
    throw new Error('Déclarer un slot NAM/IR Valeton confirmé de 1 à 20 pour cette ressource.');
  }
  return (kind === 'nam' ? 0x10000000 : 0x0a100000) + binding[0].slot! - 1;
}

function qualifiedFamily(module: number, uid: number): boolean {
  const model = nativeModel(module, uid), kind = resourceKind(module, uid);
  if (!model || !kind) return false;
  const signature = model.parameters.map(p => [p.index, p.name, p.minimum, p.maximum, p.step, p.widget, p.sync]);
  const expected = kind === 'nam' ? ['Gain', 'VOL', 'Bass', 'Middle', 'Treble', 'Presence']
    .map((name, index) => [index, name, 0, 100, 1, 0, -1]) :
    [[1, 'Volume', 0, 100, 1, 0, -1], [5, 'Low Cut', 19, 2000, 1, 0, -1],
      [6, 'High Cut', 2000, 20001, 1, 0, -1], [7, 'Precision', 0, 1, 1, 2, -1]];
  return model.kind === (kind === 'nam' ? 'A2 Lite' : 'User IR') && JSON.stringify(signature) === JSON.stringify(expected);
}

/** Compose only verified bindings. Missing rig modules become bypassed, not audible leftovers. */
export function composeValetonPrst(rig: Rig, source: Uint8Array, options: DeviceOptions = {}, donors: Uint8Array[] = []): Buffer {
  assertAdaptationVariant(rig,rig.adaptation?.variant,options.resources??[],localDeviceEquipment(),'valeton');
  assertResourceChain(rig,options.resources??[],localDeviceEquipment());
  const data = validatePrst(source), originals = [Buffer.from(data), ...donors.map(validatePrst)];
  const name = options.name ?? rig.name;
  if (!/^[\x20-\x7e]{1,8}$/.test(name) || !name.trim()) throw new Error('Nom GP-150 : 1 à 8 caractères ASCII imprimables.');
  const slot = options.slot ?? data.readUInt16LE(4);
  if (!Number.isInteger(slot) || slot < 0 || slot > 199) throw new Error('Slot rig GP-150 : entier de 0 à 199.');
  if (rig.blocks.length > 12) throw new Error('GP-150 : au maximum 12 modules.');
  const order: number[] = [], seen = new Set<number>();
  for (const block of rig.blocks) {
    const parsed = parseId(block.equipmentId), module = parsed.module, start = offset(module);
    if (seen.has(module)) throw new Error(`GP-150 : module ${module} présent plusieurs fois.`);
    seen.add(module); order.push(module);
    const uid = validatedResource(block, module, parsed.uid, options.resources ?? []);
    const currentUid = data.readUInt32LE(start + 4), model = nativeModel(module, uid);
    if (uid !== currentUid) {
      if (!model || unresolved(module, uid)) throw new Error('Modèle natif non qualifié.');
      if (resourceKind(module, uid) && !block.resourceId) {
        throw new Error('Associer une ressource NAM/IR avec son slot Valeton confirmé avant de remplacer la sélection native.');
      }
      const candidate = originals.find(d => d.readUInt32LE(start + 4) === uid) ||
        originals.find(d => resourceKind(module, d.readUInt32LE(start + 4)) === resourceKind(module, uid) &&
          qualifiedFamily(module, uid) && qualifiedFamily(module, d.readUInt32LE(start + 4)));
      if (!candidate) throw new Error(`Donneur PRST manquant pour ${model.name}. Importer un preset contenant ce modèle.`);
      candidate.copy(data, start, start, start + RECORD_SIZE);
      data.writeUInt32LE(uid, start + 4);
    }
    if (block.enabled && !data.readUInt16LE(start) && (!model || unresolved(module, uid))) {
      throw new Error('Activation refusée : identité du modèle non résolue.');
    }
    if (block.enabled && model?.kind.toLowerCase() === 'none') throw new Error('Un module None ne peut pas être activé.');
    for (const [key, value] of Object.entries(block.settings)) {
      const p = model?.parameters.find(parameter => String(parameter.index) === key);
      if (!p || unresolved(module, uid) || typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`Paramètre natif invalide : ${block.name}.${key}.`);
      }
      const position = start + 8 + p.index * 4;
      if (data.readFloatLE(position) === value) continue;
      if (!editable(p) || (p.sync >= 0 && data.readFloatLE(start + 8 + p.sync * 4) !== 0)) {
        throw new Error(`${p.name} : conversion ou synchronisation non qualifiée.`);
      }
      const grid = (value - p.minimum) / p.step;
      if (value < p.minimum || value > p.maximum || Math.abs(grid - Math.round(grid)) > 1e-6 ||
          ([1, 2].includes(p.widget) && !Number.isInteger(value))) throw new Error(`${p.name} : valeur hors plage ou pas natif.`);
      data.writeFloatLE(value, position);
    }
    data.writeUInt16LE(block.enabled ? 1 : 0, start);
    if (resourceKind(module, uid) === 'nam' && (uid !== currentUid || block.enabled || Object.keys(block.settings).length)) {
      data.writeUInt16LE(1, 42);
    }
  }
  for (const module of originals[0].subarray(120, 132)) {
    if (!seen.has(module)) { order.push(module); data.writeUInt16LE(0, offset(module)); }
  }
  data.set(order, 120);
  data.writeUInt16LE(slot, 4); data.fill(0, 44, 60); data.write(name, 44, 'ascii');
  let mask = 0;
  for (let module = 0; module < 12; module++) mask |= data.readUInt16LE(offset(module)) << module;
  data.writeUInt32LE(mask, 1092); data.writeUInt16BE(checksum(data), 14);
  return validatePrst(data);
}

/** Expose the exact editable values that compilation inherits from a source/donor.
 * This never fills settings from generic catalogue defaults and never replaces
 * the immutable source, block identity, resource identity, order or library name.
 */
export function hydrateValetonRig(rig:Rig,donors:ValetonDonor[]=[],resources:ToneResource[]=[]):{
  rig:Rig; inheritedSettings:Array<{blockIndex:number;parameterKeys:string[]}>;
} {
  if(!rig.native)throw new Error('Source PRST GP-150 absente pour lire les réglages hérités.');
  const source=validatePrst(Buffer.from(rig.native.dataBase64,'base64'));
  if(sha256(source)!==rig.native.sha256)throw new Error('La source native stockée a changé. Réimporter le PRST.');
  // A descriptive library title can exceed the native export name limit.
  const bytes=composeValetonPrst(rig,source,{name:'RSREAD',resources},donors.map(donorBytes));
  const effective=decodeValetonPrst(bytes),inheritedSettings:Array<{blockIndex:number;parameterKeys:string[]}>=[];
  const blocks=rig.blocks.map((block,blockIndex)=>{
    const module=parseId(block.equipmentId).module;
    const decoded=effective.blocks.find(item=>parseId(item.equipmentId).module===module)!;
    const parameterKeys=Object.keys(decoded.settings).filter(key=>!Object.hasOwn(block.settings,key));
    if(parameterKeys.length)inheritedSettings.push({blockIndex,parameterKeys});
    return {...structuredClone(block),equipmentId:decoded.equipmentId,settings:{...decoded.settings,...block.settings}};
  });
  return {rig:{...structuredClone(rig),blocks},inheritedSettings};
}

const safeName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 70) || 'rig';

/** Clearly labelled interchange document; it is never passed off as a native device preset. */
export function transferSheet(rig: Rig, target: Target, resources: ToneResource[] = []): DeviceExport {
  if (target === 'tone3000') return {
    data: Buffer.from(rigHtml(rig, [...REFERENCE_CATALOG, ...localDeviceEquipment()], resources, 'tone3000')),
    fileName: `${safeName(rig.name)}-tone3000-fiche.html`,
    message: 'Fiche de réglages à lire et reproduire manuellement. Ce document ne s’importe pas dans TONE3000 ; enregistrer le vrai .t3kpreset depuis le plugin.',
  };
  const resourcesUsed = rig.blocks.flatMap(block => {
    const resource = resources.find(r => r.id === block.resourceId);
    return resource ? [{ blockId: block.id, ...resource, bindings: resource.bindings.filter(b => b.target === target) }] : [];
  });
  const document = { schema: 'rigstudio.transfer.v1', target, nativePreset: false,
    message: 'Fiche de transfert manuel : réglages de référence, aucune équivalence native garantie.',
    rig, resources: resourcesUsed, instructions:
      ['Créer la chaîne dans l’éditeur du fabricant.', 'Adapter les réglages aux plages de l’appareil.', 'Charger les NAM/IR déclarés et vérifier leur identité.'],
  };
  return { data: Buffer.from(JSON.stringify(document, null, 2)), fileName: `${safeName(rig.name)}-${target}-transfert.json`,
    message: 'Fiche de transfert créée. Aucun preset natif ni écriture sur appareil.' };
}

export async function exportDevice(rig: Rig, target: Target, options: DeviceOptions = {}): Promise<DeviceExport> {
  if (!['headrush', 'valeton', 'tone3000'].includes(target)) throw new Error('Appareil inconnu.');
  if (options.format === 'transfer') return transferSheet({...rig,name:options.name??rig.name}, target, options.resources);
  if (target === 'tone3000') throw new Error('Associez un .t3kpreset source et utilisez l’export TONE3000 de RigStudio pour créer une copie native vérifiée. Cet adaptateur seul ne possède pas les captures de la bibliothèque locale. La fiche PDF reste disponible pour le transfert manuel.');
  if (target === 'headrush') return exportHeadrushBinding(rig, options.resources,options.name);
  if (rig.blocks.every(block => block.equipmentId.startsWith('valeton:')) && !hasValetonSound(rig)) throw new Error('GP-150 : aucun modèle sonore qualifié actif. Les modules None ou le volume seul ne forment pas un rig ; adaptez une copie avec les modèles de la banque.');
  let source: Buffer;
  if (options.sourcePath) source = await boundedRead(options.sourcePath);
  else if (rig.native?.target === 'valeton') {
    source = validatePrst(Buffer.from(rig.native.dataBase64, 'base64'));
    if (sha256(source) !== rig.native.sha256) throw new Error('La source native stockée a changé. Réimporter le PRST.');
  } else throw new Error('Importer un PRST source GP-150 pour créer un preset natif.');
  if ((options.donorPaths?.length ?? 0) + (options.donors?.length ?? 0) > MAX_VALETON_COMBINED_DONORS) throw new Error('Banques PRST combinées limitées à 400 sources.');
  const donors = [
    ...await Promise.all((options.donorPaths ?? []).map(boundedRead)),
    ...(options.donors ?? []).map(donorBytes),
  ];
  const data = composeValetonPrst(rig, source, options, donors);
  return { data, fileName: `${safeName(options.name ?? rig.name)}.prst`,
    message: `PRST candidat créé pour le slot ${data.readUInt16LE(4)} : CRC valide, champs opaques conservés. À vérifier dans Valeton Suite et à l’écoute.` };
}

async function exists(path: string): Promise<boolean> { try { await access(path); return true; } catch { return false; } }
async function localStatus(): Promise<Record<string, unknown>> {
  try {
    return await requestHeadrush('status');
  } catch (error) { return {reachable:false,detail:error instanceof Error ? error.message : 'Moteur HeadRush indisponible.'}; }
}

/** Bounded read-only presence checks. A running process is not a device connection. */
export async function probeDevices(locale: Locale = 'fr'): Promise<Capability[]> {
  const t = (text:string,params?:Record<string,string|number>) => translate(locale,text,params);
  const appData = process.env.APPDATA || (process.platform === 'darwin' ? join(homedir(), 'Library/Application Support') : join(homedir(), '.config'));
  const [suite, tone, status] = await Promise.all([
    exists('C:/Program Files/Valeton Suite/Valeton Suite/Valeton Suite.exe'),
    exists(join(appData, 'TONE3000')), localStatus(),
  ]);
  let count = 0;
  try { count = (await readdir(join(appData, 'TONE3000/Presets'))).filter(p => p.endsWith('.t3kpreset')).length; } catch { /* No user presets yet. */ }
  return [
    { id: 'valeton', name: 'Valeton GP-150', read: true, write: false, export: true,
      status: t(suite ? 'Valeton Suite détecté' : 'Édition PRST hors ligne'),
      detail: t('Import/export PRST natif, slots 0–199, paramètres bruts qualifiés. NAM/IR par slot déclaré. Connexion USB non interrogée.') },
    { id: 'headrush', name: 'HeadRush Core', read: status.reachable === true,
      write: status.reachable === true && status.writeEnabled === true && status.catalogCompatible === true && status.firmwareMatches === true && status.uncertainWrite === false,
      export: true, recoveryRequired:status.uncertainWrite === true,
      status: t(status.uncertainWrite === true ? 'Résultat précédent à vérifier' : status.reachable === true ? 'Connexion directe au Core' : 'Core indisponible'),
      detail: status.uncertainWrite === true
        ? `${t('Un envoi précédent a un résultat incertain. Vérifiez le rig sur le Core avant de lever le blocage.')} ${translateMessage(locale,String(status.detail ?? ''))} ${translateMessage(locale,String(status.uncertainCause ?? ''))}`.trimEnd()
        : status.reachable === true
          ? `${t('Core {name} à {host}. Firmware {version}.',{name:String(status.deviceName??''),host:String(status.host??''),version:String(status.appVersion??t('non fourni'))})} ${t(status.catalogCompatible === true && status.firmwareMatches === true ? 'Catalogue compatible.' : 'Compatibilité non confirmée : transfert refusé.')} ${t(status.writeEnabled === true ? 'Envoi après aperçu et confirmation.' : 'Lecture seule : écriture désactivée.')}`
          : `${t('Connexion directe non établie.')} ${translateMessage(locale,String(status.detail ?? 'Vérifiez l’adresse du Core et sa connexion au réseau.'))} ${t('La fiche de transfert et la conception restent disponibles.')}` },
    { id: 'tone3000', name: 'Plugin TONE3000', read: true, write: false, export: true,
      status: tone ? t('Installation détectée · {count} preset(s) utilisateur',{count}) : t('Édition de fichiers hors ligne'),
      detail: t('Import .t3kpreset source et export d’une copie native sous un autre nom. Captures NAM/IR et routage conservés ; bypass et réglages qualifiés modifiables. Aucune édition en temps réel du plugin. La fiche PDF reste disponible.') },
  ];
}
