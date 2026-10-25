/** Read only the names advertised by HeadRush's native file selectors. Never load a file. */
import type { Equipment, HeadRushFileListing } from '../src/domain.js';
import { validateHeadrushHost } from './headrush-connection.js';

export interface HeadRushFileRequest { equipmentId: string; selector: string; path?: string }

const MAX_BYTES = 1024 * 1024;
const MAX_ENTRIES = 4096;
const REQUEST_TIMEOUT_MS = 8000;
const FILE_ACCESS_META = {
  properties: null, type: 'object', 'x-methods': { ls: {
    argumentsMeta: [{ type: 'string' }, { type: 'integer' }],
    resultMeta: { items: { type: 'string' }, type: 'array' },
  } },
};
const QUALIFIED_ROOTS: Readonly<Record<string, { root: string; fileType: number; selectors: string[] }>> = {
  IR: { root: 'Impulse Responses', fileType: 2, selectors: ['IR', 'IR2'] },
  'IR (1024)': { root: 'Impulse Responses', fileType: 2, selectors: ['IR', 'IR2'] },
  'Neural Amp Modeler': { root: 'Neural Amp Modeler', fileType: 9, selectors: ['LoadedClone', 'LoadedClone2'] },
  'Amp Clone': { root: 'Amp Clones', fileType: 7, selectors: ['LoadedClone', 'LoadedClone2'] },
  'Pedal Clone': { root: 'Amp Clones', fileType: 7, selectors: ['LoadedClone', 'LoadedClone2'] },
  SuperClone: { root: 'SuperClones', fileType: 8, selectors: ['LoadedClone', 'LoadedClone2'] },
  'C-Verb': { root: 'Reverbs', fileType: 12, selectors: ['ReverbFile'] },
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function canonical(value: unknown): string {
  const object = record(value);
  if (object) return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return JSON.stringify(value) ?? 'undefined';
}

function simpleName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 &&
    value === value.trim() && value !== '.' && value !== '..' && !/[\\/:%\x00-\x1f\x7f]/.test(value);
}

function confinedPath(value: unknown, root: string): string {
  if (typeof value !== 'string' || value.length > 1024 ||
      value !== root && !value.startsWith(`${root}/`) || !value.split('/').every(simpleName)) {
    throw new Error('Chemin HeadRush hors de la collection autorisée.');
  }
  return value;
}

function qualifiedSelector(request: HeadRushFileRequest, equipment: Equipment[]) {
  if (!request || typeof request.equipmentId !== 'string' || typeof request.selector !== 'string') {
    throw new Error('Collection HeadRush et sélecteur requis.');
  }
  const model = equipment.find(item => item.id === request.equipmentId && item.id.startsWith('headrush:'));
  const declaration = model?.fileSelectors?.find(item => item.key === request.selector);
  const module = request.equipmentId.slice('headrush:'.length);
  const qualified = QUALIFIED_ROOTS[module.replace(/ 2$/, '')];
  if (!model || !declaration || !qualified || !qualified.selectors.includes(request.selector) ||
      declaration.root !== qualified.root || declaration.fileType !== qualified.fileType) {
    throw new Error('Ce paramètre n’est pas une collection de fichiers HeadRush qualifiée.');
  }
  return { module, declaration };
}

async function responseJSON(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`Lecture HeadRush refusée (HTTP ${response.status}).`);
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BYTES) throw new Error('Réponse HeadRush trop volumineuse.');
  if (!response.body) throw new Error('Réponse HeadRush vide.');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let count = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      count += part.value.length;
      if (count > MAX_BYTES) throw new Error('Réponse HeadRush trop volumineuse.');
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  const bytes = new Uint8Array(count);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown; }
  catch { throw new Error('Réponse HeadRush JSON invalide.'); }
}

