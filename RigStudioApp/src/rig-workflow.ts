import type { DesignTarget, Rig } from './domain';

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

export function valetonExportIssue(rig: Rig): string | undefined {
  if (!rig.native) return 'Associez un PRST source ci-dessous. Un preset déjà présent dans la banque peut être réutilisé.';
  if (!rig.blocks.length || inferDesignTarget(rig) !== 'valeton') return 'Le PRST source est associé. Adaptez maintenant la chaîne pour le GP-150 : les références musicales ne sont pas des modèles natifs Valeton.';
  return undefined;
}

/** Device adaptation creates a new library entry; the original can be saved first. */
export function adaptationDraft(rig: Rig): Rig {
  const now = new Date().toISOString();
  return { ...structuredClone(rig), id: crypto.randomUUID(), revision: 0, createdAt: now, updatedAt: now };
}

export function applicationErrorMessage(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text.replace(/^Error invoking remote method 'rigstudio': Error: /, '');
}
