/** Request-local resource names. Exact identities stay canonical in persisted rigs. */
import type { DesignTarget, Equipment, Rig, ToneResource } from '../src/domain.js';
import { equipmentResourceKind, generationResourcePolicy, resourceEligibleForAI, resourceUsableForBlock } from '../src/resource-policy.js';

export interface ResourceAliasEntry {
  alias: string;
  resourceId: string;
  kind: 'nam' | 'ir';
  eligible: boolean;
}
export interface ResourceReferenceIssue {
  path: string;
  value: unknown;
  reason: 'unknown' | 'ineligible' | 'incompatible' | 'missing';
  allowedAliases: string[];
}
/** The provider must choose again from exact permitted references; never guess a nearest ID. */
export class ResourceReferenceError extends Error {
  constructor(readonly issues: ResourceReferenceIssue[]) {
    super('Référence NAM/IR renvoyée par l’IA invalide. Le fichier peut être présent sur l’appareil ; aucun identifiant approchant n’a été appliqué.');
    this.name = 'ResourceReferenceError';
  }
}
export interface ResourceAliases {
  entries: ResourceAliasEntry[];
  /** Every eligible candidate, indexed by its exact native reader ID. */
  aliasesByEquipmentId: Record<string, string[]>;
  aliasesByStage: {amp: string[]; cab: string[]};
  encode(value: unknown): unknown;
  decodeCandidate(value: Record<string, unknown>): Record<string, unknown>;
}
export type ResourceAliasCatalog = ResourceAliases;

const row = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const RESOURCE_LISTS = new Set(['resources', 'excludedResources', 'retainedResources']);
const RESOURCE_ID_LISTS = new Set(['consideredResourceIds', 'ampCandidateIds', 'cabCandidateIds']);
// These values are evidence, parameter names or prose, never candidate references.
const OPAQUE_FIELDS = new Set(['metadata', 'settings', 'evidence', 'resourceDefinitions', 'resourceTextFragments', 'catalogueDefinitions']);

