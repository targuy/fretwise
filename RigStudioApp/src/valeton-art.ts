import manifest from './assets/valeton-models/manifest.json';
import correspondence from './valeton-art-catalog.json';
import type { Equipment } from './domain';

export const VALETON_MODULES = ['PRE', 'WAH', 'DST', 'NAM', 'AMP', 'NR', 'CAB', 'EQ', 'MOD', 'DLY', 'RVB', 'VOL'] as const;

interface ModelArtwork {
  file: string;
  label: string;
  modelName: string;
  module: string;
  kind: string;
}

const models: Readonly<Record<string, ModelArtwork>> = manifest.assets;
const byId = new Map<string, { key: string; asset: ModelArtwork; origin: string }>();
for (const [id, mapping] of Object.entries(correspondence.entries)) {
  const key = mapping.key;
  const asset = models[key];
  // A photographed personal IR label is not a portable description of a device slot.
  if (asset?.kind !== 'native-model') continue;
  byId.set(id, { key, asset, origin: mapping.origin });
}

/** The native module and UID are authoritative; rig names never choose artwork. */
export function valetonModule(equipment?: Pick<Equipment, 'id'>): number | undefined {
  const match = /^valeton:([0-9]|1[01]):\d+$/.exec(equipment?.id ?? '');
  return match ? Number(match[1]) : undefined;
}

/** Exact catalog correspondence only. Unsupported models retain their module pictogram. */
export function valetonArtwork(equipment?: Pick<Equipment, 'id'>): { key: string; file: string; label: string; origin?: string } | undefined {
  if (valetonModule(equipment) === undefined) return undefined;
  const match = byId.get(equipment!.id);
  return match ? { key: match.key, file: match.asset.file, label: match.asset.label, origin: match.origin } : undefined;
}
