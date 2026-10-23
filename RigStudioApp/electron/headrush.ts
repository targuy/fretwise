/** Native HeadRush bindings compatible with FretWise's existing preview/apply workflow. */
import catalog from './headrush-catalog.json';
import { createHash, randomUUID } from 'node:crypto';
import type { Rig, Equipment, Parameter, ToneResource, Setting } from '../src/domain.js';
import type { DeviceExport } from './devices.js';
import { headrushConnection, requestHeadrush } from './headrush-runtime.js';
import { headrushRigName } from '../src/headrush-name.js';
import { assertResourceChain } from '../src/resource-policy.js';

interface Param {
  name: string; type: string; minimum?: number; maximum?: number; default?: Setting;
  options?: string[]; grid?: number; unit_format?: string; normalize_algo?: number;
  file_type?: number; start_path?: string;
}
interface Model { module: string; category: string; params: Param[]; order: string[]; labels: string[] }
const models = catalog.blocks as Model[];
const id = (module: string) => `headrush:${module}`;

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
    description: `Bloc natif observé sur Core ${catalog.appVersion}. Valeurs affichées par le fabricant. Placement validé par le moteur embarqué de RigStudio ; état du Core vérifié avant transfert direct.`,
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

export interface HeadRushOmittedBlock { id: string; equipmentId: string; name: string; reason: string }
interface HeadRushPreparation { binding: object; warnings: string[]; omittedBlocks: HeadRushOmittedBlock[] }

/** Exact catalogue identities only. Pitch effects and similarly named blocks are never omitted. */
function omittedReference(block: Rig['blocks'][number]): string | undefined {
  if (block.equipmentId === 'boss-tu3' && !block.resourceId) {
    return 'Accordeur BOSS TU-3 absent de la chaîne native HeadRush. Utiliser séparément l’accordeur du Core ; les réglages de cette référence ne sont pas transférés.';
  }
  return undefined;
}

