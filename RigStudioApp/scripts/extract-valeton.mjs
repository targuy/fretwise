/** Extract factual parameter bindings, without vendor prose, images, or binary presets. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const source = process.argv[2] || 'C:/Program Files/Valeton Suite/Valeton Suite/data/flutter_assets/assets/data/module150_data.json';
const raw = readFileSync(source);
const catalog = JSON.parse(raw.toString('utf8'));
const models = catalog.modules.flatMap(group => group.module.map(model => ({
  module: group.moduleId, moduleName: group.name, uid: model.fxid, name: model.name,
  origin: model.origin, kind: model.type,
  parameters: model.alg.map(p => ({
    index: Number(p.algId), name: p.name, minimum: Number(p.min), maximum: Number(p.max),
    step: Number(p.step), value: Number(p.defaultValue), widget: Number(p.widgetType),
    sync: Number(p.sync ?? -1),
  })),
})));
const output = new URL('../electron/valeton-catalog.json', import.meta.url);
writeFileSync(output, JSON.stringify({
  schema: 1, source: 'Valeton Suite module150_data.json',
  sourceSha256: createHash('sha256').update(raw).digest('hex'), models,
}));
console.log(`Extracted ${models.length} factual model definitions; no preset data included.`);
