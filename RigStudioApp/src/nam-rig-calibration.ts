/** Conservative NAM gain policy. No file mutation, audio measurement or device writes. */
import type { Block, Equipment, NamRigCalibrationApplication, Parameter, Rig, Setting, ToneResource } from './domain';
import type { NamCalibration, NamCalibrationField } from './nam-calibration-domain';
import { equipmentResourceKind } from './resource-policy';

export interface NamRigCalibrationRow {
  blockId: string; blockName: string; resourceId?: string;
  status: 'applied' | 'unchanged' | 'manual-preserved' | 'unsupported' | 'missing-evidence' | 'conflict' | 'source-changed';
  changes: Record<string, { before: Setting; after: Setting }>; warnings: string[];
}
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function isHeadRushNamCalibrationPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500 || !/^Neural Amp Modeler\/(?:User|Tone 3000)\/.+\.nam$/i.test(value) || /[\\:\x00-\x1f\x7f]/.test(value)) return false;
  return value.split('/').every(part => !!part && part !== '.' && part !== '..' && part.trim() === part);
}
/** This is a source identity, deliberately not a claimed file-content SHA-256. */
export function headRushNativeCalibrationFingerprint(resourceId: string, path: string): string {
  return `headrush-native:v1:${resourceId}:${path}`;
}
function calibration(resource: ToneResource): NamCalibration | undefined {
  const value = record(resource.metadata.namCalibration);
  if (!value || value.schema !== 1 || !['documented', 'incomplete', 'conflict', 'unknown'].includes(String(value.status)) || !hash(value.fingerprint) || !record(value.values) || !Array.isArray(value.evidence)) return undefined;
  return value as unknown as NamCalibration;
}
function declared(cal: NamCalibration, field: NamCalibrationField, source: 'binary' | 'trim'): number | undefined {
  const value = cal.values[field]; if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const unit = field.endsWith('Dbu') ? 'dBu' : 'dB';
  const metadataKey: Record<NamCalibrationField, string> = { inputLevelDbu: 'input_level_dbu', outputLevelDbu: 'output_level_dbu',
    loudnessDb: 'loudness', inputGainDb: 'input_gain_db', outputGainDb: 'output_gain_db' };
  // NAM Core reads levels from the returned root DSP; child metadata does not inherit upward.
  const effectiveSource = (entry: NamCalibration['evidence'][number]): boolean =>
    entry.source === 'nam-metadata' ? entry.path === `$.metadata.${metadataKey[field]}`
      : source === 'trim' && (entry.source === 'nam-description' ? entry.path === '$.metadata.description' : entry.source === 'tone3000-description');
  const evidence = cal.evidence.find(entry => entry && entry.scope === 'file' && entry.field === field && entry.value === value && entry.unit === unit &&
    typeof entry.reference === 'string' && !!entry.reference.trim() && effectiveSource(entry));
  return evidence ? value : undefined;
}
function parameter(model: Equipment, key: string): Parameter | undefined { return model.parameters.find(item => item.key === key); }
function dbControl(model: Equipment, key: string, value: number): boolean {
  const control = parameter(model, key);
  if (!control || typeof control.default !== 'number' || !/(?:^|\s)dB$/.test(control.unit ?? '') ||
    typeof control.min !== 'number' || typeof control.max !== 'number' || value < control.min || value > control.max) return false;
  return control.step === undefined || control.step <= 0 || Math.abs((value - control.min) / control.step - Math.round((value - control.min) / control.step)) < 1e-6;
}
function currentMode(block: Block, model: Equipment): 'raw' | 'normalized' | 'unknown' {
  if (model.id === 'headrush:Neural Amp Modeler') {
    const control = parameter(model, 'OutputMode');
    return control?.options?.includes('Raw') && block.settings.OutputMode === 'Raw' ? 'raw'
      : ['Calibrated', 'Normalize'].includes(String(block.settings.OutputMode)) ? 'normalized' : 'unknown';
  }
  const control = parameter(model, 'normalize');
  return typeof control?.default === 'boolean' && typeof block.settings.normalize === 'boolean' ? block.settings.normalize ? 'normalized' : 'raw' : 'unknown';
}

