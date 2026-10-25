/** Native HeadRush bindings compatible with FretWise's existing preview/apply workflow. */
import catalog from './headrush-catalog.json';
import { createHash, randomUUID } from 'node:crypto';
import type { Rig, Equipment, Parameter, ToneResource, Setting } from '../src/domain.js';
import type { DeviceExport } from './devices.js';
import { headrushConnection, requestHeadrush } from './headrush-runtime.js';
import { headrushRigName } from '../src/headrush-name.js';
import { HEADRUSH_ORDER_ERROR, headrushOrderedPlacements } from '../src/headrush-preview.js';
import { assertAdaptationVariant, assertResourceChain } from '../src/resource-policy.js';
import { HEADRUSH_EFFECT_DESCRIPTIONS, HEADRUSH_FAMILY_DESCRIPTIONS, HEADRUSH_MAX_BLOCKS, HEADRUSH_UNAVAILABLE_MODELS,
  headrushModelDescriptions, headrushParameterIsVisible, uniqueHeadRushEquipment } from '../src/headrush-models.js';

interface Param {
  name: string; type: string; minimum?: number; maximum?: number; default?: Setting;
  options?: string[]; grid?: number; unit_format?: string; normalize_algo?: number;
  file_type?: number; start_path?: string;
}
interface Model { module: string; category: string; params: Param[]; order: string[]; labels: string[] }
const models = catalog.blocks as Model[];
const id = (module: string) => `headrush:${module}`;

export interface HeadRushParameterIssue { equipmentId:string; location:string; unknownKeys:string[]; allowedKeys:string[];
  invalidValues?:Array<{key:string;expectedType:string;min?:number;max?:number;allowedValues?:string[]}> }
/** Provider mistakes are never rewritten into a different sound by the adapter. */
export class HeadRushParameterKeysError extends Error {
  constructor(readonly issues:HeadRushParameterIssue[]) {
    super(issues.map(issue=>`${issue.equipmentId}: réglages inconnus ${issue.unknownKeys.join(', ')} (${issue.location}). Réglages autorisés : ${issue.allowedKeys.join(', ')}.${issue.invalidValues?.length?' Valeurs invalides : '+issue.invalidValues.map(value=>value.key+' ('+value.expectedType+')').join(', '):''}`).join('\n'));
    this.name='HeadRushParameterKeysError';
  }
}

/** Check chosen blocks and alternatives before accepting or compiling AI output. */
export function assertGeneratedHeadRushParameterKeys(candidate:Record<string,unknown>,equipment:Equipment[]):void {
  const issues:HeadRushParameterIssue[]=[];
  const check=(value:unknown,location:string)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    const block=value as Record<string,unknown>,model=equipment.find(item=>item.id===block.equipmentId);
    if(!model?.id.startsWith('headrush:')||!block.settings||typeof block.settings!=='object'||Array.isArray(block.settings))return;
    const allowedKeys=model.parameters.map(parameter=>parameter.key),unknownKeys=Object.keys(block.settings).filter(key=>!allowedKeys.includes(key));
    const invalidValues=model.parameters.flatMap(parameter=>{
      if(!Object.hasOwn(block.settings!,parameter.key))return [];
      const value=(block.settings as Record<string,unknown>)[parameter.key];
      const invalid=typeof value!==typeof parameter.default||typeof value==='number'&&(!Number.isFinite(value)||parameter.min!==undefined&&value<parameter.min||parameter.max!==undefined&&value>parameter.max)||typeof value==='string'&&parameter.options&&!parameter.options.includes(value);
      return invalid?[{key:parameter.key,expectedType:typeof parameter.default,min:parameter.min,max:parameter.max,allowedValues:parameter.options}]:[];
    });
    if(unknownKeys.length||invalidValues.length)issues.push({equipmentId:model.id,location,unknownKeys,allowedKeys,...(invalidValues.length?{invalidValues}:{})});
  };
  if(Array.isArray(candidate.blocks))candidate.blocks.forEach((block,index)=>check(block,`blocks[${index}]`));
  if(Array.isArray(candidate.blockDecisions))candidate.blockDecisions.forEach((value,index)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    const alternatives=(value as Record<string,unknown>).alternatives;
    if(Array.isArray(alternatives))alternatives.forEach((item,alternative)=>check(item,`blockDecisions[${index}].alternatives[${alternative}]`));
  });
  if(issues.length)throw new HeadRushParameterKeysError(issues);
}

function exposed(p: Param): boolean {
  return p.name !== 'On' && p.file_type === undefined &&
    (p.minimum === undefined || p.maximum === undefined || p.minimum <= p.maximum ||
      (p.type === 'number' && (p.normalize_algo ?? 0) === 0)) &&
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
  return Math.min(Math.max(min,max), Math.max(Math.min(min,max), Number((min + Math.round((display - min) / step) * step).toFixed(6))));
}

