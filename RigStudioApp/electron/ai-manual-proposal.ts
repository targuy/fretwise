/**
 * Answers pasted from an arbitrary chat model. No schema constrains them, so one
 * answer often carries several unrelated faults. Every fault found here is reported
 * at once: each extra round costs the user a manual copy and paste.
 */
import type { Equipment } from '../src/domain.js';
import { assertHeadRushModelSelections } from './headrush.js';
import { equipmentResourceKind } from '../src/resource-policy.js';
import { RigSettingError, validateRig, type RigSettingIssue } from './store.js';

type Row = Record<string, unknown>;
const row = (value: unknown): Row | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

const MIN_REASON = 20;
const MAX_CANDIDATES = 4;

/**
 * Accepts layout differences that leave every musical choice untouched: decisions
 * written inside their block, and `null` for an absent optional field.
 */
export function normalizePastedProposal(value: Row): Row {
  const proposal = structuredClone(value);
  const nested: Row[] = [];
  rows(proposal.blocks).forEach((item, index) => {
    const block = row(item);
    if (!block) return;
    for (const key of ['blockDecisions', 'blockDecision']) {
      const decision = row(Array.isArray(block[key]) ? (block[key] as unknown[])[0] : block[key]);
      if (decision) nested.push({ ...decision, blockIndex: index });
      delete block[key];
    }
  });
  if (nested.length && !rows(proposal.blockDecisions).length) proposal.blockDecisions = nested;
  // "No alternative, because…" without the empty list says the same thing.
  for (const decision of rows(proposal.blockDecisions).map(row)) {
    if (decision && decision.alternatives === undefined && typeof decision.noAlternativeReason === 'string') decision.alternatives = [];
  }
  return proposal;
}

/**
 * The GP-150 names its controls 0, 1, 2 and the catalogue shows « Gain », « Tone », « Volume » beside them.
 * A model writing that exact label designates one control: same setting, same value, only the key is read.
 */
export function readSettingLabels(proposal: Row, catalogue: Equipment[]): void {
  const chosen = [...rows(proposal.blocks), ...rows(proposal.blockDecisions).flatMap(item => rows(row(item)?.alternatives))];
  for (const item of chosen.map(row)) {
    const model = catalogue.find(entry => entry.id === item?.equipmentId), settings = row(item?.settings);
    if (!item || !model || !settings) continue;
    const label = (value: string) => value.trim().toLowerCase();
    const known = new Set(model.parameters.map(parameter => parameter.key));
    const read = Object.entries(settings).map(([key, value]): [string, unknown] => {
      const named = known.has(key) ? [] : model.parameters.filter(parameter => label(parameter.label) === label(key));
      return [named.length === 1 && !Object.hasOwn(settings, named[0].key) ? named[0].key : key, value];
    });
    // Two spellings of one control would silently drop a value: the strict check must see both.
    if (new Set(read.map(([key]) => key)).size === read.length) item.settings = Object.fromEntries(read);
  }
}

const GP150_NAME_LENGTH = 8;
/** The GP-150 shows 8 ASCII characters. A longer name is a label to shorten, not a reason to refuse a sound. */
export function shortenValetonName(proposal: Row): void {
  if (typeof proposal.name !== 'string') return;
  const original = proposal.name.trim();
  const ascii = original.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
  const words = ascii.slice(0, GP150_NAME_LENGTH + 1).split(' ');
  // Whole words when they fit, a plain cut when the first one is already too long.
  const whole = ascii.length > GP150_NAME_LENGTH ? words.slice(0, -1).join(' ') : ascii;
  const name = (whole || ascii.slice(0, GP150_NAME_LENGTH)).replace(/[\s\-_,;:(]+$/, '') || 'RIG';
  if (name === proposal.name) return;
  proposal.name = name;
  proposal.notes = `${typeof proposal.notes === 'string' ? proposal.notes : ''}\n\nNom proposé : « ${original.slice(0, 120)} », raccourci en « ${name} » pour le GP-150.`.trim();
}

/** Comparisons naming no real model are commentary, not sound: dropped and disclosed, never replaced. */
export function dropUnknownAlternatives(proposal: Row, catalogue: Equipment[]): void {
  const known = new Set(catalogue.map(model => model.id));
  for (const item of rows(proposal.blockDecisions)) {
    const decision = row(item);
    if (!decision || !Array.isArray(decision.alternatives)) continue;
    const kept = decision.alternatives.filter(value => known.has(String(row(value)?.equipmentId)));
    const dropped = decision.alternatives.length - kept.length;
    if (!dropped) continue;
    decision.alternatives = kept;
    if (typeof decision.reason === 'string') decision.reason += ` Comparaison IA corrigée : ${dropped} proposition(s) hors catalogue écartée(s).`;
    if (!kept.length) decision.noAlternativeReason = 'Les comparaisons IA désignaient des modèles absents du catalogue ; aucune alternative validée dans cette réponse.';
  }
}

const normalized = (value: string) => value.toLowerCase().replace(/^(?:ref|headrush|valeton|tone3000)[-:]/, '').replace(/[^a-z0-9]/g, '');
function similarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const pairs = (value: string) => {
    const counts = new Map<string, number>();
    for (let index = 0; index < value.length - 1; index++) {
      const pair = value.slice(index, index + 2);
      counts.set(pair, (counts.get(pair) ?? 0) + 1);
    }
    return counts;
  };
  const first = pairs(left), second = pairs(right);
  let shared = 0;
  for (const [pair, count] of first) shared += Math.min(count, second.get(pair) ?? 0);
  return 2 * shared / Math.max(1, left.length + right.length - 2);
}
const MIN_SUGGESTION = 0.4;
/** Below this resemblance a replacement would be a guess: the model must choose again. */
const MIN_REPLACEMENT = 0.6;
function rankedEquipment(id: string, name: string, catalogue: Equipment[]): Array<{ model: Equipment; score: number }> {
  return catalogue.map(model => ({ model, score: Math.max(
    similarity(normalized(id), normalized(model.id)), similarity(normalized(name), normalized(model.name)) ) }))
    .filter(item => item.score >= MIN_SUGGESTION)
    .sort((left, right) => right.score - left.score).slice(0, MAX_CANDIDATES);
}
/** Real models resembling an invented identifier. */
export function similarEquipment(id: string, name: string, catalogue: Equipment[]): Equipment[] {
  return rankedEquipment(id, name, catalogue).map(item => item.model);
}

