import type { Equipment, Setting } from './domain';
import { headrushArtwork } from './headrush-art';

const images = import.meta.glob<string>('./assets/headrush/*.webp', {
  eager: true, query: '?url', import: 'default',
});

/** Original device artwork. Bypass is a display filter, never a modified source image. */
export function HeadRushPictogram({ equipment, settings, enabled = true, className = '' }: {
  equipment?: Equipment; settings?: Record<string, Setting>; enabled?: boolean; className?: string;
}) {
  const artwork = headrushArtwork(equipment, settings);
  if (!artwork) return null;
  return <img className={`headrush-pictogram ${className}`}
    src={images[`./assets/headrush/${artwork.file}`]} alt={`HeadRush · ${artwork.key.slice(artwork.key.indexOf(':') + 1)}`}
    title={equipment!.name} data-headrush-art={artwork.key} data-state={enabled ? 'on' : 'off'} draggable={false}/>;
}
