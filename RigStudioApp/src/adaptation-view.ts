import type { AdaptationVariant, Block, Equipment, Rig, Target, ToneResource, Parameter } from './domain';
import { inferDesignTarget, isValetonUsableEquipment } from './rig-workflow';
import { assertAdaptationVariant, assertResourceChain, equipmentResourceKind, equipmentStage, resourceRole, resourceInstalledForTarget } from './resource-policy';

/** Show the selected native model, never only the user's musical nickname. */
export function nativeBlockName(block: Block, equipment?: Equipment): string {
  const selectors = equipment?.parameters.filter(parameter => parameter.options &&
    (parameter.required || ['Type', 'CabType', 'Model'].includes(parameter.key)) &&
    (!parameter.visibleWhen || parameter.visibleWhen.values.includes(block.settings[parameter.visibleWhen.key]))) ?? [];
  const names = selectors.map(parameter => block.settings[parameter.key]).filter(value => typeof value === 'string' && value.length) as string[];
  return names.length ? [...new Set(names)].join(' · ') : equipment?.name ?? block.equipmentId;
}

export function nativeResourceLocation(resource: ToneResource | undefined, target: Target | 'reference'): string {
  const binding = resource?.bindings.find(value => value.target === target && value.confirmed);
  if (target === 'valeton' && binding?.slot !== undefined) return `NAM/IR · ${binding.slot}`;
  return binding?.fileName ?? resource?.localFile?.fileName ?? '';
}

/** A native eight-character suggestion, distinct for the two device variants. */
export function valetonPresetName(name: string, variant?: AdaptationVariant): string {
  const base=name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/^#RS\s*/i,'').split(/[—–]/)[0].toUpperCase();
  const words=base.match(/[A-Z0-9]+/g)??['RIG'];
  const suffix=variant==='internal'?'INT':variant==='nam'?'NAM':'';
  if(!suffix)return words.join('').slice(0,8);
  const stem=words.length>1?words.map(word=>word[0]).join(''):words[0];
  return stem.slice(0,8-suffix.length)+suffix;
}

export function visibleBlockParameters(block: Block, equipment?: Equipment, showUnspecified = false): Parameter[] {
  const parameters: Parameter[] = equipment?.parameters ?? Object.entries(block.settings).map(([key, value]) => ({ key, label: key, default: value }));
  return parameters
    .filter(parameter => !parameter.visibleWhen || parameter.visibleWhen.values.includes(block.settings[parameter.visibleWhen.key]))
    .filter(parameter => Object.hasOwn(block.settings, parameter.key) || parameter.required || showUnspecified)
    .sort((a, b) => Number(!!b.required) - Number(!!a.required));
}

/** Native constraints are enforced before editing, as well as at the export boundary. */
export function equipmentInsertIssue(rig: Rig, equipment: Equipment, replaceId?: string, resources: ToneResource[] = []): string | undefined {
  const target = rig.adaptation?.target ?? inferDesignTarget(rig);
  if (target === 'tone3000') return 'La chaîne TONE3000 se modifie dans le preset source du plugin.';
  if (target !== 'reference' && !equipment.id.startsWith(`${target}:`)) return 'Choisissez un modèle du catalogue de cet appareil.';
  if (target === 'reference' && /^(headrush|valeton|tone3000):/.test(equipment.id)) return 'Ajoutez les modèles natifs dans une adaptation à l’appareil.';
  const remaining = rig.blocks.filter(block => block.id !== replaceId);
  if(rig.adaptation?.variant==='internal' && equipmentResourceKind(equipment))return 'Cette variante utilise les modèles internes. Ouvrez la variante NAM pour ajouter une capture.';
  if(rig.adaptation?.variant==='nam' && equipmentStage(equipment)==='amp')return 'La variante NAM utilise la capture comme ampli. Choisissez une autre capture pour changer d’ampli.';
  if(rig.adaptation?.variant==='nam' && equipmentStage(equipment)==='cab' && remaining.some(block=>block.enabled && resources.some(resource=>resource.id===block.resourceId&&resourceRole(resource)==='amp_cab')))return 'La capture AMP+CAB contient déjà ampli et baffle : désactivez les blocs supplémentaires.';
  if (target === 'headrush' && remaining.length >= 14) return 'Le HeadRush accepte au maximum 14 blocs.';
  if (target === 'valeton') {
    if (!isValetonUsableEquipment(equipment)) return 'Choisissez un modèle GP-150 qualifié.';
    if (remaining.length >= 12) return 'Le GP-150 accepte au maximum 12 modules.';
    const module = equipment.id.split(':')[1];
    if (remaining.some(block => block.equipmentId.split(':')[1] === module)) return 'Ce module GP-150 existe déjà. Remplacez son modèle dans le bloc existant.';
  }
  return undefined;
}

/** Actionable issues describe this editable version, not the immutable donor file. */
export function editableRigIssues(rig: Rig, equipment: Equipment[], resources: ToneResource[]): string[] {
  const issues: string[] = [];
  const target = rig.adaptation?.target ?? inferDesignTarget(rig);
  if (target === 'reference') return issues;
  const active = rig.blocks.filter(block => block.enabled);
  for (const block of active) {
    const gear = equipment.find(item => item.id === block.equipmentId);
    if (!gear) issues.push('Un modèle de cette chaîne manque dans le catalogue.');
    else if (visibleBlockParameters(block, gear).some(parameter => parameter.required &&
      (!Object.hasOwn(block.settings, parameter.key) || (parameter.options && !parameter.options.includes(String(block.settings[parameter.key])))))) {
      issues.push('Un modèle obligatoire reste à choisir dans les réglages.');
    }
    if (gear && equipmentResourceKind(gear) && target !== 'tone3000') {
      const resource = resources.find(item => item.id === block.resourceId);
      if (!resource || !resourceInstalledForTarget(resource,target)) {
        issues.push('Une capture active nécessite un fichier installé et confirmé.');
      }
      if (resource && resourceRole(resource) === 'unknown') issues.push('Le contenu ampli ou baffle d’une capture doit être précisé.');
    }
  }
  try { assertResourceChain(rig,resources,equipment); assertAdaptationVariant(rig,rig.adaptation?.variant,resources,equipment,target); }
  catch(cause){issues.push(cause instanceof Error?cause.message:String(cause));}
  return [...new Set(issues)];
}

export interface EditHistory { past: Rig[]; future: Rig[] }
export function recordEdit(history: EditHistory, previous: Rig): EditHistory {
  return { past: [...history.past.slice(-79), structuredClone(previous)], future: [] };
}
export function navigateHistory(history: EditHistory, current: Rig, direction: 'undo' | 'redo'): { rig: Rig; history: EditHistory } | undefined {
  const source = direction === 'undo' ? history.past : history.future;
  const next = source.at(-1);
  if (!next || next.id !== current.id) return undefined;
  // A saved revision is never rolled back: revisions are a database concurrency contract.
  const restored = { ...structuredClone(next), revision: current.revision, updatedAt: current.updatedAt };
  return { rig: restored, history: direction === 'undo'
    ? { past: history.past.slice(0, -1), future: [...history.future, structuredClone(current)] }
    : { past: [...history.past, structuredClone(current)], future: history.future.slice(0, -1) } };
}
