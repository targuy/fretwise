import manifest from './assets/headrush/manifest.json';
import type { Equipment, Setting } from './domain';

type Artwork = { file: string; sourcePath: string; sha256: string; bytes: number };
const assets: Readonly<Record<string, Artwork>> = manifest.assets;

/** Follow the device's Remote Editor mapping, using explicit native settings only. */
export function headrushArtKey(equipment?: Pick<Equipment, 'id'>, settings: Record<string, Setting> = {}): string | undefined {
  if (!equipment?.id.startsWith('headrush:')) return undefined;
  const module = equipment.id.slice('headrush:'.length).replace(/ 2$/, '');
  const base = `block:${module}`;
  if (!Object.hasOwn(assets, base)) return undefined;
  if (['Amp', 'ReValver Amp'].includes(module) && typeof settings.Type === 'string') {
    const key = `amp:${settings.Type}`;
    if (Object.hasOwn(assets, key)) return key;
  }
  if (['Cab', 'ReValver Cab'].includes(module) && typeof settings.CabType === 'string') {
    const key = `cab:${settings.CabType}`;
    if (Object.hasOwn(assets, key)) return key;
  }
  if (['Amp Clone', 'Pedal Clone'].includes(module)) {
    if (settings.CloneType === 0 || settings.CloneType === 1) return 'block:Amp Clone';
    if (settings.CloneType === 2) return 'block:Pedal Clone';
  }
  return base;
}

export function headrushArtwork(equipment?: Pick<Equipment, 'id'>, settings?: Record<string, Setting>): {key: string; file: string} | undefined {
  const key = headrushArtKey(equipment, settings);
  return key ? {key, file: assets[key].file} : undefined;
}
