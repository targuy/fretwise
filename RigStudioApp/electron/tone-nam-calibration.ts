/** Inspect only the active immutable NAM in a native preset. Never select a cached alternative by name. */
import { createHash } from 'node:crypto';
import type { ToneResource } from '../src/domain.js';
import { inspectNamCalibration } from './nam-calibration.js';
import { canonicalToneUrl } from './tone3000.js';
import { getToneProperty, parseTonePreset, type ToneTree } from './tone-preset.js';

export function inspectEmbeddedNamCalibration(bytes: Uint8Array): { blockId: string; resource: ToneResource }[] {
  const document = parseTonePreset(bytes), results: { blockId: string; resource: ToneResource }[] = [];
  const visit = (node: ToneTree) => {
    if (node.type === 'ChainBlock' && getToneProperty(node, 'type') === 'nam') {
      const nativeId = getToneProperty(node, 'id'), active = getToneProperty(node, 'activeModelId');
      if (typeof nativeId !== 'string' || active === undefined) return;
      const blockId = `tone-${createHash('sha256').update(nativeId).digest('hex').slice(0, 32)}`;
      const caches = node.children.filter(child => child.type === 'ModelCache');
      const selected = caches.flatMap(cache => cache.children).filter(child => child.type === 'CachedModel' && String(getToneProperty(child, 'modelId')) === String(active));
      if (selected.length !== 1) return;
      const data = selected[0].properties.filter(property => property.name === 'data');
      if (data.length !== 1 || data[0].value.type !== 'binary') return;
      const model = data[0].value.data;
      let tone: Record<string, unknown> = {};
      const raw = getToneProperty(node, 'toneJson');
      if (typeof raw === 'string' && raw.length <= 100_000) {
        try { const parsed: unknown = JSON.parse(raw); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) tone = parsed as Record<string, unknown>; }
        catch { /* Optional author text does not prevent inspection of the active exact binary. */ }
      }
      let url = '';
      try { url = canonicalToneUrl(tone.url).url; } catch { /* A local capture need not have a public page. */ }
      const description = typeof tone.description === 'string' ? tone.description.slice(0, 20000) : '';
      const calibration = inspectNamCalibration(model, url ? { description, url } : undefined);
      results.push({ blockId, resource: { id: `embedded:${calibration.sha256!}`, kind: 'nam',
        name: typeof tone.title === 'string' ? tone.title.slice(0, 160) : blockId, url, description,
        localFile: { sha256: calibration.sha256!, byteLength: model.length, fileName: `${blockId}.nam`, format: 'nam' },
        metadata: { source: 'tone3000-preset', embedded: true, namCalibration: calibration },
        bindings: [], retrievedAt: new Date().toISOString() } });
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(document.root);
  return results;
}
