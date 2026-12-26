import type { Equipment } from './domain';
import { genericArtwork } from './generic-art';

const images = import.meta.glob<string>('./assets/generic-illustrated/*.png', {
  eager: true, query: '?url', import: 'default',
});

/** Bundled illustrations for conceptual equipment; original device artwork stays untouched. */
export function GenericPictogram({ equipment, enabled = true, className = '', genericArtKey }: {
  equipment?: Equipment; enabled?: boolean; className?: string; genericArtKey?: string;
}) {
  const artwork = genericArtwork(equipment, genericArtKey);
  if (!artwork) return null;
  return <img className={`generic-pictogram ${className}`}
    src={images[`./assets/generic-illustrated/${artwork.file}`]} alt={equipment!.name}
    title={equipment!.name} data-generic-art={artwork.key}
    data-state={enabled ? 'on' : 'off'} draggable={false}/>;
}