function parameter(p: Param, model: Model): Parameter {
  const observedLabel = model.labels[model.order.indexOf(p.name)] || p.name;
  // Amp labels are a union captured at one Type. Do not present one Type's Gain/Master as universal.
  const variableAmpLabel=model.category==='Amp' && !['Type','Type2','Doubling','DoubleMode'].includes(p.name);
  const label = variableAmpLabel ? p.name : observedLabel;
  const hasDoubling=model.params.some(param=>param.name==='Doubling');
  const secondary=hasDoubling && p.name.endsWith('2') && model.params.some(param=>param.name===p.name.slice(0,-1));
  const identity=['Type','Type2','CabType','CabType2','MicType','MicType2','Mode'].includes(p.name) && !!p.options?.length;
  const metadata:Partial<Parameter>={
    ...(identity || p.name==='Doubling' || p.name==='DoubleMode' ? {required:true} : {}),
    ...(secondary || p.name==='DoubleMode' ? {visibleWhen:{key:'Doubling',values:[true]}} : {}),
    ...(variableAmpLabel ? {description:'Contrôle natif partagé entre modèles. Son libellé et son effet peuvent varier selon le modèle sélectionné ; aucun masquage par modèle non documenté n’est appliqué.'} : {}),
  };
  if (p.type === 'boolean') return { key: p.name, label, default: defaultDisplay(p), ...metadata,
    ...(p.options?.length===2 ? {booleanLabels:[p.options[0],p.options[1]] as [string,string]} : {}) };
  if (p.options?.length) return { key: p.name, label, default: defaultDisplay(p), options: p.options, ...metadata };
  return { key: p.name, label,
    min:p.minimum!==undefined && p.maximum!==undefined ? Math.min(p.minimum,p.maximum) : p.minimum,
    max:p.minimum!==undefined && p.maximum!==undefined ? Math.max(p.minimum,p.maximum) : p.maximum,
    step: p.type === 'integer' ? 1 : p.grid ? Number(p.grid.toPrecision(6)) : 0.01,
    default: defaultDisplay(p), unit: p.unit_format?.replace(/%\.\d+f/g, '').replace('%%', '%').trim(), ...metadata };
}

export function headrushEquipment(): Equipment[] {
  return models.map(model => {
    const parameters=model.params.filter(exposed).map(p=>parameter(p,model));
    const fileSelectors=model.params.filter(p=>p.file_type!==undefined&&p.start_path)
      .map(p=>({key:p.name,label:model.labels[model.order.indexOf(p.name)]||p.name,
        root:p.start_path!,fileType:p.file_type!}));
    // Identity first, then native display order; opaque parameters remain excluded.
    parameters.sort((a,b)=>Number(Boolean(b.required))-Number(Boolean(a.required)) ||
      (model.order.indexOf(a.key)<0 ? 999 : model.order.indexOf(a.key))-(model.order.indexOf(b.key)<0 ? 999 : model.order.indexOf(b.key)));
    return {
    id: id(model.module), name: `HeadRush ${model.module}`, manufacturer: 'HeadRush',
    category: `HeadRush ${model.category}`, targets: ['headrush'],
    description: HEADRUSH_EFFECT_DESCRIPTIONS[model.module.replace(/ 2$/,'')] ?? HEADRUSH_FAMILY_DESCRIPTIONS[model.category] ?? 'Bloc natif HeadRush : fonction musicale non qualifiée.',
    parameters, modelDescriptions:headrushModelDescriptions(model.module,parameters),
    ...(fileSelectors.length?{fileSelectors}:{}),
  }; });
}

/** Models without qualified file bindings stay visible for inspection, never offered as working AI output. */
export function headrushGenerationEquipment(): Equipment[] {
  const excluded=new Set(HEADRUSH_UNAVAILABLE_MODELS.map(model=>id(model.module)));
  return uniqueHeadRushEquipment(headrushEquipment()).filter(model=>!excluded.has(model.id));
}

