/** Browse native model choices without creating synthetic equipment or rig identities. */
import { makeBlock } from './domain.js';
import type { Block, Equipment, Setting } from './domain.js';
import { uniqueHeadRushEquipment } from './headrush-models.js';

export interface CatalogueEntry {
  key: string;
  equipment: Equipment;
  label: string;
  collection?: string;
  settings: Record<string, Setting>;
  kind: 'model' | 'files';
  fileSelector?: { key: string; label: string; root: string; fileType: number };
}

/** Expand amp/cab identities; file players remain navigable collections, never invented models. */
export function catalogueEntries(equipment: Equipment[]): CatalogueEntry[] {
  return uniqueHeadRushEquipment(equipment).flatMap<CatalogueEntry>(model => {
    const headrush = model.id.startsWith('headrush:');
    const family = headrush ? model.id.slice('headrush:'.length).replace(/ 2$/, '') : '';
    const selectorKey = ['Amp', 'ReValver Amp'].includes(family) ? 'Type'
      : ['Cab', 'ReValver Cab'].includes(family) ? 'CabType' : undefined;
    const selector = model.parameters.find(parameter => parameter.key === selectorKey);
    const single: Record<string, Setting> = model.parameters.some(parameter => parameter.key === 'Doubling')
      ? { Doubling: false } : {};
    if (selector?.options?.length) {
      return selector.options.map(value => ({
        key: JSON.stringify([model.id, selector.key, value]), equipment: model,
        label: value, collection: model.name, settings: { ...single, [selector.key]: value },
        kind: 'model' as const,
      }));
    }
    const fileSelectors = model.fileSelectors ?? [];
    const fileKeys = new Set(fileSelectors.map(parameter => parameter.key));
    const primaryFiles = fileSelectors.filter(parameter => !parameter.key.endsWith('2') ||
      !fileKeys.has(parameter.key.slice(0, -1)));
    if (primaryFiles.length) {
      return primaryFiles.map(fileSelector => ({
        key: JSON.stringify([model.id, 'files', fileSelector.key]), equipment: model,
        label: model.name, collection: model.name, settings: { ...single }, kind: 'files' as const,
        fileSelector: { ...fileSelector },
      }));
    }
    return [{ key: model.id, equipment: model, label: model.name, settings: {}, kind: 'model' as const }];
  });
}

/** Materialize the explicitly selected model while preserving its native equipment ID. */
export function makeCatalogueBlock(entry: CatalogueEntry): Block {
  const block = makeBlock(entry.equipment);
  return { ...block, name: entry.label, settings: { ...block.settings, ...entry.settings } };
}
