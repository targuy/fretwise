/** Exact development-only fixture for the isolated Electron settings smoke. Never contacts TONE3000. */
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
const transferPreviews = new Map<string, { target: 'headrush' | 'tone3000'; resourceId: string; name: string; path: string }>();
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
  const transferResource = ['resourceTargetPreview', 'resourceTargetApply', 'resourceTargetRecover'].includes(action) &&
    ['headrush', 'tone3000'].includes(String(row.target)) ? runtime.resources().find(resource =>
      resource.id === row.resourceId && resource.metadata.toneModelId === MODEL_ID &&
      resource.metadata.sourceToneUrl === TONE_URL && resource.creator === CREATOR && resource.license === LICENSE) : undefined;
  const exportResource = action === 'exportToneResourceBundle' ? runtime.resources().find(resource =>
    resource.id === row.id && resource.metadata.toneModelId === MODEL_ID &&
    resource.metadata.sourceToneUrl === TONE_URL && resource.creator === CREATOR && resource.license === LICENSE) : undefined;
  if (!search && !inspect && !download && !exportResource && !transferResource) return { handled: false };
  const root = resolve(runtime.temporaryRoot), inside = relative(root, resolve(runtime.vault.directory));
  if (!root.split(/[\\/]/).includes('artifacts') || !inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error('TONE3000 UI fixture requires an isolated artifacts vault.');
  }
  if (transferResource) {
    const target = row.target as 'headrush' | 'tone3000';
    if (action === 'resourceTargetPreview') {
      if (typeof row.name !== 'string' || !row.name.trim()) throw new Error('QA transfer name missing');
      const id = randomUUID(), path = target === 'headrush'
        ? `Neural Amp Modeler/Tone 3000/${row.name}.nam`
        : join(root, 'local-software', 'TONE3000', 'Presets', `${row.name}.t3kpreset`);
      transferPreviews.clear(); transferPreviews.set(id, { target, resourceId: transferResource.id, name: row.name, path });
      return { handled: true, value: { id, expiresAt: new Date(Date.now() + 300_000).toISOString(), target,
        name: row.name, path, deviceName: target === 'headrush' ? 'QA HeadRush' : undefined,
        details: ['Isolated UI fixture'], warnings: ['Aucun accès matériel.'] } };
    }
    const pending = transferResource.metadata.qaTransferPending;
    const prepared = action === 'resourceTargetRecover' ? pending as { path: string; target: 'headrush'; name: string } | undefined
      : typeof row.previewId === 'string' ? transferPreviews.get(row.previewId) : undefined;
    if (typeof row.previewId === 'string') transferPreviews.delete(row.previewId);
    if (!prepared || prepared.target !== target || action !== 'resourceTargetRecover' &&
      ('resourceId' in prepared && prepared.resourceId !== transferResource.id || row.confirm !== true)) throw new Error('QA transfer preview invalid');
    const counts = { ...(transferResource.metadata.qaTransferApplyCount as Record<string, number> | undefined) };
    if (action === 'resourceTargetApply') counts[target] = (counts[target] ?? 0) + 1;
    if (action === 'resourceTargetApply' && prepared.name === 'QA interrupted transfer') {
      runtime.saveResources([{ ...transferResource, metadata: { ...transferResource.metadata,
        qaTransferApplyCount: counts, qaTransferPending: prepared } }]);
      throw new Error('Résultat d’envoi HeadRush non confirmé. Vérifiez l’import avant toute nouvelle tentative.');
    }
    runtime.saveResources([{ ...transferResource,
      bindings: [...transferResource.bindings.filter(binding => binding.target !== target),
        { target, fileName: target === 'headrush' ? prepared.path : basename(prepared.path), confirmed: true, notes: 'Isolated UI fixture; no device write.' }],
      metadata: { ...transferResource.metadata, qaTransferApplyCount: counts, qaTransferPending: null,
        qaTransferRecoverCount: Number(transferResource.metadata.qaTransferRecoverCount ?? 0) + (action === 'resourceTargetRecover' ? 1 : 0) },
    }]);
    return { handled: true, value: { path: prepared.path,
      message: target === 'headrush' ? 'NAM importé sur le HeadRush. Son chemin est associé à cette ressource.' : 'QA TONE3000 local copy verified.',
      warnings: ['Aucun accès matériel.'] } };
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