/** Names such as “Marshall” or an old PresetName are not native model selections. */
export function assertHeadRushModelSelections(rig:Pick<Rig,'blocks'>, equipment:Equipment[]=headrushEquipment()):void {
  for(const block of rig.blocks) {
    const model=models.find(model=>id(model.module)===block.equipmentId);
    if(!model) continue; // The binding compiler separately rejects unsupported references.
    const canonical=model.params.filter(exposed).map(p=>parameter(p,model));
    const missing=canonical.filter(p=>p.required && headrushParameterIsVisible(p,block.settings) && !Object.hasOwn(block.settings,p.key));
    if(missing.length) throw new Error(`HeadRush : choisir explicitement ${missing.map(p=>p.key).join(', ')} pour « ${block.name} ». Le nom du bloc ne sélectionne pas son modèle ; aucune valeur héritée du Core n’est utilisée à sa place.`);
    for(const p of canonical.filter(p=>p.required && headrushParameterIsVisible(p,block.settings))) {
      validateSetting(model.params.find(param=>param.name===p.key)!,block.settings[p.key]);
    }
    const files=model.params.filter(p=>p.file_type!==undefined);
    if(files.length) {
      if(files.some(p=>![2,9].includes(p.file_type!))) throw new Error(`HeadRush : le fichier du module ${model.module} ne possède pas de liaison qualifiée dans RigStudio. Choisir un modèle interne ou un lecteur NAM/IR pris en charge.`);
      if(!block.resourceId) throw new Error(`HeadRush : sélectionner une ressource NAM/IR installée pour « ${block.name} ». Aucun fichier conservé dans le Core n’est choisi implicitement.`);
      if(block.settings.Doubling===true) throw new Error('HeadRush : le doublage de fichiers NAM/IR exige deux ressources distinctes ; seule la liaison simple est actuellement qualifiée. Choisir Single.');
    }
    // Equipment is accepted for callers using the canonical catalogue; it cannot weaken requirements.
    if(equipment.length && !equipment.some(item=>item.id===block.equipmentId)) throw new Error(`Équipement HeadRush absent du catalogue fourni : ${block.equipmentId}.`);
  }
}

