/** Exact development-only fixture for the isolated Electron settings smoke. Never contacts TONE3000. */
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import type { ResourceFileVault } from './resource-files.js';
import { retainToneModel } from './tone3000-library.js';
import { Tone3000AssetVault } from './tone3000-assets.js';
import { exportToneBundle } from './tone3000-bundle.js';

const QUERY = 'QA fixture tone';
const TONE_URL = 'https://www.tone3000.com/tones/424242';
const MODEL_ID = '42424202';
const CREATOR = 'RigStudio QA';
const LICENSE = 'CC0-1.0';
interface Runtime {
  vault: ResourceFileVault; resources: () => ToneResource[];
  saveResources: (rows: ToneResource[]) => ToneResource[]; temporaryRoot: string;
}

/** Unmatched actions fall through to the main-process smoke network guard. */
export async function dispatchToneSearchFixture(action: string, input: unknown, runtime: Runtime): Promise<{
  handled: boolean; value?: unknown;
}> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { handled: false };
  const row = input as Record<string, unknown>;
  const search = action === 'tone3000Search' && row.query === QUERY && row.format === 'nam' && (row.page === undefined || row.page === 1);
  const inspect = action === 'tone3000Inspect' && row.url === TONE_URL;
  const download = action === 'tone3000Download' && row.url === TONE_URL && String(row.modelId) === MODEL_ID;
  const exportResource = action === 'exportToneResourceBundle' ? runtime.resources().find(resource =>
    resource.id === row.id && resource.metadata.toneModelId === MODEL_ID &&
    resource.metadata.sourceToneUrl === TONE_URL && resource.creator === CREATOR && resource.license === LICENSE) : undefined;
  if (!search && !inspect && !download && !exportResource) return { handled: false };
  const root = resolve(runtime.temporaryRoot), inside = relative(root, resolve(runtime.vault.directory));
  if (!root.split(/[\\/]/).includes('artifacts') || !inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error('TONE3000 UI fixture requires an isolated artifacts vault.');
  }
  if (search) return { handled: true, value: {
    query: QUERY, format: 'nam', source: 'api', total: 1, page: 1, totalPages: 1,
    results: [{ id: '424242', url: TONE_URL, name: QUERY, creator: CREATOR, gearType: 'amp', modelsCount: 1 }],
  } };
  if (inspect) return { handled: true, value: {
    resource: { name: QUERY, kind: 'nam' }, mode: 'api', authenticated: true,
    models: [{ id: MODEL_ID, name: 'QA fixture NAM A2' }], download: 'authenticated-api',
  } };
  const assets = new Tone3000AssetVault(join(root, 'tone3000-assets'));
  if (exportResource) {
    const destination = join(root, 'exports'); await mkdir(destination, { recursive: true });
    const exported = await exportToneBundle(exportResource, runtime.vault, assets, destination);
    return { handled: true, value: { path: exported.path, message: 'Fichier et fiche exportés. Aucune image locale disponible.' } };
  }
  const resource: ToneResource = {
    id: 'tone3000:424242', url: TONE_URL, name: QUERY, description: 'Isolated UI fixture; no audio qualification.',
    kind: 'nam', creator: CREATOR, license: LICENSE, retrievedAt: new Date().toISOString(),
    bindings: [], revision: 0, role: 'unknown', aiEnabled: false,
    metadata: { source: 'qa-tone3000-fixture', architectureVersion: '2', installationVerified: false },
  };
  const rows = await retainToneModel(TONE_URL, MODEL_ID, runtime.vault, runtime.resources(), root, {}, async () => ({
    bytes: Buffer.from(JSON.stringify({ version: '0.7.0', architecture: 'QA fixture only',
      metadata: { name: 'QA fixture NAM A2', fixture: true }, config: {}, weights: [0] })),
    fileName: 'QA fixture NAM A2.nam', resource, modelId: MODEL_ID,
  }), assets);
  const saved = runtime.saveResources(rows);
  return { handled: true, value: { count: saved.length, resourceId: saved[0]?.id } };
}
