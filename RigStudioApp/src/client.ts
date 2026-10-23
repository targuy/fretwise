import type { Bootstrap, Capability, DesignTarget, ExportResult, HeadRushApplyResult, HeadRushConnection, HeadRushPreview, IdeaKind, Rig, Target, ToneResource, ValetonDonors } from './domain';
import { REFERENCE_CATALOG } from './catalog';
import { applicationErrorMessage } from './rig-workflow';

declare global {
  interface Window { rigStudio?: { call(action: string, payload?: unknown): Promise<unknown> } }
}

let demo = false;
const DEMO_KEY = 'rigstudio-explicit-demo-v1';
interface DemoData { rigs: Rig[]; resources: ToneResource[] }
function demoData(): DemoData {
  const raw = localStorage.getItem(DEMO_KEY);
  return raw ? JSON.parse(raw) as DemoData : { rigs: [], resources: [] };
}
function saveDemo(value: DemoData): void { localStorage.setItem(DEMO_KEY, JSON.stringify(value)); }

async function call<T>(action: string, payload?: unknown): Promise<T> {
  if (demo) {
    const data = demoData();
    let result: unknown;
    if (action === 'bootstrap') result = { ...data, equipment: REFERENCE_CATALOG, capabilities: [], ai: { provider: 'Démonstration locale', configured: false }, headrushConnection: { host: '', allowWrite: false, revision: 0 } } satisfies Bootstrap;
    else if (action === 'saveRig') {
      const rig = payload as Rig;
      const old = data.rigs.find(item => item.id === rig.id);
      if (old && old.revision !== rig.revision) throw new Error('Ce rig a été modifié ailleurs. Rechargez la bibliothèque.');
      const saved = { ...rig, revision: (old?.revision ?? 0) + 1, updatedAt: new Date().toISOString() };
      data.rigs = [saved, ...data.rigs.filter(item => item.id !== saved.id)]; saveDemo(data); result = saved;
    } else if (action === 'deleteRig') {
      data.rigs = data.rigs.filter(item => item.id !== (payload as { id: string }).id); saveDemo(data);
    } else if (action === 'saveResource') {
      const resource = payload as ToneResource;
      data.resources = [resource, ...data.resources.filter(item => item.id !== resource.id)]; saveDemo(data); result = resource;
    } else if (action === 'probeDevices') result = [];
    else throw new Error('Fonction disponible dans l’application installée ou le serveur local. La démonstration reste dans ce navigateur.');
    return result as T;
  }
  if (window.rigStudio) {
    try { return await window.rigStudio.call(action, payload) as T; }
    catch (cause) { throw new Error(applicationErrorMessage(cause)); }
  }
  let response: Response;
  try {
    response = await fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, payload }) });
  } catch { throw new Error('Service RigStudio indisponible. Lancez l’application ou son serveur de développement.'); }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) throw new Error('Service RigStudio indisponible. Lancez l’application ou son serveur de développement.');
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = typeof result === 'object' && result !== null && 'error' in result ? String(result.error) : `Erreur du service (${response.status})`;
    throw new Error(message);
  }
  return result as T;
}

export const client = {
  enableDemo(): void { demo = true; },
  isDemo(): boolean { return demo; },
  bootstrap: () => call<Bootstrap>('bootstrap'),
  saveRig: (rig: Rig) => call<Rig>('saveRig', rig),
  deleteRig: (id: string) => call<void>('deleteRig', { id }),
  importTone: (url: string) => call<ToneResource>('importTone', { url }),
  saveResource: (resource: ToneResource) => call<ToneResource>('saveResource', resource),
  generate: (description: string, kind: IdeaKind, rig?: Rig, target?: DesignTarget) => call<Rig>('generate', { description, kind, rig, target }),
  exportPdf: (rig: Rig) => call<{ path: string } | null>('exportPdf', { rig }),
  exportJson: (rig: Rig) => call<{ path: string } | null>('exportJson', { rig }),
  importRig: () => call<Rig | null>('importRig'),
  attachValetonSource: (rig: Rig, donorSha256?: string) => call<Rig | null>('attachValetonSource', { rig, donorSha256 }),
  importTonePreset: () => call<Rig | null>('importTonePreset'),
  attachToneSource: (rig: Rig) => call<Rig | null>('attachToneSource', { rig }),
  importValetonDonors: () => call<ValetonDonors | null>('importValetonDonors'),
  importLegacyResources: () => call<{ count: number } | null>('importLegacyResources'),
  importLocalResources: () => call<{ count: number } | null>('importLocalResources'),
  exportResourceFile: (id: string) => call<ExportResult>('exportResourceFile', { id }),
  exportDevice: (rig: Rig, target: Target, options?: Record<string, unknown>) => call<ExportResult>('exportDevice', { rig, target, options }),
  previewHeadrush: (rig: Rig) => call<HeadRushPreview>('previewHeadrush', { rig }),
  applyHeadrush: (rig: Rig, previewId: string) => call<HeadRushApplyResult>('applyHeadrush', { rig, previewId, confirm: true }),
  probeDevices: () => call<Capability[]>('probeDevices'),
  saveHeadrushConnection: (value: HeadRushConnection) => call<HeadRushConnection>('saveHeadrushConnection', value),
  acknowledgeHeadrush: () => call<{ message?: string }>('acknowledgeHeadrush'),
  openExternal: (url: string) => call<void>('openExternal', { url }),
};
