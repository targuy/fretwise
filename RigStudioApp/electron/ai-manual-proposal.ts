/**
 * Answers pasted from an arbitrary chat model. No schema constrains them, so one
 * answer often carries several unrelated faults. Every fault found here is reported
 * at once: each extra round costs the user a manual copy and paste.
 */
import type { Equipment } from '../src/domain.js';
import { assertHeadRushModelSelections } from './headrush.js';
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
  return proposal;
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
/** Real models resembling an invented identifier. Suggestions only: the answer must choose again. */
export function similarEquipment(id: string, name: string, catalogue: Equipment[]): Equipment[] {
  return catalogue.map(model => ({ model, score: Math.max(
    similarity(normalized(id), normalized(model.id)), similarity(normalized(name), normalized(model.name)) ) }))
    .filter(item => item.score >= 0.4)
    .sort((left, right) => right.score - left.score).slice(0, MAX_CANDIDATES).map(item => item.model);
}

/** The same proposal without its refused settings, offered to the user and never applied on its own. */
export interface ProposalRepair { text: string; changes: string[] }

/** Unknown controls are removed, impossible values return to the catalogue default. Models and order never change. */
function repairSettings(proposal: Row, catalogue: Equipment[], faults: Map<number, RigSettingIssue[]>): ProposalRepair | undefined {
  const repaired = structuredClone(proposal), changes: string[] = [];
  for (const [index, issues] of faults) {
    const block = row(rows(repaired.blocks)[index]), settings = row(block?.settings);
    if (!block || !settings) return undefined;
    for (const issue of issues) {
      const where = `${issue.model} : « ${issue.key} »`;
      if (issue.problem === 'unknown-key') {
        for (const key of Object.keys(settings)) if (key.slice(0, 80) === issue.key) delete settings[key];
        changes.push(`${where} retiré`);
        continue;
      }
      const parameter = catalogue.find(model => model.id === issue.equipmentId)?.parameters.find(item => item.key === issue.key);
      if (!parameter) return undefined;
      settings[issue.key] = parameter.default;
      changes.push(`${where} remis à ${String(parameter.default)} au lieu de ${issue.got}`);
    }
  }
  repaired.notes = `${typeof repaired.notes === 'string' ? repaired.notes : ''}\n\nRéglages IA écartés par RigStudio, à vérifier à l’écoute : ${changes.join(' ; ')}.`.trim();
  try { assertPastedProposal(repaired, catalogue); } catch { return undefined; }
  return { text: JSON.stringify(repaired), changes };
}

export class PastedProposalError extends Error {
  constructor(readonly problems: string[], readonly suggestedEquipmentIds: string[], readonly repair?: ProposalRepair) {
    super(problems.join('\n'));
    this.name = 'PastedProposalError';
  }
}

/** Throws one error naming every fault of the pasted chain. Later stages keep their own strict checks. */
export function assertPastedProposal(proposal: Row, catalogue: Equipment[], extraProblems: string[] = []): void {
  const problems: string[] = [], suggested = new Set<string>();
  const blocks = rows(proposal.blocks), faults = new Map<number, RigSettingIssue[]>();
  let settingProblems = 0;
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
    // resourceId is an alias of this request, checked when references are decoded.
    const { resourceId: _resourceId, ...chosen } = block;
    const now = new Date().toISOString();
    try {
      const checked = validateRig({ id: 'pasted', name: 'pasted', description: '', kind: 'sound', tags: [], notes: '',
        createdAt: now, updatedAt: now, revision: 0, blocks: [{ ...chosen, id: 'block' }] }, catalogue, []);
      if (id.startsWith('headrush:')) assertHeadRushModelSelections({ blocks: [{ ...checked.blocks[0], ...(typeof block.resourceId === 'string' ? { resourceId: block.resourceId } : {}) }] }, catalogue);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Bloc invalide.';
      const lines = error instanceof RigSettingError ? message.split('\n') : [message];
      if (error instanceof RigSettingError) { faults.set(index, error.issues); settingProblems += lines.length; }
      for (const line of lines) problems.push(`${where} : ${line}`);
    }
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
  problems.push(...extraProblems);
  if (problems.length) throw new PastedProposalError(problems, [...suggested],
    settingProblems === problems.length ? repairSettings(proposal, catalogue, faults) : undefined);
}
