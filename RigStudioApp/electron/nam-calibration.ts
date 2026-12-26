/** Bounded, evidence-only extraction. Never changes NAM bytes, rig settings or hardware state. */
import { createHash } from 'node:crypto';
import type { ToneResource } from '../src/domain.js';
import type { NamCalibration, NamCalibrationEvidence, NamCalibrationField } from '../src/nam-calibration-domain.js';
import { canonicalToneUrl } from './tone3000.js';
export type { NamCalibration, NamCalibrationEvidence, NamCalibrationField } from '../src/nam-calibration-domain.js';

const FIELDS: readonly NamCalibrationField[] = ['inputLevelDbu', 'outputLevelDbu', 'loudnessDb', 'inputGainDb', 'outputGainDb'];
const KEYS: ReadonlyArray<readonly [string, NamCalibrationField]> = [['input_level_dbu', 'inputLevelDbu'], ['output_level_dbu', 'outputLevelDbu'],
  ['loudness', 'loudnessDb'], ['input_gain_db', 'inputGainDb'], ['output_gain_db', 'outputGainDb']];
const MAX_BYTES = 64 * 1024 * 1024, MAX_EVIDENCE = 256;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const unit = (field: NamCalibrationField): 'dBu' | 'dB' => field.endsWith('Dbu') ? 'dBu' : 'dB';
const validValue = (value: unknown, field: NamCalibrationField): value is number => typeof value === 'number' && Number.isFinite(value) && value >= (field === 'loudnessDb' ? -200 : -120) && value <= (field === 'loudnessDb' ? 100 : 120);
interface Candidate { evidence: NamCalibrationEvidence; node?: string }
interface Extraction { candidates: Candidate[]; warnings: string[]; blocked: Set<NamCalibrationField>; incomplete: boolean; variantFields: Set<NamCalibrationField> }
const fresh = (): Extraction => ({ candidates: [], warnings: [], blocked: new Set(), incomplete: false, variantFields: new Set() });
function warn(state: Extraction, warning: string): void { if (!state.warnings.includes(warning) && state.warnings.length < 64) state.warnings.push(warning); }
function add(state: Extraction, candidate: Candidate): void {
  if (state.candidates.length >= MAX_EVIDENCE) {
    state.incomplete = true; FIELDS.forEach(field => state.blocked.add(field)); warn(state, 'Trop de déclarations de niveau : vérification manuelle requise.'); return;
  }
  if (!state.candidates.some(item => JSON.stringify(item) === JSON.stringify(candidate))) state.candidates.push(candidate);
}
function finish(state: Extraction, digest?: string): NamCalibration {
  const values: NamCalibration['values'] = {}; let conflict = false;
  for (const field of FIELDS) {
    // NAM Core get_dsp.cpp applies root metadata to the returned container DSP:
    // https://github.com/sdatkinson/NeuralAmpModelerCore/blob/main/NAM/get_dsp.cpp#L232
    // https://github.com/sdatkinson/NeuralAmpModelerCore/blob/main/NAM/container.cpp#L99
    // Child metadata
    // describes variants; even agreement between children does not create a root level.
    const all = state.candidates.filter(item => item.evidence.field === field);
    const candidates = all.filter(item => item.node === '$' || item.evidence.scope === 'package');
    const unique = [...new Set(candidates.map(item => item.evidence.value))];
    if (unique.length > 1) { conflict = true; warn(state, `Déclarations contradictoires pour ${field} : aucune valeur automatique retenue.`); continue; }
    if (!unique.length && (all.length || state.variantFields.has(field))) {
      state.incomplete = true; warn(state, `Métadonnée racine ${field} absente : les niveaux des sous-modèles ne sont pas hérités.`);
    }
    if (unique.length !== 1 || state.blocked.has(field)) continue;
    values[field] = unique[0];
  }
  const base = { schema: 1 as const, ...(digest ? { sha256: digest } : {}),
    status: (conflict ? 'conflict' : state.incomplete || state.blocked.size ? 'incomplete' : Object.keys(values).length ? 'documented' : 'unknown') as NamCalibration['status'],
    values, evidence: state.candidates.map(item => item.evidence), warnings: state.warnings };
  return { ...base, fingerprint: sha(JSON.stringify(base)) };
}

