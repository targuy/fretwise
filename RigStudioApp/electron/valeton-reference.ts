/** Read-only, version-pinned GP-150 references. Personal imports live elsewhere. */
import { open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { ToneResource } from '../src/domain.js';
import { validatePrst, valetonDonorEquipmentIds, localDeviceEquipment, isValetonPlayableEquipment, hasValetonSound, decodeValetonPrst, type ValetonDonor } from './devices.js';

export const VALETON_REFERENCE_VERSION = '2026-10-22.v1';
export const VALETON_REFERENCE_MANIFEST_SHA256 = 'd9ce47f6912a4b5aa416572830e3d90cc0b331195f6095d59fa37034072ee22b';
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const LIMITS: Record<string, number> = {
  'donors.json': 1024 * 1024, 'template.prst': 1128,
  'inventory.json': 256 * 1024, 'LISEZMOI.txt': 16 * 1024,
};

export interface ValetonReferenceCoverage {
  catalogModels: number; donorModels: number;
  usableCatalogModels: number; usableDonorModels: number;
  /** Historical observed resource slots, not audio files or donor model coverage. */
  namSlots: number; irSlots: number;
  missingModelIds: string[]; donorNamSlots: number[]; donorIrSlots: number[];
}
export interface ValetonReferencePack {
  version: typeof VALETON_REFERENCE_VERSION;
  donors: ValetonDonor[];
  template: Buffer;
  inventory: ToneResource[];
  coverage: ValetonReferenceCoverage;
  manifestSha256: string;
  directory: string;
}
interface Manifest {
  schema: string; version: string; device: string;
  donorCount: number;
  template: {slot: number; sha256: string; sourceFileName: string};
  coverage: ValetonReferenceCoverage;
  files: {file: string; byteLength: number; sha256: string}[];
}

/** One descriptor and one bounded allocation; also detects growth while reading. */
async function readBounded(path: string, limit: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('Fichier de référence trop volumineux ou non régulier.');
    const buffer = Buffer.alloc(Math.min(info.size + 1, limit + 1));
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length !== info.size || length > limit) throw new Error('Taille de référence modifiée pendant la lecture.');
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Objet de référence invalide.');
  return value as Record<string, unknown>;
}

function inventoryResources(bytes: Buffer): ToneResource[] {
  const document = object(JSON.parse(bytes.toString('utf8')));
  if (document.schemaVersion !== 1 || document.device !== 'gp150' || !Array.isArray(document.entries) || document.entries.length !== 40) throw new Error('Inventaire de référence GP-150 invalide.');
  const occupied = new Set<string>();
  const resources = document.entries.map(value => {
    const entry = object(value), kind = entry.kind, slot = entry.slot;
    if (!['nam','ir'].includes(String(kind)) || !Number.isInteger(slot) || Number(slot) < 1 || Number(slot) > 20 ||
        typeof entry.name !== 'string' || !entry.name || entry.name.length > 200 ||
        typeof entry.description !== 'string' || entry.description.length > 2000 ||
        typeof entry.observedAt !== 'string' || !Number.isFinite(Date.parse(entry.observedAt)) ||
        entry.status !== 'observed' || entry.role !== 'unknown' || entry.observedName !== entry.name || entry.observedSlot !== slot) throw new Error('Ressource observée GP-150 invalide.');
    const key = `${kind}:${slot}`;
    if (occupied.has(key)) throw new Error('Slot de référence dupliqué.');
    occupied.add(key);
    const identity = `${key}:${entry.name}`;
    return {
      id: `studio:valeton:${sha(identity).slice(0,32)}`, url: '', name: entry.name,
      description: entry.description, kind: kind as 'nam'|'ir',
      metadata: {
        source:'studio-valeton-inventory',identity,sourceHash:sha(bytes),sourceFileName:'inventory.json',
        capturedAt:entry.observedAt,observationStatus:'observed',provenance:entry.provenance,
        gearType:'unknown',sourceRevision:document.revision,referenceVersion:VALETON_REFERENCE_VERSION,
        installationVerified:false,contentKnown:false,audioIncluded:false,
        warning:'Inventaire observé le 22/10/2026. Confirmer le slot avant transfert ; noms éventuellement tronqués, aucun fichier audio inclus.',
      },
      retrievedAt:entry.observedAt,
      bindings:[{target:'valeton' as const,slot:Number(slot),confirmed:false,
        notes:'Slot historique observé dans Valeton Suite le 22/10/2026 ; confirmer son contenu actuel.'}],
      revision:0,
    };
  });
  for (const kind of ['nam','ir']) for (let slot=1;slot<=20;slot++) {
    if (!occupied.has(`${kind}:${slot}`)) throw new Error('Inventaire de référence incomplet.');
  }
  return resources;
}

