/** Exact development-only fixture for the isolated Electron settings smoke. Never contacts TONE3000. */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import type { ResourceFileVault } from './resource-files.js';
import { retainToneModel } from './tone3000-library.js';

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
  if (!search && !inspect && !download) return { handled: false };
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
  }));
  return { handled: true, value: { count: runtime.saveResources(rows).length } };
}
