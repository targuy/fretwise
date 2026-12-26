import type { Block, Rig } from './domain';

export const HEADRUSH_ORDER_ERROR = 'Ordre ou routage HeadRush différent de la chaîne affichée. Aucun envoi autorisé. Refaire l’aperçu avec le moteur à jour.';
export interface HeadRushPlacement { slot: number; module: string }
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** A serial write plan must preserve every displayed block, including bypassed effects. */
export function headrushOrderedPlacements(preview: unknown, modules: string[]): HeadRushPlacement[] | null {
  if (!object(preview) || !Array.isArray(preview.placements) || !Array.isArray(preview.steps) ||
      modules.length < 1 || modules.length > 14 || preview.placements.length !== modules.length) return null;
  const routing = preview.steps.filter(step => object(step) && step.kind === 'routing');
  if (routing.length !== 1 || !object(routing[0]) || routing[0].path !== '/Evil/Engine/Patch/Chain' ||
      routing[0].method !== null || !object(routing[0].payload) || routing[0].payload.Routing !== 0) return null;
  const placements: HeadRushPlacement[] = [];
  for (let index = 0; index < modules.length; index++) {
    const placement: unknown = preview.placements[index];
    if (!object(placement) || placement.slot !== index + 1 || placement.module !== modules[index]) return null;
    placements.push({slot: index + 1, module: modules[index]});
  }
  return placements;
}

/** Render actual planned positions; source blocks supply only names and edited controls. */
export function headrushPreviewRows(preview: unknown, rig: Rig): (HeadRushPlacement & {block: Block})[] {
  if (!object(preview)) return [];
  const omitted = new Set(Array.isArray(preview.omittedBlocks) ? preview.omittedBlocks.flatMap(value =>
    object(value) && typeof value.id === 'string' ? [value.id] : []) : []);
  const blocks = rig.blocks.filter(block => !omitted.has(block.id));
  if (blocks.some(block => !block.equipmentId.startsWith('headrush:'))) return [];
  const placements = headrushOrderedPlacements(preview, blocks.map(block => block.equipmentId.slice('headrush:'.length)));
  return placements?.map((placement, index) => ({...placement, block: blocks[index]})) ?? [];
}
