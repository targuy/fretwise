import type { DesignTarget, Equipment, Rig, Target } from './domain';

/** A retained PRST is a source document, not evidence that the current effects are native. */
export function inferDesignTarget(rig: Rig): DesignTarget {
  if (rig.blocks.length && rig.blocks.every(block => block.equipmentId.startsWith('tone3000:'))) return 'tone3000';
  if (rig.blocks.length && rig.blocks.every(block => block.equipmentId.startsWith('headrush:'))) return 'headrush';
  if (rig.blocks.length && rig.blocks.every(block => block.equipmentId.startsWith('valeton:'))) return 'valeton';
  return !rig.blocks.length && rig.toneNative ? 'tone3000' : !rig.blocks.length && rig.native ? 'valeton' : 'reference';
}

/** Attach a source without replacing the musical design or its database identity. */
export function withValetonSource(rig: Rig, source: Rig): Rig {
  if (!source.native) throw new Error('Ce rig ne contient pas de source PRST GP-150.');
  return { ...rig, native: structuredClone(source.native) };
}

export function withToneSource(rig: Rig, source: Rig): Rig {
  if (!source.toneNative) throw new Error('Ce rig ne contient pas de source .t3kpreset.');
  return { ...rig, toneNative: structuredClone(source.toneNative) };
}

export function toneExportIssue(rig: Rig): string | undefined {
  if (!rig.toneNative) return 'Associez un fichier .t3kpreset enregistré par TONE3000 pour fournir les captures et la structure du preset.';
  if (!rig.blocks.length || inferDesignTarget(rig) !== 'tone3000') return 'La source TONE3000 est associée. Adaptez les réglages d’une copie à sa chaîne ; ses captures et son routage restent conservés.';
  return undefined;
}

export function isValetonUsableEquipment(equipment: Equipment | undefined): boolean {
  return !!equipment?.id.startsWith('valeton:') && equipment.valetonModel?.usable === true;
}

/** Counts catalogue-qualified models, not empty None records or duplicate donor entries. */
export function valetonUsableModels(equipment: Equipment[], modelIds: string[]): Equipment[] {
  const ids = new Set(modelIds);
  return equipment.filter(item => ids.has(item.id) && isValetonUsableEquipment(item));
}

/** Inspect the editable chain without claiming it describes the immutable source bytes. */
export function valetonChainSummary(rig: Rig, equipment: Equipment[]) {
  const native = rig.blocks.filter(block => block.equipmentId.startsWith('valeton:'));
  const models = new Map(equipment.map(item => [item.id, item]));
  const usable = native.filter(block => isValetonUsableEquipment(models.get(block.equipmentId)));
  return { count: native.length, usable: usable.length, active: usable.filter(block => block.enabled && !block.equipmentId.startsWith('valeton:11:')).length,
    empty: native.filter(block => models.get(block.equipmentId)?.valetonModel?.kind.toLowerCase() === 'none').length };
}

export function valetonExportIssue(rig: Rig, equipment?: Equipment[], referenceReady = false): string | undefined {
  if (!rig.native && !referenceReady) return 'La base GP-150 est indisponible. Vérifiez les références installées dans Mes appareils, ou associez un PRST personnel dans les options avancées.';
  if (!rig.blocks.length || inferDesignTarget(rig) !== 'valeton') return 'Adaptez d’abord une copie de cette conception au GP-150. Le fichier PRST sera créé à partir de cette version adaptée.';
  if (equipment && valetonChainSummary(rig, equipment).active === 0) return 'La chaîne actuelle ne contient aucun modèle GP-150 utilisable et actif. Le volume seul ne suffit pas : choisissez un ampli ou effet puis activez-le, ou adaptez une copie avec les presets de la banque.';
  return undefined;
}

/** The destination slot is explicit; an empty field must never inherit a template slot. */
export function valetonPresetSlot(value: string): number | undefined {
  if (!/^\d{1,3}$/.test(value.trim())) return undefined;
  const slot = Number(value.trim());
  return slot <= 199 ? slot : undefined;
}

/** Device adaptation creates a new library entry; the original can be saved first. */
export function adaptationDraft(rig: Rig, target?: Target): Rig {
  const now = new Date().toISOString();
  return { ...structuredClone(rig), id: crypto.randomUUID(), revision: 0, createdAt: now, updatedAt: now,
    ...(target ? { adaptation: {sourceRigId:rig.id,sourceName:rig.name,sourceRevision:rig.revision,target,adaptedAt:now} } : {}) };
}

export function applicationErrorMessage(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text.replace(/^Error invoking remote method 'rigstudio': Error: /, '');
}
