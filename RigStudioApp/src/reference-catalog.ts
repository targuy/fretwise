/** Device catalogues supply musical identities, never availability or native export settings. */
import headrush from '../electron/headrush-catalog.json';
import valeton from '../electron/valeton-catalog.json';
import illustrations from './assets/generic-illustrated/manifest.json';
import persistedIds from './reference-catalog-ids.json';
import type { Equipment, Parameter, Setting } from './domain.js';
import { HEADRUSH_REFERENCE_IDENTITIES, VALETON_LEGACY_IDENTITIES,
  PHYSICAL_REFERENCE_ALIASES } from './reference-identities.js';
import { valetonReferenceIdentity } from './valeton-reference-identities.js';

export interface ReferenceModelSource {
  target: 'headrush' | 'valeton';
  equipmentId: string;
  name: string;
  selector?: { key: string; value: string };
  source: string;
}
export interface ReferenceModelCoverage extends ReferenceModelSource { referenceId: string }
interface Candidate {
  identity: string; legacyId?: string; name: string; manufacturer: string; category: string;
  parameters: Parameter[]; description: string; artKey?: string; sources: ReferenceModelSource[];
}
interface HeadRushParameter {
  name: string; type: string; minimum?: number; maximum?: number; default?: Setting;
  options?: string[]; file_type?: number; normalize_algo?: number;
}
interface HeadRushModel {
  module: string; category: string; params: HeadRushParameter[]; order: string[]; labels: string[];
}

const slug = (value: string): string => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\+/g, '-plus-').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const identity = (value: string): string => slug(PHYSICAL_REFERENCE_ALIASES[value] ?? value);
// Display corrections must never rename a reference already stored in a personal rig.
const historicalIds: Readonly<Record<string, string>> = persistedIds;
export const referenceSourceKey = (source: Pick<ReferenceModelSource, 'equipmentId' | 'selector'>): string =>
  source.equipmentId + (source.selector ? `|${source.selector.value}` : '');
const controlsNote = 'Cibles musicales relatives /10. Réglages natifs déterminés séparément à l’adaptation.';
const relative = (key: string, label: string, fraction: number): Parameter => ({
  key: slug(key), label, default: Math.round(Math.max(0, Math.min(1, fraction)) * 100) / 10,
  min: 0, max: 10, step: 0.1, unit: '/10',
});

const HEADRUSH_CATEGORIES: Record<string, string> = {
  Amp: 'Amplificateur', Cab: 'Baffle', Compressor: 'Compresseur', Eq: 'Égaliseur',
  Reverb: 'Réverbération', Delay: 'Delay', Dynamics: 'Dynamique', Utility: 'Gate',
  Overdrive: 'Overdrive', Distortion: 'Distorsion', Filter: 'Filtre', Chorus: 'Modulation',
  Phaser: 'Modulation', Vib: 'Modulation', Pitch: 'Pitch', Rhythmic: 'Rythmique',
  Synth: 'Synthèse', Vocal: 'Voix', 'FX-Loop': 'Boucle externe', Unreleased: 'Effet',
};
export const REFERENCE_CATEGORY_ART_KEYS: Readonly<Record<string, string>> = {
  Gate: 'block:Gate', Compresseur: 'block:Gray Comp', Wah: 'block:Black Wah',
  Boost: 'block:White Boost', Overdrive: 'block:Green JRC-OD', Distorsion: 'block:D1 Dist',
  Fuzz: 'block:Tri Fuzz', Modulation: 'block:Chorus', Delay: 'block:Dyn Delay',
  Réverbération: 'block:Eleven Reverb', Égaliseur: 'block:G EQ',
  Amplificateur: 'block:Amp', Baffle: 'block:Cab', 'Capture NAM': 'block:Neural Amp Modeler',
  IR: 'block:IR', Filtre: 'block:AIR Filter', Pitch: 'block:Wham',
  Dynamique: 'block:Auto Swell', Rythmique: 'block:Splicer', Synthèse: 'block:Hybrid',
  Voix: 'block:Vocal Harmony', 'Boucle externe': 'block:FX-Loop', Effet: 'block:Ring Mod',
  Simulation: 'block:Acoust Sim',
};
const art = (key: string | undefined, category: string): string | undefined => {
  const candidate = key && Object.hasOwn(illustrations.assets, key) ? key : REFERENCE_CATEGORY_ART_KEYS[category];
  return candidate && Object.hasOwn(illustrations.assets, candidate) ? candidate : undefined;
};

