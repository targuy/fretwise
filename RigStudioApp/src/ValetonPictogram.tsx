import type { Equipment } from './domain';
import { valetonArtwork, valetonModule, VALETON_MODULES } from './valeton-art';

// Native PRST module order; NR is first in the user's screenshot, but module 5 in files.
const stems = ['pre150', 'wah150', 'dst150', 'NAM', 'amp150', 'nr150', 'cab150', 'eq150', 'mod150', 'dly150', 'rvb150', 'vol150'] as const;
const assets = import.meta.glob<string>('./assets/valeton-gp150/*.png', {
  eager: true, query: '?url', import: 'default',
});
const modelAssets = import.meta.glob<string>('./assets/valeton-models/*.png', {
  eager: true, query: '?url', import: 'default',
});

/** Match native identities only, never translated labels or user-authored rig names. */
export function hasValetonPictogram(equipment?: Equipment): boolean {
  return valetonModule(equipment) !== undefined;
}

/** Original Valeton artwork bundled locally; an empty model is never shown as active. */
export function ValetonPictogram({ equipment, enabled = true, className = '' }: {
  equipment?: Equipment; enabled?: boolean; className?: string;
}) {
  if (!hasValetonPictogram(equipment)) return null;
  const module = valetonModule(equipment)!;
  const active = enabled && equipment!.valetonModel?.kind.toLowerCase() !== 'none';
  const state = active ? 'on' : 'off';
  const artwork = valetonArtwork(equipment);
  if (artwork) return <img className={`valeton-pictogram valeton-model-pictogram ${className}`}
    src={modelAssets[`./assets/valeton-models/${artwork.file}`]}
    alt={`Valeton ${artwork.label}`} title={[artwork.label, artwork.origin].filter(Boolean).join(' · ')}
    data-valeton-module={VALETON_MODULES[module]} data-valeton-art={artwork.key} data-valeton-id={equipment!.id}
    data-state={state} draggable={false}/>;
  const src = assets[`./assets/valeton-gp150/${stems[module]}_${state}.png`];
  return <img className={`valeton-pictogram ${className}`} src={src}
    alt={`GP-150 ${VALETON_MODULES[module]}`} title={`Valeton · ${equipment!.name}`}
    data-valeton-module={VALETON_MODULES[module]} data-valeton-id={equipment!.id} data-state={state} draggable={false}/>;
}
