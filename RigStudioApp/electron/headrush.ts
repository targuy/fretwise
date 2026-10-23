/** Native HeadRush bindings compatible with FretWise's existing preview/apply workflow. */
import catalog from './headrush-catalog.json';
import { createHash, randomUUID } from 'node:crypto';
import type { Rig, Equipment, Parameter, ToneResource, Setting } from '../src/domain.js';
import type { DeviceExport } from './devices.js';

interface Param {
  name: string; type: string; minimum?: number; maximum?: number; default?: Setting;
  options?: string[]; grid?: number; unit_format?: string; normalize_algo?: number;
  file_type?: number; start_path?: string;
}
interface Model { module: string; category: string; params: Param[]; order: string[]; labels: string[] }
const models = catalog.blocks as Model[];
const id = (module: string) => `headrush:${module}`;

async function readBoundedStudioJson(response: Response): Promise<Record<string, unknown>> {
  const limit=2*1024*1024;
  if(Number(response.headers.get('content-length')??0)>limit) {
    await response.body?.cancel();throw new Error('Réponse du Studio trop volumineuse.');
  }
  const reader=response.body?.getReader();
  if(!reader)throw new Error('Réponse vide du Studio HeadRush.');
  const chunks:Uint8Array[]=[];let length=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();if(done)break;
      length+=value.byteLength;
      if(length>limit) {await reader.cancel();throw new Error('Réponse du Studio trop volumineuse.');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  let result:unknown;
  try {result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch {throw new Error('Réponse invalide du Studio HeadRush.');}
  if(!result||typeof result!=='object'||Array.isArray(result))throw new Error('Réponse invalide du Studio HeadRush.');
  return result as Record<string,unknown>;
}

function exposed(p: Param): boolean {
  return p.name !== 'On' && p.file_type === undefined &&
    (p.minimum === undefined || p.maximum === undefined || p.minimum <= p.maximum) &&
    (['boolean', 'integer'].includes(p.type) ||
      (p.type === 'number' && [0, 5, 6, 8, 10].includes(p.normalize_algo ?? 0)));
}

/** Display units from the same observed curves used by FretWise params.py. */
function defaultDisplay(p: Param): Setting {
  if (p.type === 'boolean') return Boolean(p.default);
  if (p.type === 'integer') return p.options?.[Number(p.default)] ?? Number(p.default ?? p.minimum ?? 0);
  const raw = Number(p.default ?? 0.5), min = p.minimum ?? 0, max = p.maximum ?? 1;
  let display: number;
  switch (p.normalize_algo ?? 0) {
    case 5: display = min + (max - min) * raw * raw; break;
    case 6: display = min * Math.exp(Math.log(max / min) * raw); break;
    case 8: display = max + 20 * Math.log10(Math.max(raw, 1e-10)); break;
    case 10: display = raw > Math.fround(0.99) ? 145 : (0.45 + raw) / (1 - raw); break;
    default: display = min + (max - min) * raw;
  }
  const step = p.grid && p.grid > 0 ? Number(p.grid.toPrecision(6)) : 0.01;
  return Math.min(max, Math.max(min, Number((min + Math.round((display - min) / step) * step).toFixed(6))));
}

function parameter(p: Param, model: Model): Parameter {
  const label = model.labels[model.order.indexOf(p.name)] || p.name;
  if (p.type === 'boolean') return { key: p.name, label, default: defaultDisplay(p) };
  if (p.options?.length) return { key: p.name, label, default: defaultDisplay(p), options: p.options };
  return { key: p.name, label, min: p.minimum, max: p.maximum,
    step: p.type === 'integer' ? 1 : p.grid ? Number(p.grid.toPrecision(6)) : 0.01,
    default: defaultDisplay(p), unit: p.unit_format?.replace(/%\.\d+f/g, '').replace('%%', '%').trim() };
}

export function headrushEquipment(): Equipment[] {
  return models.map(model => ({
    id: id(model.module), name: `HeadRush ${model.module}`, manufacturer: 'HeadRush',
    category: `HeadRush ${model.category}`, targets: ['headrush'],
    description: `Bloc natif observé sur Core ${catalog.appVersion}. Valeurs affichées par le fabricant. Export binding FretWise; placement final validé dans le Studio existant.`,
    parameters: model.params.filter(exposed).map(p => parameter(p, model)),
  }));
}

function validateSetting(p: Param, value: Setting): void {
  if (!exposed(p)) throw new Error(`Paramètre HeadRush non éditable : ${p.name}.`);
  if (p.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${p.name} exige un booléen.`);
  } else if (p.options?.length) {
    if (typeof value !== 'string' || !p.options.includes(value)) throw new Error(`Choix HeadRush inconnu : ${p.name}.`);
  } else if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < (p.minimum ?? 0) || value > (p.maximum ?? 1) || (p.type === 'integer' && !Number.isInteger(value))) {
    throw new Error(`Valeur HeadRush hors plage : ${p.name}.`);
  }
}

/** Produce a binding, not a .rig binary. Firmware/inventory/placement checked again on ingest. */
export function headrushBinding(rig: Rig, resources: ToneResource[] = []): object {
  if (!rig.blocks.length || rig.blocks.length > 14) throw new Error('HeadRush : une chaîne contient 1 à 14 blocs.');
  const seen = new Set<string>();
  const blocks = rig.blocks.map(block => {
    const model = models.find(m => id(m.module) === block.equipmentId);
    if (!model) throw new Error(`« ${block.name} » n’a pas de correspondance native HeadRush. Choisir un bloc du catalogue HeadRush ou la fiche de transfert.`);
    if (seen.has(model.module)) throw new Error('Un module HeadRush ne peut être placé deux fois. Sélectionner sa variante « 2 ».');
    seen.add(model.module);
    const params: Record<string, Setting> = {};
    for (const [key, value] of Object.entries(block.settings)) {
      const p = model.params.find(p => p.name === key);
      if (!p) throw new Error(`Paramètre HeadRush inconnu : ${key}.`);
      validateSetting(p, value); params[key] = value;
    }
    if (!model.params.some(p => p.name === 'On') && !block.enabled) throw new Error(`${model.module} ne possède pas de bypass qualifié.`);
    if (model.params.some(p => p.name === 'On')) params.On = block.enabled;
    const result: {module: string; why: string; params: Record<string, Setting>; files?: Record<string, string>} =
      { module: model.module, why: block.name, params };
    if (block.resourceId) {
      const resource = resources.find(r => r.id === block.resourceId);
      if (!resource || resource.kind === 'unknown') throw new Error('Ressource NAM/IR inconnue.');
      const bindings = resource.bindings.filter(b => b.target === 'headrush' && b.confirmed);
      const file = bindings.length === 1 ? bindings[0].fileName : undefined;
      if (!file || file.includes('..') || file.includes('\\') || file.startsWith('/') || !file.includes('/')) {
        throw new Error('Déclarer le chemin complet confirmé dans la bibliothèque HeadRush, par exemple Neural Amp Modeler/User/ampli.nam.');
      }
      const selector = model.params.find(p => p.file_type === (resource.kind === 'nam' ? 9 : 2) && !p.name.endsWith('2'));
      if (!selector) throw new Error(`${model.module} ne possède pas de sélecteur ${resource.kind.toUpperCase()} qualifié.`);
      if (!file.startsWith(`${selector.start_path}/`)) throw new Error('Le chemin déclaré ne correspond pas à cette bibliothèque HeadRush.');
      result.files = { [selector.name]: file };
    }
    return result;
  });
  return { schemaVersion: 'fretwise.device.binding.v2',
    device: {deviceId: 'headrush-core', appVersion: catalog.appVersion},
    rig: {name: rig.name.startsWith('#FW - ') ? rig.name : `#FW - ${rig.name}`},
    song: {artist: 'RigStudio', title: rig.name},
    tone: {summary: rig.description}, confidence: 'unknown', blocks,
  };
}

export async function exportHeadrushBinding(rig: Rig, resources: ToneResource[] = []): Promise<DeviceExport> {
  const binding = headrushBinding(rig, resources);
  let validation = 'Validation de placement, firmware et fichiers requise dans le Studio FretWise.';
  // This endpoint's save:false path only parses and plans, no library or hardware write.
  let response: Response | undefined;
  try {
    response = await fetch('http://127.0.0.1:8765/api/devices/headrush/ingest', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({response: binding, artist: 'RigStudio', title: rig.name, save: false}),
    });
  } catch { /* Offline export remains available; validation is explicitly pending. */ }
  if (response) {
    const body=await readBoundedStudioJson(response);
    if (!response.ok) {
      throw new Error(`Binding HeadRush refusé par le Studio : ${String(body.detail ?? response.status).slice(0, 1800)}`);
    }
    if(!body.binding || typeof body.binding!=='object' || body.saved!==null) throw new Error('Réponse de validation inattendue du Studio HeadRush.');
    validation = 'Binding validé par le Studio FretWise local, sans enregistrement ni écriture appareil.';
  }
  return { data: Buffer.from(JSON.stringify(binding, null, 2)),
    fileName: `${rig.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 70) || 'rig'}-headrush.binding.json`,
    message: `${validation} Importer le JSON dans Studio HeadRush, puis utiliser aperçu/application explicite.` };
}

interface PreviewRecord {
  fingerprint: string; token: string; artist: string; title: string; expiresAt: number;
  host: string; deviceName: string; firmware: string; loadedRig: string;
}
const pending = new Map<string, PreviewRecord>();
const fingerprint = (rig: Rig, resources: ToneResource[]) => createHash('sha256')
  .update(JSON.stringify({rig, resources: resources.filter(resource => rig.blocks.some(block => block.resourceId === resource.id))})).digest('hex');
export interface HeadRushPreview { previewId: string; expiresAt: string; preview: Record<string, unknown> }

async function studioRequest(path: 'push'|'ingest'|'status', body?: object): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:8765/api/devices/headrush/${path}`, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(body && path === 'push' && 'apply' in body ? 120000 : 12000),
    ...(body ? {headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {}),
  });
  const result=await readBoundedStudioJson(response);
  if (!response.ok) throw new Error(`Studio HeadRush (${response.status}) : ${JSON.stringify(result.detail ?? result.code ?? 'requête refusée').slice(0, 1800)}`);
  return result;
}

/** Explicit UI preview. Stages a uniquely keyed local binding; never writes the instrument. */
export async function previewHeadrush(rig: Rig, resources: ToneResource[] = []): Promise<HeadRushPreview> {
  const binding = headrushBinding(rig, resources);
  const artist = 'RigStudioApp', title = `${rig.id}-${rig.name}`;
  for (const [key, value] of pending) if (value.expiresAt < Date.now()) pending.delete(key);
  await studioRequest('ingest', {response:binding, artist, title, save:true});
  const preview = await studioRequest('push', {artist, title});
  const device = preview.device as Record<string, unknown> | undefined;
  if (preview.applicable !== true || typeof preview.token !== 'string' || !device || device.reachable !== true ||
      device.catalogCompatible !== true || device.firmwareMatches !== true) {
    throw new Error(`Aperçu HeadRush non applicable : ${JSON.stringify(preview.errors ?? device?.compatibilityErrors ?? 'appareil inaccessible').slice(0, 1200)}`);
  }
  const previewId = randomUUID(), expiresAt = Date.now() + 5 * 60 * 1000;
  pending.set(previewId, {fingerprint:fingerprint(rig,resources), token:preview.token, artist, title, expiresAt,
    host:String(preview.host), deviceName:String(device.deviceName), firmware:String(device.appVersion), loadedRig:String(device.loadedRig)});
  const {token: _token, ...publicPreview} = preview;
  return {previewId, expiresAt:new Date(expiresAt).toISOString(), preview:publicPreview};
}

/** User-confirmed application only. Tokens are single-use, including an uncertain network result. */
export async function applyHeadrush(rig: Rig, resources: ToneResource[], options: {previewId: string; confirm: boolean}): Promise<Record<string, unknown>> {
  if (options.confirm !== true) throw new Error('Confirmation explicite requise pour écrire sur le HeadRush.');
  const record = pending.get(options.previewId);
  if (!record || record.expiresAt < Date.now()) throw new Error('Aperçu absent ou expiré. Refaire l’aperçu.');
  if (record.fingerprint !== fingerprint(rig,resources)) throw new Error('Rig ou ressources modifiés depuis l’aperçu. Refaire l’aperçu.');
  pending.delete(options.previewId);
  const status = await studioRequest('status');
  if (status.reachable !== true || status.writeEnabled !== true || status.catalogCompatible !== true ||
      status.firmwareMatches !== true || status.loadedDirty !== false || status.saveDialogOpen !== false ||
      status.host !== record.host || status.deviceName !== record.deviceName || status.appVersion !== record.firmware || status.loadedRig !== record.loadedRig) {
    throw new Error('État HeadRush changé ou écriture indisponible. Vérifier l’appareil puis refaire l’aperçu.');
  }
  try {
    const result=await studioRequest('push', {artist:record.artist, title:record.title, apply:true, confirm:true, token:record.token});
    if(result.ok!==true || (Array.isArray(result.mismatches)&&result.mismatches.length>0) ||
        !['create','update','unchanged','program_change'].includes(String(result.mode)) ||
        (['create','update'].includes(String(result.mode))&&result.saved!==true)) {
      throw new Error(`La relecture ou la sauvegarde du rig n’est pas confirmée : ${JSON.stringify(result.mismatches??result.notes??result.mode).slice(0,1200)}`);
    }
    const message=result.mode==='unchanged'
      ? `Rig HeadRush déjà conforme : ${String(result.rigName??rig.name)}.`
      : result.mode==='program_change'
        ? `Affectation du programme HeadRush mise à jour : ${String(result.rigName??rig.name)}.`
        : `Rig HeadRush enregistré et contrôlé : ${String(result.rigName??rig.name)} (${Number(result.verified??0)} relectures conformes).`;
    return {...result,message};
  } catch(error) {
    throw new Error(`Résultat d’écriture HeadRush non confirmé. Vérifier l’appareil avant toute nouvelle tentative. ${error instanceof Error ? error.message : 'Erreur réseau'}`);
  }
}