function headrushParameters(model: HeadRushModel, selector?: string): Parameter[] {
  const doubled = model.params.some(parameter => parameter.name === 'Doubling');
  return model.params.flatMap(parameter => {
    const key = parameter.name;
    if (key === selector || key === 'On' || parameter.file_type !== undefined ||
        ['Doubling', 'DoubleMode', 'StereoAmp', 'In-Bus', 'Out-Bus'].includes(key) ||
        doubled && key.endsWith('2') && model.params.some(other => other.name === key.slice(0, -1))) return [];
    const index = model.order.indexOf(key);
    // Captured amp labels describe one selected model, not every variant in the selector.
    const label = model.category === 'Amp' ? key : model.labels[index] || key;
    if (parameter.type === 'boolean') return [{ key: slug(key), label, default: Boolean(parameter.default) }];
    if (parameter.options?.length) return [{ key: slug(key), label,
      default: parameter.options[Number(parameter.default)] ?? parameter.options[0], options: parameter.options }];
    if (!['integer', 'number'].includes(parameter.type) ||
        !Number.isFinite(parameter.minimum) || !Number.isFinite(parameter.maximum)) return [];
    const min = parameter.minimum!, max = parameter.maximum!;
    if (min === max) return [];
    // HeadRush continuous defaults are normalized; integer defaults are display values.
    const fraction = parameter.type === 'number' ? Number(parameter.default ?? 0.5)
      : (Number(parameter.default ?? min) - min) / (max - min);
    return [relative(key, label, Number.isFinite(fraction) ? fraction : 0.5)];
  });
}

function headrushCandidates(): Candidate[] {
  const models = headrush.blocks as HeadRushModel[];
  const names = new Set(models.map(model => model.module));
  const loaders = new Set(['IR', 'IR (1024)', 'Neural Amp Modeler', 'Amp Clone', 'Pedal Clone', 'SuperClone', 'C-Verb']);
  return models.flatMap(model => {
    const family = model.module.endsWith(' 2') && names.has(model.module.slice(0, -2))
      ? model.module.slice(0, -2) : model.module;
    if (loaders.has(family)) return [];
    const selector = model.category === 'Amp' ? 'Type' : model.category === 'Cab' ? 'CabType' : undefined;
    const choices = selector ? model.params.find(parameter => parameter.name === selector)?.options : undefined;
    // Missing metadata on the second slot must not erase the qualified first slot.
    const canonical = models.find(other => other.module === family) ?? model;
    const options = choices ?? (selector ? canonical.params.find(parameter => parameter.name === selector)?.options : undefined);
    return (options ?? [undefined]).map(value => {
      const label = value ?? family, documented = HEADRUSH_REFERENCE_IDENTITIES[label];
      const category = model.category === 'Distortion' && /Fuzz/.test(family) ? 'Fuzz'
        : model.category === 'Filter' && /Wah/.test(family) ? 'Wah'
        : HEADRUSH_CATEGORIES[model.category] ?? 'Effet';
      const source = documented?.source ?? 'RigStudioApp/electron/headrush-catalog.json';
      return {
        identity: documented ? identity(documented.identity ?? `${documented.manufacturer} ${documented.name}`)
          : slug(`headrush ${family} ${value ?? ''}`),
        legacyId: documented?.legacyId, name: documented?.name ?? label,
        manufacturer: documented?.manufacturer ?? 'HeadRush', category,
        description: documented?.original ? `Modèle original ${documented.manufacturer} : ${documented.name}. Aucun équivalent matériel revendiqué. ${controlsNote}`
          : documented ? `Référence publiée par HeadRush : ${documented.manufacturer} ${documented.name}. ${controlsNote}`
          : `Référence de modèle ${family}${value ? ` : ${value}` : ''}, catalogue HeadRush. ${controlsNote}`,
        parameters: headrushParameters(canonical, selector),
        artKey: art(value ? `${model.category === 'Amp' ? 'amp' : 'cab'}:${value}` : `block:${family}`, category),
        sources: [{ target: 'headrush' as const, equipmentId: `headrush:${model.module}`,
          name: value ? `${family} · ${value}` : family,
          ...(selector && value ? { selector: { key: selector, value } } : {}), source }],
      };
    });
  });
}

function valetonCategory(model: (typeof valeton.models)[number]): string {
  if (model.module === 4) return 'Amplificateur';
  if (model.module === 6) return 'Baffle';
  if (model.module === 7) return 'Égaliseur';
  if (model.module === 8) return ['Auto Swell', 'Hold', 'Freeze'].includes(model.name) ? 'Dynamique' : 'Modulation';
  if (model.module === 9) return 'Delay';
  if (model.module === 10) return 'Réverbération';
  if (model.module === 11) return 'Dynamique';
  return ({ Comp: 'Compresseur', Boost: 'Boost', OD: 'Overdrive', Fuzz: 'Fuzz',
    Distortion: 'Distorsion', 'Bass Drive': 'Overdrive', 'Bass Preamp': 'Overdrive',
    Filter: 'Filtre', 'Auto Filter': 'Filtre', Pitch: 'Pitch', Sim: 'Simulation', Wah: 'Wah', Gate: 'Gate',
  } as Record<string, string>)[model.kind] ?? 'Effet';
}