function validateSetting(p: Param, value: Setting): void {
  if (!exposed(p)) throw new Error(`Paramètre HeadRush non éditable : ${p.name}.`);
  if (p.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${p.name} exige un booléen.`);
  } else if (p.options?.length) {
    if (typeof value !== 'string' || !p.options.includes(value)) throw new Error(`Choix HeadRush inconnu : ${p.name}.`);
  } else if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < Math.min(p.minimum ?? 0,p.maximum ?? 1) || value > Math.max(p.minimum ?? 0,p.maximum ?? 1) || (p.type === 'integer' && !Number.isInteger(value))) {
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
export function prepareHeadrushBinding(rig: Rig, resources: ToneResource[] = [], exportName?:string): HeadRushPreparation {
  assertAdaptationVariant(rig,rig.adaptation?.variant,resources,headrushEquipment(),'headrush');
  assertResourceChain(rig,resources,headrushEquipment());
  const omittedBlocks = rig.blocks.flatMap(block => {
    const reason = omittedReference(block);
    return reason ? [{id:block.id, equipmentId:block.equipmentId, name:block.name, reason}] : [];
  });
  const included = rig.blocks.filter(block => !omittedReference(block));
  if (!included.length) throw new Error('HeadRush : aucun bloc sonore à exporter après omission des accessoires. Ajouter un bloc natif ou adapter ce rig pour HeadRush.');
  if (included.length > HEADRUSH_MAX_BLOCKS) throw new Error(`HeadRush : une chaîne contient 1 à ${HEADRUSH_MAX_BLOCKS} blocs sonores.`);
  const unsupported = included.filter(block => !models.some(model => id(model.module) === block.equipmentId));
  if (unsupported.length) {
    throw new Error(`Correspondance HeadRush non définie pour ${unsupported.map(block => `« ${block.name} » (${block.equipmentId})`).join(', ')}. ` +
      'Adapter ce rig pour HeadRush avec l’IA, remplacer ces éléments par des blocs natifs, ou les exclure explicitement de cet export. Aucun effet sonore n’est supprimé automatiquement.');
  }
  const warnings = omittedBlocks.map(block => `« ${block.name} » omis de cet export. ${block.reason}`);
  if(included.some(block=>models.find(model=>id(model.module)===block.equipmentId)?.params.some(p=>p.name==='Type'||p.name==='CabType'))) {
    warnings.push('Sur le Core, le nom d’un ancien preset de bloc peut rester affiché après modification. Le modèle réel est celui des sélecteurs Type/CabType vérifiés après transfert ; cette étiquette héritée ne prouve pas le modèle utilisé.');
  }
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
      if (!resource || !['nam','ir'].includes(resource.kind)) throw new Error('Ressource NAM/IR inconnue.');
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
  assertHeadRushModelSelections({blocks:included});
  const binding = { schemaVersion: 'rigstudio.headrush.binding.v1', chainOrder: 'as-listed',
    device: {deviceId: 'headrush-core', appVersion: catalog.appVersion},
    rig: {name: headrushRigName(exportName??rig.name,exportName===undefined?rig.adaptation?.variant:undefined)},
    song: {artist: 'RigStudio', title: rig.name},
    tone: {summary: [rig.description, warnings.length ? 'Éléments non transférés :\n' + warnings.join('\n') : ''].filter(Boolean).join('\n\n')},
    confidence: 'unknown', blocks,
  };
  return {binding, warnings, omittedBlocks};
}

/** Produce a binding, not a .rig binary. The embedded engine checks placement and device state. */
export function headrushBinding(rig: Rig, resources: ToneResource[] = [], exportName?:string): object {
  return prepareHeadrushBinding(rig, resources, exportName).binding;
}

export async function exportHeadrushBinding(rig: Rig, resources: ToneResource[] = [], exportName?:string): Promise<DeviceExport> {
  const {binding, warnings, omittedBlocks} = prepareHeadrushBinding(rig, resources,exportName);
  // Validation is local to the bundled engine: neither network request nor instrument write.
  const validation = await requestHeadrush('validate', { binding });
  if (validation.applicable !== true && validation.exportable !== true) throw new Error(`Binding HeadRush non applicable : ${JSON.stringify(validation.errors ?? 'validation incomplète').slice(0, 1800)}`);
  const omittedIds = new Set(omittedBlocks.map(block => block.id));
  const modules = rig.blocks.filter(block => !omittedIds.has(block.id)).map(block => block.equipmentId.slice('headrush:'.length));
  if (!headrushOrderedPlacements(validation, modules)) throw new Error(HEADRUSH_ORDER_ERROR);
  return { data: Buffer.from(JSON.stringify(binding, null, 2)),
    fileName: `${headrushRigName(exportName??rig.name,exportName===undefined?rig.adaptation?.variant:undefined).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 70) || 'rig'}-headrush.binding.json`,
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
const fingerprint = (rig: Rig, resources: ToneResource[],exportName?:string) => createHash('sha256')
  .update(JSON.stringify({rig,exportName, resources: resources.filter(resource => rig.blocks.some(block => block.resourceId === resource.id))})).digest('hex');
export interface HeadRushPreview { previewId: string; expiresAt: string; preview: Record<string, unknown> }

/** Connection changes and explicit recovery invalidate all main-process capabilities. */
export function invalidateHeadrushPreviews(): void { pending.clear(); previewEpoch++; }
export function isHeadrushWriting(): boolean { return writeInFlight; }

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Reads the Core and prepares an isolated embedded-engine plan, without a hardware write. */
export async function previewHeadrush(rig: Rig, resources: ToneResource[] = [],exportName?:string): Promise<HeadRushPreview> {
  if (writeInFlight) throw new Error('Un envoi HeadRush est déjà en cours.');
  const {binding, warnings, omittedBlocks} = prepareHeadrushBinding(rig, resources,exportName);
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
  const omittedIds = new Set(omittedBlocks.map(block => block.id));
  const modules = rig.blocks.filter(block => !omittedIds.has(block.id)).map(block => block.equipmentId.slice('headrush:'.length));
  if (!headrushOrderedPlacements(preview, modules)) {
    invalidateHeadrushPreviews();
    throw new Error(HEADRUSH_ORDER_ERROR);
  }
  const previewId = randomUUID();
  pending.set(previewId, {fingerprint:fingerprint(rig,resources,exportName), workerPreviewId:response.previewId, expiresAt, connectionKey:config,
    host:preview.host, deviceName:device.deviceName, firmware:device.appVersion, loadedRig:device.loadedRig,
    loadedId:typeof device.loadedId === 'string' ? device.loadedId : undefined});
  const {token: _token, previewId: _workerId, ...publicPreview} = preview;
  return {previewId, expiresAt:new Date(expiresAt).toISOString(), preview:{...publicPreview,
    warnings:[...(Array.isArray(publicPreview.warnings) ? publicPreview.warnings.filter(value => typeof value === 'string') : []), ...warnings],
    omittedBlocks}};
}

/** User-confirmed application only. Tokens are single-use, including an uncertain network result. */
export async function applyHeadrush(rig: Rig, resources: ToneResource[], options: {previewId: string; confirm: boolean;exportName?:string}): Promise<Record<string, unknown>> {
  if (options.confirm !== true) throw new Error('Confirmation explicite requise pour écrire sur le HeadRush.');
  if (writeInFlight) throw new Error('Un envoi HeadRush est déjà en cours.');
  const record = pending.get(options.previewId);
  if (!record || record.expiresAt < Date.now()) throw new Error('Aperçu absent ou expiré. Refaire l’aperçu.');
  pending.delete(options.previewId);
  if (!headrushConnection().allowWrite) throw new Error('Écriture HeadRush désactivée dans la connexion.');
  if (record.connectionKey !== connectionKey()) throw new Error('Connexion HeadRush modifiée depuis l’aperçu.');
  if (record.fingerprint !== fingerprint(rig,resources,options.exportName)) throw new Error('Rig ou ressources modifiés depuis l’aperçu. Refaire l’aperçu.');
  const binding = headrushBinding(rig, resources,options.exportName);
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