const NUMBER = '[+-]?(?:\\d+(?:[.,]\\d+)?|\\.\\d+)';
const CONNECTOR = '\\s*(?:(?::|=|is|at|to|of|set\\s+to|est|à|de)\\s*)?';
const LABELS: ReadonlyArray<{ field: NamCalibrationField; pattern: string; expected: 'db' | 'dbu' }> = [
  { field: 'inputGainDb', pattern: '(?:input\\s+(?:gain|trim)|gain\\s+(?:d[’\']?\\s*)?(?:entrée|entree))', expected: 'db' },
  { field: 'outputGainDb', pattern: '(?:output\\s+(?:gain|trim)|gain\\s+(?:de\\s+)?sortie)', expected: 'db' },
  { field: 'inputLevelDbu', pattern: '(?:input\\s+(?:level|calibration)(?:\\s+(?:level|reference))?|niveau\\s+(?:d[’\']?\\s*)?(?:entrée|entree))', expected: 'dbu' },
  { field: 'outputLevelDbu', pattern: '(?:output\\s+(?:level|calibration)(?:\\s+(?:level|reference))?|niveau\\s+(?:de\\s+)?sortie)', expected: 'dbu' },
  { field: 'inputLevelDbu', pattern: '(?:(?:all|every)\\s+(?:captures?|models?|profiles?)\\s+(?:(?:are|were)\\s+)?calibrated|toutes?\\s+(?:les\\s+)?(?:captures?|prises?)\\s+(?:sont\\s+)?calibrées?)', expected: 'dbu' },
];
const RANGE = new RegExp(`${NUMBER}\\s*(?:dB(?:u|FS)?)?\\s*(?:[-–—]|\\.\\.|to|à|or|ou|/|~)\\s*${NUMBER}`, 'i');
const MODEL_SCOPE = /\b(?:model|capture|channel|preset|profile|submodel|variant|modèle|modele|canal)(?:\s*#\s*|\s+)(?:[0-9]+|[A-Za-z])\b|\b(?:model|capture|channel|variant)[0-9]+\b|\b(?:clean|crunch|lead)\s*[:=]|\bfor\s+(?!all\b|every\b)[\p{L}\d]/iu;
const NEGATION = /\b(?:not|no|never|without|uncalibrated|none|pas|sans|aucun|jamais|non)\b/i;
const CONDITIONAL = /\b(?:if|when|unless|depending|selon|si|lorsque)\b/i;

function description(state: Extraction, value: unknown, context: Pick<NamCalibrationEvidence, 'source' | 'reference' | 'scope' | 'path'>, node?: string): void {
  if (value == null || value === '') return;
  if (typeof value !== 'string' || value.length > 20000) { state.incomplete = true; warn(state, 'Description de calibration invalide ou trop longue : vérification manuelle requise.'); return; }
  let recognized = false;
  const scopedDescription = MODEL_SCOPE.test(value), negatedDescription = NEGATION.test(value), conditionalDescription = CONDITIONAL.test(value);
  for (const segment of value.split(/\r?\n|(?<=[.!?])\s+/)) {
    const clean = segment.replace(/[*`]/g, '').replace(/\u2212/g, '-');
    const matches: Array<{ field: NamCalibrationField; value: string; units: string; index: number }> = [];
    for (const label of LABELS) {
      const pattern = new RegExp(`\\b${label.pattern}${CONNECTOR}(${NUMBER})\\s*(dBu|dB)\\b`, 'gi');
      let found = false;
      for (const match of clean.matchAll(pattern)) {
        recognized = true; found = true;
        if (match[2].toLowerCase() !== label.expected) { state.incomplete = true; state.blocked.add(label.field); warn(state, `Unité ambiguë pour ${label.field} dans la description : aucune conversion implicite.`); continue; }
        matches.push({ field: label.field, value: match[1], units: match[2], index: match.index ?? 0 });
      }
      if (!found && !(label.field === 'inputLevelDbu' && /\b0\s*dBFS\s*=\s*[+-]?[\d.]+\s*dBu\b/i.test(clean)) && new RegExp(`\\b${label.pattern}\\b`, 'i').test(clean)) {
        recognized = true; state.incomplete = true; state.blocked.add(label.field); warn(state, `Mention ${label.field} sans valeur explicite exploitable : vérification manuelle requise.`);
      }
    }
    for (const match of clean.matchAll(new RegExp(`\\b0\\s*dBFS\\s*(?:=|corresponds\\s+to|correspond\\s+à)\\s*(${NUMBER})\\s*dBu\\b`, 'gi'))) {
      recognized = true;
      if (/\b(?:output|sortie|return)\b/i.test(clean.slice(Math.max(0, (match.index ?? 0) - 50), match.index))) {
        state.incomplete = true; state.blocked.add('inputLevelDbu'); warn(state, 'Référence 0 dBFS ambiguë entre entrée et sortie : vérification manuelle requise.');
      } else matches.push({ field: 'inputLevelDbu', value: match[1], units: 'dBu', index: match.index ?? 0 });
    }
    if (!matches.length) continue;
    const explicitlyGlobal = /\b(?:all|every)\s+(?:captures?|models?|profiles?)\b|\btoutes?\s+(?:les\s+)?(?:captures?|prises?)\b/i.test(clean);
    const valueCount = [...clean.matchAll(new RegExp(`${NUMBER}\\s*(?:dBu|dB)\\b`, 'gi'))].length;
    const unsafe = negatedDescription || conditionalDescription || RANGE.test(clean) || MODEL_SCOPE.test(clean) ||
      scopedDescription && !explicitlyGlobal || valueCount > matches.length;
    for (const match of matches) {
      if (unsafe) { state.incomplete = true; state.blocked.add(match.field); warn(state, `Portée, négation ou plage ambiguë pour ${match.field} : vérification manuelle requise.`); continue; }
      const parsed = Number(match.value.replace(',', '.')), number = parsed === 0 ? 0 : parsed;
      if (!validValue(number, match.field)) { state.incomplete = true; state.blocked.add(match.field); warn(state, `Valeur ${match.field} hors limites : vérification manuelle requise.`); continue; }
      add(state, { node, evidence: { ...context, field: match.field, value: number, unit: unit(match.field),
        excerpt: segment.trim().slice(Math.max(0, match.index - 80), Math.max(0, match.index - 80) + 300) } });
    }
  }
  if (!recognized && /\bdBu?\b|calibrat/i.test(value)) warn(state, 'Mention de niveau non attribuable à une calibration ou à un gain explicite ; aucune valeur déduite.');
}

/** Parse author text only when it is attached to an exact canonical TONE3000 tone URL. */
function toneExtraction(text: string, url: string, fileScoped = false): Extraction {
  const state = fresh(); let canonical: string;
  try { canonical = canonicalToneUrl(url).url; }
  catch { warn(state, 'Source TONE3000 non canonique : description ignorée.'); return state; }
  description(state, text, { source: 'tone3000-description', reference: canonical, scope: fileScoped ? 'file' : 'package' }, fileScoped ? '$' : undefined);
  return state;
}
export function inspectToneCalibration(text: string, url: string): NamCalibration {
  return finish(toneExtraction(text, url));
}

/** Read scalar declarations only; weights and network configuration never leave this function. */
export function inspectNamCalibration(bytes: Uint8Array, author?: { description: string; url: string; fileScoped?: boolean }): NamCalibration {
  if (bytes.byteLength < 2 || bytes.byteLength > MAX_BYTES) throw new Error('Calibration NAM : fichier limité à 64 Mio.');
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')) as unknown; }
  catch { throw new Error('Calibration NAM : JSON UTF-8 invalide.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Calibration NAM : objet JSON attendu.');
  const state = fresh(), digest = sha(bytes), reference = `sha256:${digest}`; let visited = 0;
  const visit = (value: unknown, path: string, depth: number): void => {
    if (++visited > 32 || depth > 4) { state.incomplete = true; FIELDS.forEach(field => state.blocked.add(field)); warn(state, 'Sous-modèles NAM trop nombreux ou trop imbriqués : vérification manuelle requise.'); return; }
    const model = object(value), metadata = object(model.metadata), nodeState = path === '$' ? state : fresh();
    for (const [key, field] of KEYS) {
      const value = metadata[key]; if (value == null) continue;
      if (!validValue(value, field)) { nodeState.incomplete = true; nodeState.blocked.add(field); warn(nodeState, `Valeur ${path}.metadata.${key} invalide : vérification manuelle requise.`); continue; }
      add(nodeState, { node: path, evidence: { source: 'nam-metadata', reference, path: `${path}.metadata.${key}`, field, value: value === 0 ? 0 : value, unit: unit(field), scope: 'file' } });
    }
    description(nodeState, metadata.description, { source: 'nam-description', reference, path: `${path}.metadata.description`, scope: 'file' }, path);
    if (nodeState !== state) {
      nodeState.candidates.forEach(candidate => add(state, candidate)); nodeState.blocked.forEach(field => state.variantFields.add(field));
      nodeState.warnings.forEach(value => warn(state, value));
    }
    if (model.architecture !== 'SlimmableContainer') return;
    const models = object(model.config).submodels;
    if (!Array.isArray(models) || !models.length || models.length > 8) { state.incomplete = true; FIELDS.forEach(field => state.blocked.add(field)); warn(state, 'Liste des sous-modèles NAM invalide : vérification manuelle requise.'); return; }
    models.forEach((entry, index) => {
      const submodel = object(entry).model;
      if (!submodel || typeof submodel !== 'object' || Array.isArray(submodel)) { state.incomplete = true; FIELDS.forEach(field => state.blocked.add(field)); warn(state, 'Sous-modèle NAM invalide : vérification manuelle requise.'); return; }
      visit(submodel, `${path}.config.submodels[${index}].model`, depth + 1);
    });
  };
  visit(parsed, '$', 0);
  if (author) {
    const text = toneExtraction(author.description, author.url, author.fileScoped === true);
    text.candidates.forEach(candidate => add(state, candidate)); text.warnings.forEach(value => warn(state, value));
    state.incomplete ||= text.incomplete; text.blocked.forEach(field => state.blocked.add(field));
  }
  return finish(state, digest);
}

/** Attach only freshly extracted, exact-file evidence; preserve all manual roles, notes and settings. */
export function calibrateNamResource(resource: ToneResource, bytes: Uint8Array): ToneResource {
  if (resource.kind !== 'nam' || !resource.localFile || resource.localFile.format !== 'nam' || resource.localFile.byteLength !== bytes.byteLength || resource.localFile.sha256 !== sha(bytes)) throw new Error('Calibration NAM : le fichier ne correspond pas à l’empreinte locale.');
  const snapshot = resource.metadata.tone3000Description, record = object(snapshot);
  const url = typeof record.url === 'string' ? record.url : resource.url || (typeof resource.metadata.sourceToneUrl === 'string' ? resource.metadata.sourceToneUrl : '');
  let text = typeof snapshot === 'string' ? snapshot : typeof record.description === 'string' ? record.description : undefined;
  if (text === undefined && ['tone3000-api-v1', 'tone3000-public-page'].includes(String(resource.metadata.source)) && resource.metadata.descriptionUserConfirmed !== true) text = resource.description;
  let fileScoped = false;
  const count = object(resource.metadata.publicFacts).modelsCount, selected = resource.metadata.toneModelId;
  if (typeof record.description === 'string' && typeof record.url === 'string' &&
      ['number', 'string'].includes(typeof count) && Number(count) === 1 && typeof selected === 'string' && /^[1-9][0-9]{0,15}$/.test(selected) &&
      record.modelId === selected && record.sha256 === resource.localFile.sha256) {
    try {
      const source = canonicalToneUrl(record.url);
      const known = resource.url || resource.metadata.sourceToneUrl;
      fileScoped = !known || canonicalToneUrl(known).id === source.id;
    } catch { /* A filename or unverified source association cannot promote package advice to file evidence. */ }
  }
  const calibration = inspectNamCalibration(bytes, text !== undefined ? { description: text, url, fileScoped } : undefined);
  return { ...resource, metadata: { ...resource.metadata, namCalibration: calibration } };
}
