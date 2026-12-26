/** Explicit user-selected inventory migration. Reads no settings, keys or media files. */
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import type { Binding, ToneResource } from '../src/domain.js';
import { object, validateResource } from './store.js';

const MAX_BYTES = 4 * 1024 * 1024;
const hash = (text: string | Uint8Array): string => createHash('sha256').update(text).digest('hex');

export function legacyImportDefaultPath(): string {
  return join(process.env.FRETWISE_VALETON_DIR || join(homedir(), '.fretwise', 'valeton-studio'), 'resources', 'current.json');
}

function name(value: unknown, label: string, max = 500): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${label} d’inventaire invalide.`);
  return value;
}

/** Convert a historical declaration, retaining its date and requiring new confirmation of installation. */
export async function importLegacyResources(path: string, existing: ToneResource[]): Promise<ToneResource[]> {
  let raw: Buffer;
  let document: Record<string, unknown>;
  try {
    const information = await stat(path);
    if (!information.isFile() || information.size > MAX_BYTES) throw new Error('size');
    raw = await readFile(path);
    if (raw.byteLength > MAX_BYTES) throw new Error('size');
    document = object(JSON.parse(raw.toString('utf8')));
  } catch { throw new Error('Inventaire JSON illisible ou supérieur à 4 Mio.'); }
  const entries = document.entries;
  if (!Array.isArray(entries) || entries.length > 2000) throw new Error('Liste d’inventaire invalide.');
  const now = new Date().toISOString();
  const sourceHash = hash(raw);
  const resources: ToneResource[] = [];
  const seen = new Set<string>();
  function add(target: 'headrush' | 'valeton', identity: string, kind: 'nam' | 'ir', title: string, binding: Binding, metadata: Record<string, unknown>, description = ''): void {
    const id = `studio:${target}:${hash(identity).slice(0, 32)}`;
    if (seen.has(id)) throw new Error('Inventaire contenant des références dupliquées.');
    seen.add(id);
    const previous = existing.find(item => item.id === id);
    const bindings = [...(previous?.bindings.filter(item => item.target !== target) ?? []), binding];
    resources.push(validateResource({
      id, url: '', name: title, kind, description: previous?.description || description,
      metadata: { ...metadata, source: `studio-${target}-inventory`, identity, sourceHash, sourceFileName: basename(path), installationVerified: false, contentKnown: false, warning: 'Inventaire historique importé. Confirmer le slot ou chemin avant transfert ; aucun lien TONE3000 déduit du nom.' },
      retrievedAt: now, bindings, revision: previous?.revision ?? 0,
      role:previous?.role,aiEnabled:previous?.aiEnabled,localFile:previous?.localFile,
    }));
  }
  if (document.schemaVersion === 1 && document.device === 'gp150') {
    if (entries.length > 40) throw new Error('Registre GP-150 limité à 40 ressources.');
    const slots = new Set<string>();
    for (const item of entries) {
      const entry = object(item);
      if (!['nam', 'ir'].includes(String(entry.kind)) || !Number.isInteger(entry.slot) || Number(entry.slot) < 1 || Number(entry.slot) > 20) throw new Error('Type ou slot GP-150 invalide.');
      const kind = entry.kind as 'nam' | 'ir';
      const slot = Number(entry.slot);
      const title = name(entry.name, 'Nom', 200);
      const key = `${kind}:${slot}`;
      if (slots.has(key)) throw new Error('Slot GP-150 dupliqué dans l’inventaire.');
      slots.add(key);
      add('valeton', `${key}:${title}`, kind, title, { target: 'valeton', slot, confirmed: false, notes: 'Slot historique importé ; confirmer dans Valeton Suite.' }, {
        capturedAt: typeof entry.observedAt === 'string' ? entry.observedAt : document.updatedAt,
        observationStatus: entry.status, provenance: typeof entry.provenance === 'string' ? entry.provenance.slice(0, 1000) : '',
        gearType: ['amp', 'amp_cab', 'cab'].includes(String(entry.role)) ? entry.role : 'unknown',
        sourceRevision: document.revision,
      }, typeof entry.description === 'string' ? entry.description.slice(0, 2000) : '');
    }
  } else if (document.schemaVersion === 'headrush.file-inventory.v1') {
    for (const item of entries) {
      const entry = object(item);
      if (entry.kind !== 'file') continue;
      const file = name(entry.path, 'Chemin', 512);
      const kind = /^Neural Amp Modeler\/(?:User|Tone 3000)\/.+\.nam$/i.test(file) ? 'nam' : /^Impulse Responses\/.+\.wav$/i.test(file) ? 'ir' : undefined;
      if (!kind) continue;
      const title = name(entry.name, 'Nom', 255);
      if (file.split('/').at(-1) !== title) throw new Error('Nom et chemin HeadRush incohérents.');
      add('headrush', file, kind, title, { target: 'headrush', fileName: file, confirmed: false, notes: 'Chemin historique importé ; confirmer dans la bibliothèque HeadRush.' }, {
        capturedAt: document.capturedAt, sourceRoot: entry.rootId,
        gearType: 'unknown', inventoryHash: typeof document.inventoryHash === 'string' ? document.inventoryHash : undefined,
      });
    }
  } else throw new Error('Choisir un registre ressources GP-150 ou un inventaire fichiers HeadRush du Studio.');
  if (!resources.length) throw new Error('Inventaire sans ressource NAM/IR reconnue.');
  return resources;
}