function valetonCandidates(): Candidate[] {
  return valeton.models.flatMap(model => {
    if (model.kind === 'None' || model.module === 3 ||
        model.module === 6 && model.uid >= 0x0a100000 && model.uid <= 0x0a100013) return [];
    const origin = model.origin.split('\n')[0].trim();
    const physical = origin && origin !== '/' && !/^Original\b/i.test(origin) && /^[A-Za-z]/.test(origin);
    // Amp labels carry channel/input distinctions even when the manufacturer origin is identical.
    // Never derive an existing ID from whether another model happens to share its origin.
    const amplifierVariant = model.module === 4;
    const canonical = PHYSICAL_REFERENCE_ALIASES[origin] ?? origin;
    const legacyId = !amplifierVariant ? VALETON_LEGACY_IDENTITIES[origin] : undefined;
    const presentation = valetonReferenceIdentity(model);
    const category = valetonCategory(model);
    return [{
      identity: amplifierVariant ? slug(`valeton amp ${model.name}`) : physical ? identity(canonical)
        : slug(`valeton ${model.kind} ${model.name}`), legacyId,
      name: presentation.name, manufacturer: presentation.manufacturer, category,
      description: `${presentation.physical ? `Référence fabricant : ${presentation.manufacturer} ${presentation.name}. `
        : `Modèle Valeton : ${presentation.name}. Aucun équivalent matériel documenté. `}${controlsNote}`,
      parameters: model.parameters.filter(parameter => [0, 1, 2].includes(parameter.widget) &&
        parameter.name.toLowerCase() !== 'sync' && parameter.maximum > parameter.minimum).map(parameter =>
        parameter.widget === 1 && parameter.minimum === 0 && parameter.maximum === 1
          ? { key: slug(parameter.name), label: parameter.name, default: Boolean(parameter.value) }
          : relative(parameter.name, parameter.name, (parameter.value - parameter.minimum) / (parameter.maximum - parameter.minimum))),
      artKey: art(undefined, category),
      sources: [{ target: 'valeton' as const, equipmentId: `valeton:${model.module}:${model.uid}`,
        name: model.name,
        source: presentation.source }],
    }];
  });
}

/** Every source identity is accounted for, including repeated native slots and model selectors. */
export function buildReferenceCatalog(legacy: Equipment[]): {
  equipment: Equipment[]; coverage: ReferenceModelCoverage[]; artKeys: Record<string, string>;
} {
  const equipment = legacy.map(model => ({ ...model }));
  const byId = new Map(equipment.map(model => [model.id, model]));
  const identities = new Map<string, Equipment>();
  const coverage: ReferenceModelCoverage[] = [], artKeys: Record<string, string> = {};
  for (const candidate of [...headrushCandidates(), ...valetonCandidates()]) {
    const persistedId = historicalIds[referenceSourceKey(candidate.sources[0])];
    let model = persistedId ? byId.get(persistedId)
      : candidate.legacyId ? byId.get(candidate.legacyId) : identities.get(candidate.identity);
    if (!model) {
      const id = persistedId ?? `ref-${candidate.identity}`;
      if (byId.has(id)) throw new Error(`Identité de référence ambiguë : ${id}`);
      model = { id, name: candidate.name, manufacturer: candidate.manufacturer, category: candidate.category,
        description: candidate.description, parameters: candidate.parameters, targets: [] };
      byId.set(id, model); equipment.push(model);
    }
    identities.set(candidate.identity, model);
    // Human-readable source names are searchable; protocol IDs stay in evidence metadata.
    const aliases = candidate.sources.map(source => `${source.target === 'headrush' ? 'HeadRush' : 'Valeton'} : ${source.name}.`);
    for (const alias of aliases) if (!model.description.includes(alias)) model.description += ` ${alias}`;
    model.referenceSources = [...(model.referenceSources ?? []), ...candidate.sources];
    for (const source of candidate.sources) coverage.push({ ...source, referenceId: model.id });
    if (candidate.artKey && !artKeys[model.id]) artKeys[model.id] = candidate.artKey;
  }
  return { equipment, coverage, artKeys };
}