/** Main supplies the trusted v1 directory. No writes, fallback paths, or hardware access. */
export async function loadValetonReferences(directory: string): Promise<ValetonReferencePack> {
  try {
    const root = resolve(directory);
    const manifestBytes = await readBounded(join(root,'manifest.json'),64*1024);
    if (sha(manifestBytes) !== VALETON_REFERENCE_MANIFEST_SHA256) throw new Error('Empreinte du manifeste incorrecte.');
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as Manifest;
    if (manifest.schema !== 'rigstudio.valeton-reference.v1' || manifest.version !== VALETON_REFERENCE_VERSION || manifest.device !== 'gp150' || manifest.donorCount !== 200 || !Array.isArray(manifest.files) || manifest.files.length !== 4) throw new Error('Version du manifeste inconnue.');
    const payloads = new Map<string,Buffer>();
    for (const entry of manifest.files) {
      if (!Object.hasOwn(LIMITS,entry.file) || payloads.has(entry.file) || !Number.isInteger(entry.byteLength) || entry.byteLength < 1 || entry.byteLength > LIMITS[entry.file]) throw new Error('Entrée de manifeste invalide.');
      const bytes = await readBounded(join(root,entry.file),LIMITS[entry.file]);
      if (bytes.length !== entry.byteLength || sha(bytes) !== entry.sha256) throw new Error(`Référence altérée : ${entry.file}.`);
      payloads.set(entry.file,bytes);
    }
    if (Object.keys(LIMITS).some(name=>!payloads.has(name))) throw new Error('Fichier de référence manquant.');
    const rawDonors:unknown = JSON.parse(payloads.get('donors.json')!.toString('utf8'));
    if (!Array.isArray(rawDonors) || rawDonors.length !== manifest.donorCount) throw new Error('Nombre de sources de référence incorrect.');
    const hashes = new Set<string>(), slots = new Set<number>();
    const donors = rawDonors.map(value => {
      const item = object(value) as unknown as ValetonDonor;
      if (typeof item.fileName !== 'string' || !item.fileName || item.fileName.length>255 || /[\\/\x00-\x1f]/.test(item.fileName)) throw new Error('Nom de source de référence invalide.');
      const modelIds = valetonDonorEquipmentIds([item]);
      const data = validatePrst(Buffer.from(item.dataBase64,'base64'));
      const slot = data.readUInt16LE(4);
      if (hashes.has(item.sha256) || slots.has(slot)) throw new Error('Source ou slot de référence dupliqué.');
      hashes.add(item.sha256);slots.add(slot);
      return {sha256:item.sha256,dataBase64:item.dataBase64,fileName:item.fileName,modelIds};
    });
    const template = validatePrst(payloads.get('template.prst')!);
    if (manifest.template.slot !== 105 || template.readUInt16LE(4) !== 105 || sha(template) !== manifest.template.sha256 || !hashes.has(manifest.template.sha256) || hasValetonSound(decodeValetonPrst(template))) throw new Error('Modèle de départ GP-150 incohérent.');
    const ids = valetonDonorEquipmentIds(donors).sort();
    const catalog = localDeviceEquipment().filter(item=>item.id.startsWith('valeton:')).map(item=>item.id).sort();
    const coverage:ValetonReferenceCoverage = {
      catalogModels:catalog.length,donorModels:ids.length,
      usableCatalogModels:catalog.filter(isValetonPlayableEquipment).length,
      usableDonorModels:ids.filter(isValetonPlayableEquipment).length,
      namSlots:20,irSlots:20,missingModelIds:catalog.filter(id=>!ids.includes(id)),
      donorNamSlots:ids.filter(id=>id.startsWith('valeton:3:')).map(id=>Number(id.split(':')[2])-0x10000000+1).filter(slot=>slot>=1&&slot<=20).sort((a,b)=>a-b),
      donorIrSlots:ids.filter(id=>id.startsWith('valeton:6:')).map(id=>Number(id.split(':')[2])-0x0a100000+1).filter(slot=>slot>=1&&slot<=20).sort((a,b)=>a-b),
    };
    if (JSON.stringify(coverage)!==JSON.stringify(manifest.coverage)) throw new Error('Couverture des références différente du catalogue.');
    const inventory = inventoryResources(payloads.get('inventory.json')!);
    return {version:VALETON_REFERENCE_VERSION,donors,template,inventory,coverage,manifestSha256:VALETON_REFERENCE_MANIFEST_SHA256,directory:root};
  } catch(error) {
    throw new Error(`Base GP-150 intégrée indisponible ou altérée. Réinstaller RigStudio pour la restaurer. ${error instanceof Error ? error.message : 'Erreur de lecture.'}`);
  }
}
