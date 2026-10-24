import type { Equipment } from './domain';

// Native PRST module order; NR is first in the user's screenshot, but module 5 in files.
const modules = ['PRE', 'WAH', 'DST', 'NAM', 'AMP', 'NR', 'CAB', 'EQ', 'MOD', 'DLY', 'RVB', 'VOL'] as const;
const stems = ['pre150', 'wah150', 'dst150', 'NAM', 'amp150', 'nr150', 'cab150', 'eq150', 'mod150', 'dly150', 'rvb150', 'vol150'] as const;
const assets = import.meta.glob<string>('./assets/valeton-gp150/*.png', {
  eager: true, query: '?url', import: 'default',
});

/** Match native identities only, never translated labels or user-authored rig names. */
export function hasValetonPictogram(equipment?: Equipment): boolean {
  return /^valeton:(?:[0-9]|1[01]):\d+$/.test(equipment?.id ?? '');
}

/** Original Valeton artwork bundled locally; an empty model is never shown as active. */
export function ValetonPictogram({ equipment, enabled = true, className = '' }: {
  equipment?: Equipment; enabled?: boolean; className?: string;
}) {
  if (!hasValetonPictogram(equipment)) return null;
  const module = Number(equipment!.id.split(':')[1]);
  const active = enabled && equipment!.valetonModel?.kind.toLowerCase() !== 'none';
  const state = active ? 'on' : 'off';
  const src = assets[`./assets/valeton-gp150/${stems[module]}_${state}.png`];
  return <img className={`valeton-pictogram ${className}`} src={src}
    alt={`GP-150 ${modules[module]}`} title={`Valeton · ${equipment!.name}`}
    data-valeton-module={modules[module]} data-state={state} draggable={false}/>;
}