/** List one observed directory. Names do not prove audio contents or an installed-resource binding. */
export async function browseHeadRushFiles(
  host: string, request: HeadRushFileRequest, equipment: Equipment[], fetcher: typeof fetch = fetch,
): Promise<HeadRushFileListing> {
  const address = validateHeadrushHost(host), { module, declaration } = qualifiedSelector(request, equipment);
  const path = confinedPath(request.path ?? declaration.root, declaration.root);
  async function read(endpoint: string, argumentsValue?: (string | number)[]): Promise<unknown> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Lecture HeadRush expirée (8 s).')); }, REQUEST_TIMEOUT_MS);
    });
    try {
      return await Promise.race([(async () => {
        const response = await fetcher(`http://${address}/api/v1/${endpoint}`, {
          method: argumentsValue ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
          signal: controller.signal, headers: { Accept: 'application/json', ...(argumentsValue ? { 'Content-Type': 'application/json' } : {}) },
          ...(argumentsValue ? { body: JSON.stringify({ arguments: argumentsValue }) } : {}),
        });
        return responseJSON(response);
      })(), timeout]);
    } finally { if (timer !== undefined) clearTimeout(timer); controller.abort(); }
  }
  const fileAccess = await read('object-meta/Evil/API/FileAccess');
  if (canonical(fileAccess) !== canonical(FILE_ACCESS_META)) throw new Error('Contrat de lecture des fichiers HeadRush modifié.');
  const metadata = record(await read(`object-meta/Evil/Engine/Patch/${encodeURIComponent(module.replaceAll(' ', '_'))}`));
  const properties = record(metadata?.properties), parameter = record(properties?.[request.selector]);
  const options = record(parameter?.['x-options']);
  if (parameter?.type !== 'string' || options?.fileType !== declaration.fileType || options?.startPath !== declaration.root) {
    throw new Error('Métadonnées de la collection HeadRush différentes du catalogue.');
  }
  async function names(fileType: number): Promise<string[]> {
    const result = record(await read('object-method/Evil/API/FileAccess/ls', [path, fileType]));
    const values = result?.methodReturnValue;
    if (!result || Object.keys(result).length !== 1 || !Array.isArray(values) || values.length > MAX_ENTRIES ||
        !values.every(simpleName) || new Set(values).size !== values.length) {
      throw new Error('Liste de fichiers HeadRush invalide.');
    }
    return values as string[];
  }
  const folders = await names(0), files = await names(declaration.fileType);
  if (folders.length + files.length > MAX_ENTRIES || folders.some(name => files.includes(name))) {
    throw new Error('Liste de fichiers HeadRush ambiguë ou trop volumineuse.');
  }
  const entries: HeadRushFileListing['entries'] = [
    ...folders.map(name => ({ name, path: confinedPath(`${path}/${name}`, declaration.root), kind: 'folder' as const })),
    ...files.map(name => ({ name, path: confinedPath(`${path}/${name}`, declaration.root), kind: 'file' as const })),
  ];
  return { equipmentId: request.equipmentId, selector: request.selector, host: address,
    root: declaration.root, path, ...(path === declaration.root ? {} : { parent: path.slice(0, path.lastIndexOf('/')) }),
    observedAt: new Date().toISOString(), entries };
}

/** Flatten a bounded observed collection, refusing an incomplete result instead of truncating it. */
export async function browseHeadRushFilesFlat(
  host: string, request: HeadRushFileRequest, equipment: Equipment[], fetcher: typeof fetch = fetch,
): Promise<HeadRushFileListing> {
  const { declaration } = qualifiedSelector(request, equipment);
  if (request.path !== undefined && request.path !== declaration.root) throw new Error('La collection complète doit partir de sa racine.');
  const queue = [{ path: declaration.root, depth: 0 }], seen = new Set<string>();
  const entries: HeadRushFileListing['entries'] = [];
  let calls = 0, stopped = false, first: HeadRushFileListing | undefined;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { stopped = true; controller.abort(); reject(new Error('Exploration HeadRush expirée (60 s).')); }, 60_000);
  });
  const bounded: typeof fetch = (input, init) => {
    if (stopped || calls >= 128) return Promise.reject(new Error('Budget de lecture HeadRush épuisé (128 requêtes).'));
    calls++;
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    return fetcher(input, { ...init, signal });
  };
  try {
    return await Promise.race([(async () => {
      while (queue.length) {
        const next = queue.shift()!;
        if (seen.has(next.path)) throw new Error('Dossier HeadRush répété.');
        seen.add(next.path);
        const listing = await browseHeadRushFiles(host, { ...request, path: next.path }, equipment, bounded);
        first ??= listing;
        for (const entry of listing.entries) {
          if (entry.kind === 'folder') {
            if (next.depth >= 4) throw new Error('Profondeur de collection HeadRush supérieure à 4.');
            queue.push({ path: entry.path, depth: next.depth + 1 });
          } else {
            if (entries.length >= MAX_ENTRIES) throw new Error('Collection HeadRush supérieure à 4096 fichiers.');
            entries.push(entry);
          }
        }
      }
      return { ...first!, path: declaration.root, parent: undefined, observedAt: new Date().toISOString(), entries };
    })(), deadline]);
  } finally { stopped = true; if (timer !== undefined) clearTimeout(timer); controller.abort(); }
}
