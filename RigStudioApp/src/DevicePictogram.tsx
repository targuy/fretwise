import type { Equipment, Setting } from './domain';
import { headrushArtwork } from './headrush-art';
import { HeadRushPictogram } from './HeadRushPictogram';
import { hasValetonPictogram, ValetonPictogram } from './ValetonPictogram';

export function hasDevicePictogram(equipment?: Equipment): boolean {
  return hasValetonPictogram(equipment) || !!headrushArtwork(equipment);
}

export function DevicePictogram({equipment, settings, enabled = true, className = ''}: {
  equipment?: Equipment; settings?: Record<string, Setting>; enabled?: boolean; className?: string;
}) {
  const classes = `device-pictogram ${className}`;
  return hasValetonPictogram(equipment)
    ? <ValetonPictogram equipment={equipment} enabled={enabled} className={classes}/>
    : <HeadRushPictogram equipment={equipment} settings={settings} enabled={enabled} className={classes}/>;
}