/** Create a deterministic snapshot. A changed inventory requires a new mapping and new validation. */
export function createResourceAliases(resources: ToneResource[], target: DesignTarget, equipment: Equipment[],
  options: {previous?: Pick<Rig, 'blocks'>} = {}): ResourceAliases {
  const enabled = target === 'headrush' || target === 'valeton';
  if (!enabled) return {entries: [], aliasesByEquipmentId: {}, aliasesByStage: {amp: [], cab: []},
    encode: value => structuredClone(value), decodeCandidate: value => structuredClone(value)};

  // Freeze eligibility and bindings for this request; outside mutation cannot redirect an alias.
  const inventory = structuredClone(resources), catalogue = structuredClone(equipment);
  const previous = structuredClone(options.previous?.blocks ?? []);
  const byId = new Map<string, ToneResource>(), models = new Map(catalogue.map(model => [model.id, model]));
  for (const resource of inventory) {
    if (typeof resource.id !== 'string' || !resource.id || byId.has(resource.id))
      throw new Error('Inventaire NAM/IR ambigu : chaque ressource doit avoir un identifiant unique non vide. Aucune requête IA envoyée.');
    byId.set(resource.id, resource);
  }
  const bindingIdentity = (resource: ToneResource): string => JSON.stringify(resource.bindings
    .filter(binding => binding.target === target)
    .map(binding => JSON.stringify([binding.confirmed, binding.slot ?? null, binding.fileName ?? null])).sort());
  const sameInstallation = (resource: ToneResource): boolean => {
    const original = byId.get(resource.id);
    return !!original && original.kind === resource.kind && bindingIdentity(original) === bindingIdentity(resource);
  };
  const isReader = (model: Equipment): boolean =>
    model.id.startsWith(`${target}:`) && equipmentResourceKind(model) !== undefined;
  const aliasToId = new Map<string, string>(), idToAlias = new Map<string, string>();
  const entries: ResourceAliasEntry[] = [], counters = {nam: 0, ir: 0};
  // Code-point order is locale-independent, unlike localeCompare's platform collation.
  const sorted = [...inventory].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const resource of sorted) {
    if (resource.kind !== 'nam' && resource.kind !== 'ir') continue;
    let alias: string;
    do { alias = `${resource.kind.toUpperCase()}_${String(++counters[resource.kind]).padStart(3, '0')}`; }
    while (byId.has(alias)); // Canonical IDs remain accepted, so namespaces must never overlap.
    aliasToId.set(alias, resource.id); idToAlias.set(resource.id, alias);
    entries.push({alias, resourceId: resource.id, kind: resource.kind,
      eligible: resourceEligibleForAI(resource, target) && catalogue.some(model => isReader(model) && resourceUsableForBlock(resource, model, {requireInstalled: true}))});
  }
  const encodeId = (value: unknown): unknown => typeof value === 'string' ? idToAlias.get(value) ?? value : value;
  const eligibleFor = (model: Equipment): ToneResource[] => !isReader(model) ? [] : sorted.filter(resource =>
    resourceEligibleForAI(resource, target) && resourceUsableForBlock(resource, model, {requireInstalled: true}));
  const aliasesByEquipmentId = Object.fromEntries(catalogue.filter(isReader).map(model =>
    [model.id, eligibleFor(model).map(resource => idToAlias.get(resource.id)!)]));
  const policy = generationResourcePolicy(inventory, catalogue.filter(isReader), target);
  const aliasesByStage = {
    amp: policy.ampCandidates.map(resource => idToAlias.get(resource.id)!).sort(),
    cab: policy.cabCandidates.map(resource => idToAlias.get(resource.id)!).sort(),
  };

  function encode(value: unknown): unknown {
    const visit = (item: unknown, resourceRow = false): unknown => {
      if (Array.isArray(item)) return item.map(value => visit(value));
      const object = row(item); if (!object) return item;
      return Object.fromEntries(Object.entries(object).map(([key, value]) => {
        if (key === 'resourceId' || key === 'id' && resourceRow) return [key, encodeId(value)];
        if (RESOURCE_ID_LISTS.has(key) && Array.isArray(value)) return [key, value.map(encodeId)];
        if (RESOURCE_LISTS.has(key) && Array.isArray(value)) return [key, value.map(item => visit(item, true))];
        if (OPAQUE_FIELDS.has(key)) return [key, structuredClone(value)];
        return [key, visit(value)];
      }));
    };
    return visit(value);
  }

  function decodeCandidate(value: Record<string, unknown>): Record<string, unknown> {
    const candidate = structuredClone(value), issues: ResourceReferenceIssue[] = [];
    const consumedPrevious = new Set<number>();
    const current = new Map<string, ToneResource>();
    for (const resource of resources) {
      if (current.has(resource.id)) throw new Error('Inventaire NAM/IR devenu ambigu pendant la génération. Aucun choix automatique appliqué.');
      current.set(resource.id, resource);
    }
    const resolve = (reference: unknown): ToneResource | undefined => {
      if (typeof reference !== 'string') return undefined;
      const id = aliasToId.get(reference) ?? reference;
      // Only the original snapshot's identities may be chosen; current metadata may revoke them.
      const original = byId.get(id), present = current.get(id);
      return original && present && original.kind === present.kind ? present : undefined;
    };
    const currentlyAllowed = (aliases: string[], model?: Equipment): string[] => aliases.filter(alias => {
      const resource = current.get(aliasToId.get(alias)!);
      return !!resource && sameInstallation(resource) && resourceEligibleForAI(resource, target) &&
        (model ? resourceUsableForBlock(resource, model, {requireInstalled: true}) : true);
    });
    const addIssue = (path: string, reference: unknown, reason: ResourceReferenceIssue['reason'], allowedAliases: string[]): void => {
      issues.push({path, value: structuredClone(reference), reason, allowedAliases: [...new Set(allowedAliases)]});
    };
    const decodeBlock = (block: Record<string, unknown>, path: string, retain: boolean): void => {
      const model = typeof block.equipmentId === 'string' ? models.get(block.equipmentId) : undefined;
      const allowed = model ? currentlyAllowed(aliasesByEquipmentId[model.id] ?? [], model) : [];
      const availablePrevious = retain && model ? previous.map((item, index) => ({item, index})).filter(({item, index}) =>
        !consumedPrevious.has(index) && item.equipmentId === model.id && (item.enabled || block.enabled === false) &&
        (item.resourceId === undefined || byId.has(item.resourceId) && current.has(item.resourceId) &&
          sameInstallation(current.get(item.resourceId)!) && resourceUsableForBlock(current.get(item.resourceId)!, model, {requireInstalled: true}))) : [];
      for (const {item} of availablePrevious) {
        const alias = item.resourceId && idToAlias.get(item.resourceId); if (alias) allowed.push(alias);
      }
      const reference = block.resourceId;
      if (reference === undefined) {
        const retained = availablePrevious.find(({item}) => item.resourceId === undefined && item.enabled === block.enabled) ??
          availablePrevious.find(({item}) => item.resourceId === undefined);
        if (retained) consumedPrevious.add(retained.index);
        if (model && isReader(model) && (!retain || block.enabled !== false) && !retained)
          addIssue(`${path}.resourceId`, reference, 'missing', allowed);
        return;
      }
      const resource = resolve(reference);
      if (!resource) { addIssue(`${path}.resourceId`, reference, 'unknown', allowed); return; }
      if (!model || !isReader(model) || !sameInstallation(resource) || !resourceUsableForBlock(resource, model, {requireInstalled: true})) {
        addIssue(`${path}.resourceId`, reference, 'incompatible', allowed); return;
      }
      const matches = availablePrevious.filter(({item}) => item.resourceId === resource.id);
      const match = matches.find(({item}) => item.enabled === block.enabled) ?? matches[0];
      const offered = (aliasesByEquipmentId[model.id] ?? []).includes(idToAlias.get(resource.id)!);
      if ((!offered || !resourceEligibleForAI(resource, target)) && !match) {
        addIssue(`${path}.resourceId`, reference, 'ineligible', allowed); return;
      }
      if (match) consumedPrevious.add(match.index);
      block.resourceId = resource.id;
    };
    if (Array.isArray(candidate.blocks)) candidate.blocks.forEach((block, index) => {
      const item = row(block); if (item) decodeBlock(item, `blocks[${index}]`, true);
    });
    if (Array.isArray(candidate.blockDecisions)) candidate.blockDecisions.forEach((decision, index) => {
      const alternatives = row(decision)?.alternatives;
      if (Array.isArray(alternatives)) alternatives.forEach((alternative, alternativeIndex) => {
        const item = row(alternative); if (item) decodeBlock(item, `blockDecisions[${index}].alternatives[${alternativeIndex}]`, false);
      });
    });
    if (Array.isArray(candidate.resourceDecisions)) candidate.resourceDecisions.forEach((decision, index) => {
      const item = row(decision); if (!item || !Array.isArray(item.consideredResourceIds)) return;
      const stageAliases = item.stage === 'amp' ? aliasesByStage.amp : item.stage === 'cab' ? aliasesByStage.cab : [];
      const allowed = currentlyAllowed(stageAliases).filter(alias => {
        const resource = current.get(aliasToId.get(alias)!)!;
        const currentPolicy = generationResourcePolicy([resource], catalogue.filter(isReader), target);
        return (item.stage === 'amp' ? currentPolicy.ampCandidates : currentPolicy.cabCandidates).length !== 0;
      });
      item.consideredResourceIds = item.consideredResourceIds.map((reference, resourceIndex) => {
        const path = `resourceDecisions[${index}].consideredResourceIds[${resourceIndex}]`, resource = resolve(reference);
        if (!resource) { addIssue(path, reference, 'unknown', allowed); return reference; }
        const alias = idToAlias.get(resource.id);
        if (!alias || !allowed.includes(alias)) {
          addIssue(path, reference, resourceEligibleForAI(resource, target) ? 'incompatible' : 'ineligible', allowed); return reference;
        }
        return resource.id;
      });
    });
    if (issues.length) throw new ResourceReferenceError(issues);
    return candidate;
  }
  // Expose copies; caller/schema assembly cannot mutate the decoder's authority.
  return {entries: structuredClone(entries), aliasesByEquipmentId: structuredClone(aliasesByEquipmentId),
    aliasesByStage: structuredClone(aliasesByStage), encode, decodeCandidate};
}
