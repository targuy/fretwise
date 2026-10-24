import type { Rig } from './domain';

/** Keep the master and opaque source routing boundaries fixed; move audio blocks. */
export function canMoveBlock(rig: Rig, id: string, delta: number): boolean {
  const index = rig.blocks.findIndex(block => block.id === id), next = index + delta;
  if (index < 0 || Math.abs(delta) !== 1 || next < 0 || next >= rig.blocks.length) return false;
  const a = rig.blocks[index], b = rig.blocks[next];
  if (a.equipmentId.startsWith('tone3000:') || b.equipmentId.startsWith('tone3000:')) {
    return a.equipmentId !== 'tone3000:master' && b.equipmentId !== 'tone3000:master'
      && !!a.toneOrderGroup && a.toneOrderGroup === b.toneOrderGroup;
  }
  return true;
}

export function moveRigBlock(rig: Rig, id: string, delta: number): Rig {
  if (!canMoveBlock(rig, id, delta)) return rig;
  const blocks = [...rig.blocks], index = blocks.findIndex(block => block.id === id);
  [blocks[index], blocks[index + delta]] = [blocks[index + delta], blocks[index]];
  return { ...rig, blocks };
}