/** Clone the design and change only neutral, explicitly supported controls with traceable evidence. */
export function applyNamRigCalibration(rig: Rig, resources: ToneResource[], equipment: Equipment[]): { rig: Rig; changed: boolean; rows: NamRigCalibrationRow[] } {
  const result = structuredClone(rig), rows: NamRigCalibrationRow[] = []; let changed = false;
  const activeNamCount = rig.blocks.filter(block => block.enabled && equipmentResourceKind({ id: block.equipmentId }) === 'nam').length;
  for (const block of result.blocks) {
    if (equipmentResourceKind({ id: block.equipmentId }) !== 'nam') continue;
    const row: NamRigCalibrationRow = { blockId: block.id, blockName: block.name, ...(block.resourceId ? { resourceId: block.resourceId } : {}), status: 'unchanged', changes: {}, warnings: [] };
    rows.push(row);
    if (!block.enabled) { row.warnings.push('Bloc NAM désactivé : réglages conservés.'); continue; }
    const model = equipment.find(item => item.id === block.equipmentId), resource = resources.find(item => item.id === block.resourceId);
    if (!model || !resource || resource.kind !== 'nam') { row.status = 'missing-evidence'; row.warnings.push('Ressource NAM exacte absente : aucun réglage modifié.'); continue; }
    const cal = calibration(resource);
    if (cal?.status === 'conflict') { row.status = 'conflict'; row.warnings.push('Sources de calibration contradictoires : réglages conservés.'); continue; }
    const native = model.id === 'headrush:Neural Amp Modeler';
    const nativeBinding = resource.bindings.filter(binding => binding.target === 'headrush' && binding.confirmed);
    const sourcePath = !resource.localFile && nativeBinding.length === 1 && isHeadRushNamCalibrationPath(nativeBinding[0].fileName) ? nativeBinding[0].fileName : undefined;
    const boundFile = !!resource.localFile && hash(resource.localFile.sha256) && !!cal && cal.sha256 === resource.localFile.sha256;
    const delegated = native && !!sourcePath;
    if (!boundFile && !delegated) { row.status = 'missing-evidence'; row.warnings.push('Calibration non liée au fichier NAM exact : réglages conservés.'); continue; }
    const fingerprint = delegated ? headRushNativeCalibrationFingerprint(resource.id, sourcePath!) : cal!.fingerprint;
    const prior = block.namCalibration;
    if (prior) {
      if (prior.resourceId !== resource.id || prior.fingerprint !== fingerprint || prior.sha256 !== (boundFile ? resource.localFile!.sha256 : undefined) || prior.sourcePath !== sourcePath) {
        row.status = 'source-changed'; row.warnings.push('Source NAM modifiée depuis la calibration : vérification manuelle requise.');
      } else if (Object.entries(prior.applied).some(([key, value]) => block.settings[key] !== value)) {
        row.status = 'manual-preserved'; row.warnings.push('Réglages modifiés après calibration : choix manuels conservés.');
      }
      continue;
    }
    if (model.id.startsWith('valeton:')) { row.status = 'unsupported'; row.warnings.push('GP-150 : aucune conversion de gain dB vers les valeurs natives n’est qualifiée.'); continue; }
    if (model.id === 'headrush:Neural Amp Modeler 2' || native && (block.settings.Doubling !== false || activeNamCount !== 1)) {
      row.status = 'unsupported'; row.warnings.push('Doublage ou chaînage NAM non qualifié : réglages conservés.'); continue;
    }
    const set = (key: string, value: Setting) => { if (block.settings[key] !== value) row.changes[key] = { before: block.settings[key], after: value }; };
    const nativeInput = native && (delegated || !!cal && ['documented', 'incomplete'].includes(cal.status) && declared(cal, 'inputLevelDbu', 'binary') !== undefined);
    let nativeCalibrationActive = native && block.settings.CalibrateInput === true;
    if (nativeInput) {
      if (typeof parameter(model, 'CalibrateInput')?.default !== 'boolean' || typeof block.settings.CalibrateInput !== 'boolean' || !dbControl(model, 'Input', 0) || typeof block.settings.Input !== 'number') {
        row.status = 'unsupported'; row.warnings.push('Contrôles natifs de calibration absents ou opaques : réglages conservés.');
      } else if (block.settings.Input !== 0) {
        row.status = 'manual-preserved'; row.warnings.push('Gain d’entrée non nul : choix manuel conservé.');
      } else if (!nativeCalibrationActive) {
        set('CalibrateInput', true); nativeCalibrationActive = true;
        if (delegated) row.warnings.push('Calibration déléguée au HeadRush ; sans métadonnées dans le fichier, ce réglage reste sans effet.');
      }
    }
    if (cal && boundFile && ['documented', 'incomplete'].includes(cal.status)) {
      const tone = model.id === 'tone3000:nam';
      const master = result.blocks.find(item => item.equipmentId === 'tone3000:master');
      const toneCalibrationKnownOff = !tone || master?.settings.calibrateInput === false && equipment.find(item => item.id === 'tone3000:master')?.parameters.some(item => item.key === 'calibrateInput' && typeof item.default === 'boolean');
      const calibrationOff = native ? block.settings.CalibrateInput === false && !nativeCalibrationActive : model.id === 'nam-player' || toneCalibrationKnownOff;
      for (const [field, key] of [['inputGainDb', native ? 'Input' : 'inputGain'], ['outputGainDb', native ? 'Output' : 'outputGain']] as const) {
        const value = declared(cal, field, 'trim'); if (value === undefined) continue;
        if (!calibrationOff || !toneCalibrationKnownOff || field === 'outputGainDb' && currentMode(block, model) !== 'raw') {
          row.warnings.push('Calibration ou normalisation active ou inconnue : trim auteur non appliqué.'); continue;
        }
        if (!dbControl(model, key, value) || !Object.hasOwn(block.settings, key)) { row.warnings.push('Contrôle de gain dB absent ou valeur auteur hors plage : aucun trim appliqué.'); continue; }
        if (block.settings[key] !== 0) { row.status = 'manual-preserved'; row.warnings.push('Gain non nul : choix manuel conservé.'); continue; }
        set(key, value);
      }
    }
    if (Object.keys(row.changes).length) {
      const settingsBefore: Record<string, Setting> = {}, applied: Record<string, Setting> = {};
      for (const [key, change] of Object.entries(row.changes)) { settingsBefore[key] = change.before; applied[key] = change.after; block.settings[key] = change.after; }
      const trace: NamRigCalibrationApplication = { schema: 1, fingerprint, resourceId: resource.id,
        ...(boundFile ? { sha256: resource.localFile!.sha256 } : {}), ...(sourcePath ? { sourcePath } : {}), settingsBefore, applied };
      block.namCalibration = trace; row.status = 'applied'; changed = true;
    } else if (row.status === 'unchanged' && !row.warnings.length && !nativeCalibrationActive) {
      row.status = 'missing-evidence'; row.warnings.push('Aucune correction de gain explicitement documentée pour cette cible.');
    }
  }
  for (const row of rows) row.warnings = [...new Set(row.warnings)];
  return { rig: result, changed, rows };
}