/** Different words chat models use for one same control. */
const EQUIVALENT_CONTROLS = [
  ['gain', 'preamp', 'drive', 'overdrive', 'distortion'], ['level', 'volume', 'output'],
  ['feedback', 'regen', 'repeats'], ['delay', 'time', 'delaytime'], ['mix', 'blend'],
  ['middle', 'mid', 'mids'], ['speed', 'rate'], ['depth', 'intensity'],
];
const control = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
/** The one control of the model meaning the same as an unknown key, when the answer leaves it free and the value fits. */
function equivalentControl(key: string, value: unknown, model: Equipment, settings: Row): string | undefined {
  const names = EQUIVALENT_CONTROLS.find(group => group.includes(control(key))) ?? [control(key)];
  const matches = model.parameters.filter(parameter => names.includes(control(parameter.key)) || names.includes(control(parameter.label)));
  const [parameter] = matches;
  if (matches.length !== 1 || Object.hasOwn(settings, parameter.key)) return undefined;
  if (typeof value !== 'number' || typeof parameter.default !== 'number') return undefined;
  if (parameter.min !== undefined && value < parameter.min || parameter.max !== undefined && value > parameter.max) return undefined;
  return parameter.key;
}

/** Strict check of one pasted block, alone: the chain itself is validated later. */
function checkBlock(block: Row, catalogue: Equipment[]): { lines: string[]; issues?: RigSettingIssue[] } {
  // resourceId is an alias of this request, checked when references are decoded.
  const { resourceId: _resourceId, ...chosen } = block;
  const now = new Date().toISOString();
  try {
    const checked = validateRig({ id: 'pasted', name: 'pasted', description: '', kind: 'sound', tags: [], notes: '',
      createdAt: now, updatedAt: now, revision: 0, blocks: [{ ...chosen, id: 'block' }] }, catalogue, []);
    if (String(block.equipmentId).startsWith('headrush:')) assertHeadRushModelSelections({ blocks: [{ ...checked.blocks[0], ...(typeof block.resourceId === 'string' ? { resourceId: block.resourceId } : {}) }] }, catalogue);
    return { lines: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Bloc invalide.';
    return error instanceof RigSettingError ? { lines: message.split('\n'), issues: error.issues } : { lines: [message] };
  }
}

/** RigStudio's own correction of a refused answer, listed to the user and never applied without their click. */
export interface ProposalRepair { text: string; changes: string[] }

/**
 * An invented model becomes the catalogue model it closely resembles, a misnamed control its
 * equivalent; other unknown controls are removed and impossible values return to the default.
 * The block order never changes. Undefined when one fault has no evident correction.
 */
function repairProposal(proposal: Row, catalogue: Equipment[]): ProposalRepair | undefined {
  const repaired = structuredClone(proposal), changes: string[] = [];
  for (const item of rows(repaired.blocks)) {
    const block = row(item), settings = row(block?.settings);
    if (!block || !settings) return undefined;
    const id = String(block.equipmentId);
    let model = catalogue.find(entry => entry.id === id);
    if (!model) {
      const best = rankedEquipment(id, typeof block.name === 'string' ? block.name : '', catalogue)[0];
      // A capture loader needs a file the answer did not name.
      if (!best || best.score < MIN_REPLACEMENT || block.resourceId !== undefined || equipmentResourceKind(best.model)) return undefined;
      model = best.model;
      block.equipmentId = model.id;
      block.name = model.name;
      changes.push(`modèle « ${id.slice(0, 120)} » remplacé par ${model.name}`);
    }
    for (const issue of checkBlock(block, catalogue).issues ?? []) {
      const where = `${issue.model} : « ${issue.key} »`;
      if (issue.problem === 'unknown-key') {
        const key = Object.keys(settings).find(name => name.slice(0, 80) === issue.key);
        if (key === undefined) continue;
        const value = settings[key], equivalent = equivalentControl(key, value, model, settings);
        delete settings[key];
        if (equivalent) settings[equivalent] = value;
        changes.push(equivalent ? `${where} lu comme « ${equivalent} » (${String(value)})` : `${where} retiré`);
        continue;
      }
      const parameter = model.parameters.find(entry => entry.key === issue.key);
      if (!parameter) return undefined;
      settings[issue.key] = parameter.default;
      changes.push(`${where} remis à ${String(parameter.default)} au lieu de ${issue.got}`);
    }
  }
  if (!changes.length) return undefined;
  repaired.notes = `${typeof repaired.notes === 'string' ? repaired.notes : ''}\n\nRéponse IA corrigée par RigStudio, à vérifier à l’écoute : ${changes.join(' ; ')}.`.trim();
  if (pastedProblems(repaired, catalogue).problems.length) return undefined;
  return { text: JSON.stringify(repaired), changes };
}

export class PastedProposalError extends Error {
  constructor(readonly problems: string[], readonly suggestedEquipmentIds: string[], readonly repair?: ProposalRepair) {
    super(problems.join('\n'));
    this.name = 'PastedProposalError';
  }
}

function pastedProblems(proposal: Row, catalogue: Equipment[]): { problems: string[]; suggested: string[] } {
  const problems: string[] = [], suggested = new Set<string>();
  const blocks = rows(proposal.blocks);
  blocks.forEach((item, index) => {
    const block = row(item), where = `blocks[${index}]`;
    if (!block) { problems.push(`${where} : objet attendu.`); return; }
    const id = typeof block.equipmentId === 'string' ? block.equipmentId : '';
    if (!catalogue.some(model => model.id === id)) {
      const candidates = similarEquipment(id, typeof block.name === 'string' ? block.name : '', catalogue);
      for (const model of candidates) suggested.add(model.id);
      problems.push(`${where} : equipmentId « ${id.slice(0, 120)} » absent du catalogue. ${candidates.length
        ? `Modèles proches : ${candidates.map(model => `${model.id} (${model.name})`).join(', ')}.` : 'Choisis un modèle du catalogue.'}`);
      return;
    }
    for (const line of checkBlock(block, catalogue).lines) problems.push(`${where} : ${line}`);
  });
  const decisions = rows(proposal.blockDecisions).map(row);
  blocks.forEach((_, index) => {
    const matching = decisions.filter(decision => decision?.blockIndex === index);
    if (matching.length !== 1) { problems.push(`blockDecisions : exactement une entrée attendue avec blockIndex ${index}, ${matching.length} reçue(s).`); return; }
    const decision = matching[0]!, where = `blockDecisions[blockIndex ${index}]`;
    const short = (value: unknown) => typeof value !== 'string' || value.trim().length < MIN_REASON;
    if (short(decision.reason)) problems.push(`${where} : reason doit expliquer le choix en au moins ${MIN_REASON} caractères.`);
    if (!Array.isArray(decision.alternatives)) problems.push(`${where} : alternatives doit être un tableau.`);
    else if (!decision.alternatives.length && short(decision.noAlternativeReason)) problems.push(`${where} : alternatives vide exige noAlternativeReason (au moins ${MIN_REASON} caractères).`);
    else decision.alternatives.forEach((value, position) => {
      if (short(row(value)?.reason)) problems.push(`${where}.alternatives[${position}] : reason d’au moins ${MIN_REASON} caractères attendue.`);
    });
  });
  return { problems, suggested: [...suggested] };
}

/** Throws one error naming every fault of the pasted chain. Later stages keep their own strict checks. */
export function assertPastedProposal(proposal: Row, catalogue: Equipment[], extraProblems: string[] = []): void {
  const { problems, suggested } = pastedProblems(proposal, catalogue);
  if (!problems.length && !extraProblems.length) return;
  throw new PastedProposalError([...problems, ...extraProblems], suggested, extraProblems.length ? undefined : repairProposal(proposal, catalogue));
}