/** Keep omissions visible in both the user preview and the exported recipe itself. */
export function prepareHeadrushBinding(rig: Rig, resources: ToneResource[] = []): HeadRushPreparation {
  assertResourceChain(rig,resources,headrushEquipment());
  const omittedBlocks = rig.blocks.flatMap(block => {
    const reason = omittedReference(block);
    return reason ? [{id:block.id, equipmentId:block.equipmentId, name:block.name, reason}] : [];
  });
  const included = rig.blocks.filter(block => !omittedReference(block));
  if (!included.length) throw new Error('HeadRush : aucun bloc sonore à exporter après omission des accessoires. Ajouter un bloc natif ou adapter ce rig pour HeadRush.');
  if (included.length > 14) throw new Error('HeadRush : une chaîne contient 1 à 14 blocs sonores.');
  const unsupported = included.filter(block => !models.some(model => id(model.module) === block.equipmentId));
  if (unsupported.length) {
    throw new Error(`Correspondance HeadRush non définie pour ${unsupported.map(block => `« ${block.name} » (${block.equipmentId})`).join(', ')}. ` +
      'Adapter ce rig pour HeadRush avec l’IA, remplacer ces éléments par des blocs natifs, ou les exclure explicitement de cet export. Aucun effet sonore n’est supprimé automatiquement.');
  }
  const warnings = omittedBlocks.map(block => `« ${block.name} » omis de cet export. ${block.reason}`);
  const seen = new Set<string>();
  const blocks = included.map(block => {
    const model = models.find(m => id(m.module) === block.equipmentId)!;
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
  const binding = { schemaVersion: 'fretwise.device.binding.v2',
    device: {deviceId: 'headrush-core', appVersion: catalog.appVersion},
    rig: {name: headrushRigName(rig.name)},
    song: {artist: 'RigStudio', title: rig.name},
    tone: {summary: [rig.description, warnings.length ? 'Éléments non transférés :\n' + warnings.join('\n') : ''].filter(Boolean).join('\n\n')},
    confidence: 'unknown', blocks,
  };
  return {binding, warnings, omittedBlocks};
}

/** Produce a binding, not a .rig binary. The embedded engine checks placement and device state. */
export function headrushBinding(rig: Rig, resources: ToneResource[] = []): object {
  return prepareHeadrushBinding(rig, resources).binding;
}

export async function exportHeadrushBinding(rig: Rig, resources: ToneResource[] = []): Promise<DeviceExport> {
  const {binding, warnings} = prepareHeadrushBinding(rig, resources);
  // Validation is local to the bundled engine: neither network request nor instrument write.
  const validation = await requestHeadrush('validate', { binding });
  if (validation.applicable !== true && validation.exportable !== true) throw new Error(`Binding HeadRush non applicable : ${JSON.stringify(validation.errors ?? 'validation incomplète').slice(0, 1800)}`);
  return { data: Buffer.from(JSON.stringify(binding, null, 2)),
    fileName: `${rig.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 70) || 'rig'}-headrush.binding.json`,
    message: 'Binding HeadRush validé hors ligne par le moteur embarqué. ' +
      (validation.inventoryRequired === true ? 'Présence des NAM/IR non vérifiée : elle sera contrôlée sur le Core pendant l’aperçu. ' : '') +
      'Le transfert direct au Core exige ensuite un aperçu et votre confirmation dans RigStudio.' +
      (warnings.length ? '\n\n' + warnings.join('\n') : '') };
}

interface PreviewRecord {
  fingerprint: string; workerPreviewId: string; expiresAt: number; connectionKey: string;
  host: string; deviceName: string; firmware: string; loadedRig: string; loadedId?: string;
}
const pending = new Map<string, PreviewRecord>();
let writeInFlight = false;
let previewEpoch = 0;
const connectionKey = () => JSON.stringify(headrushConnection());
const fingerprint = (rig: Rig, resources: ToneResource[]) => createHash('sha256')
  .update(JSON.stringify({rig, resources: resources.filter(resource => rig.blocks.some(block => block.resourceId === resource.id))})).digest('hex');
export interface HeadRushPreview { previewId: string; expiresAt: string; preview: Record<string, unknown> }

/** Connection changes and explicit recovery invalidate all main-process capabilities. */
export function invalidateHeadrushPreviews(): void { pending.clear(); previewEpoch++; }
export function isHeadrushWriting(): boolean { return writeInFlight; }

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Reads the Core and prepares an isolated embedded-engine plan, without a hardware write. */
export async function previewHeadrush(rig: Rig, resources: ToneResource[] = []): Promise<HeadRushPreview> {
  if (writeInFlight) throw new Error('Un envoi HeadRush est déjà en cours.');
  const {binding, warnings, omittedBlocks} = prepareHeadrushBinding(rig, resources);
  const config = connectionKey();
  const epoch = previewEpoch;
  for (const [key, value] of pending) if (value.expiresAt < Date.now()) pending.delete(key);
  const response = await requestHeadrush('preview', { binding, rigId: rig.id });
  if (connectionKey() !== config || epoch !== previewEpoch) throw new Error('Connexion ou autorisation HeadRush modifiée pendant l’aperçu. Refaire l’aperçu.');
  const preview = response.preview;
  const expiresAt = typeof response.expiresAt === 'string' ? Math.min(Date.parse(response.expiresAt), Date.now() + 5 * 60 * 1000) : NaN;
  if (!object(preview) || typeof response.previewId !== 'string' || !response.previewId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('Réponse d’aperçu invalide du moteur HeadRush.');
  }
  const device = preview.device;
  if (preview.applicable !== true || !object(device) || device.reachable !== true ||
      device.catalogCompatible !== true || device.firmwareMatches !== true ||
      !['create', 'update', 'unchanged', 'program_change'].includes(String(preview.mode)) ||
      typeof preview.host !== 'string' || preview.host !== headrushConnection().host ||
      typeof device.deviceName !== 'string' || !device.deviceName || typeof device.appVersion !== 'string' ||
      typeof device.loadedRig !== 'string') {
    throw new Error(`Aperçu HeadRush non applicable : ${JSON.stringify(preview.errors ?? 'identité, compatibilité ou état incomplet').slice(0, 1200)}`);
  }
  const previewId = randomUUID();
  pending.set(previewId, {fingerprint:fingerprint(rig,resources), workerPreviewId:response.previewId, expiresAt, connectionKey:config,
    host:preview.host, deviceName:device.deviceName, firmware:device.appVersion, loadedRig:device.loadedRig,
    loadedId:typeof device.loadedId === 'string' ? device.loadedId : undefined});
  const {token: _token, previewId: _workerId, ...publicPreview} = preview;
  return {previewId, expiresAt:new Date(expiresAt).toISOString(), preview:{...publicPreview,
    warnings:[...(Array.isArray(publicPreview.warnings) ? publicPreview.warnings.filter(value => typeof value === 'string') : []), ...warnings],
    omittedBlocks}};
}

/** User-confirmed application only. Tokens are single-use, including an uncertain network result. */
export async function applyHeadrush(rig: Rig, resources: ToneResource[], options: {previewId: string; confirm: boolean}): Promise<Record<string, unknown>> {
  if (options.confirm !== true) throw new Error('Confirmation explicite requise pour écrire sur le HeadRush.');
  if (writeInFlight) throw new Error('Un envoi HeadRush est déjà en cours.');
  const record = pending.get(options.previewId);
  if (!record || record.expiresAt < Date.now()) throw new Error('Aperçu absent ou expiré. Refaire l’aperçu.');
  pending.delete(options.previewId);
  if (!headrushConnection().allowWrite) throw new Error('Écriture HeadRush désactivée dans la connexion.');
  if (record.connectionKey !== connectionKey()) throw new Error('Connexion HeadRush modifiée depuis l’aperçu.');
  if (record.fingerprint !== fingerprint(rig,resources)) throw new Error('Rig ou ressources modifiés depuis l’aperçu. Refaire l’aperçu.');
  const binding = headrushBinding(rig, resources);
  writeInFlight = true;
  try {
    const status = await requestHeadrush('status');
    if (record.connectionKey !== connectionKey() || status.reachable !== true || status.writeEnabled !== true || status.catalogCompatible !== true ||
        status.firmwareMatches !== true || status.loadedDirty !== false || status.saveDialogOpen !== false || status.uncertainWrite !== false ||
        status.host !== record.host || status.deviceName !== record.deviceName || status.appVersion !== record.firmware || status.loadedRig !== record.loadedRig ||
        (record.loadedId !== undefined && status.loadedId !== record.loadedId)) {
      throw new Error('État HeadRush changé ou écriture indisponible. Vérifier l’appareil puis refaire l’aperçu.');
    }
    try {
      const result = await requestHeadrush('apply', {binding, rigId:rig.id, previewId:record.workerPreviewId, confirm:true});
      if(result.ok!==true || !Array.isArray(result.mismatches) || result.mismatches.length>0 ||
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
      throw new Error(`Résultat d’écriture HeadRush non confirmé. Vérifier l’appareil avant toute nouvelle tentative. ${error instanceof Error ? error.message : 'Erreur du moteur'}`);
    }
  } finally { writeInFlight = false; }
}
