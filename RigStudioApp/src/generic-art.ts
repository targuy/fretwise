import manifest from './assets/generic-illustrated/manifest.json';
import type { Equipment } from './domain';
import { REFERENCE_DERIVED_ART_KEYS } from './catalog.js';
import { REFERENCE_CATEGORY_ART_KEYS } from './reference-catalog.js';
import { HEADRUSH_REFERENCE_IDENTITIES } from './reference-identities.js';

const assets: Readonly<Record<string, { file: string }>> = manifest.assets;
export const GENERIC_ART_CHOICES = Object.keys(assets).sort().map(key => {
  const nativeName = key.replace(/^[^:]+:/, '');
  const reference = HEADRUSH_REFERENCE_IDENTITIES[nativeName];
  return { key, label: reference ? `${reference.manufacturer} ${reference.name}` : nativeName };
});
export function isGenericArtKey(value: unknown): value is string {
  return typeof value === 'string' && Object.hasOwn(assets, value);
}

/** Visual references only: these associations never select a native model or its settings. */
export const GENERIC_ART_KEYS: Readonly<Record<string, string>> = {
  ...REFERENCE_DERIVED_ART_KEYS,
  'boss-ns2': 'block:Gate',
  'mxr-dynacomp': 'block:Gray Comp',
  'keeley-compressor-plus': 'block:Budda Comp',
  'dunlop-crybaby': 'block:Black Wah',
  'ibanez-ts808': 'block:Green JRC-OD',
  'boss-bd2': 'block:B2 Drive',
  'klon-centaur': 'block:K Drive',
  'proco-rat2': 'block:Black Op',
  'boss-ds1': 'block:D1 Dist',
  'ehx-big-muff': 'block:Tri Fuzz',
  'dunlop-fuzz-face': 'block:Round Fuzz',
  'mxr-phase90': 'block:Orange Phaser',
  'ehx-small-clone': 'block:Chorus',
  'boss-ce2': 'block:C2 Chorus',
  'boss-tr2': 'block:Tremolo',
  'mxr-carboncopy': 'block:M104 Analog Delay',
  'boss-dd3': 'block:Dyn Delay',
  'strymon-blue-sky': 'block:Shimmer',
  'boss-ge7': 'block:G EQ',
  'fender-twin-reverb': 'amp:67 Black Duo',
  'vox-ac30': 'amp:66 AC Hi Boost',
  'marshall-jcm800': 'amp:82 Lead 800 100W',
  'soldano-slo100': 'amp:89 SL-100 Drive',
  'mesa-dual-rectifier': 'amp:92 Treadplate Modern',
  'marshall-1960a': 'cab:4x12 Green 25W',
  'nam-player': 'block:Neural Amp Modeler',
  'ir-loader': 'block:IR',
};

const CATEGORY_ART_KEYS: Readonly<Record<string, string>> = {
  ...REFERENCE_CATEGORY_ART_KEYS,
  Gate: 'block:Gate', Compresseur: 'block:Gray Comp', Wah: 'block:Black Wah',
  Overdrive: 'block:Green JRC-OD', Distorsion: 'block:D1 Dist', Fuzz: 'block:Tri Fuzz',
  Modulation: 'block:Chorus', Delay: 'block:Dyn Delay', Réverbération: 'block:Eleven Reverb',
  Égaliseur: 'block:G EQ', Amplificateur: 'block:Amp', Baffle: 'block:Cab',
  'Capture NAM': 'block:Neural Amp Modeler', IR: 'block:IR',
};

/** Generic equipment only. Native identities and targets always retain their own artwork. */
export function genericArtKey(equipment?: Pick<Equipment, 'id' | 'category' | 'targets'>, selected?: string): string | undefined {
  if (!equipment || equipment.targets.length > 0) return undefined;
  const id = equipment.id.replace(/^reference:/, '');
  if (id.includes(':')) return undefined;
  if (isGenericArtKey(selected)) return selected;
  // HeadRush has no tuner illustration; retain the existing schematic for that reference.
  if (id === 'boss-tu3') return undefined;
  const key = GENERIC_ART_KEYS[id] ?? CATEGORY_ART_KEYS[equipment.category];
  return key && Object.hasOwn(assets, key) ? key : undefined;
}

export function genericArtwork(equipment?: Pick<Equipment, 'id' | 'category' | 'targets'>, selected?: string): { key: string; file: string } | undefined {
  const key = genericArtKey(equipment, selected);
  return key ? { key, file: assets[key].file } : undefined;
}
