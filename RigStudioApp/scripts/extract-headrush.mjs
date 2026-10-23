/** Project-owned device observations reduced to factual native parameter contracts. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const source = process.argv[2] || new URL('../../data/devices/headrush-core/catalog/5.2.0.2a405ee.json', import.meta.url);
const raw = readFileSync(source), catalog = JSON.parse(raw.toString('utf8'));
const blocks = catalog.moduleTypes.flatMap(module => {
  const match = catalog.blocks.find(block => block.name === module.replaceAll(' ', '_'));
  if (!match) return [];
  const base = module.replace(/ 2$/, '');
  const category = Object.entries(catalog.categoryBlocks).find(([, names]) => names.includes(base))?.[0] || 'Autre';
  return [{ module, category, params: match.params.filter(p =>
    (match.order.includes(p.name) || p.name === 'On' || p.file_type !== undefined) && !p.read_only),
    order: match.order, labels: match.labels }];
});
writeFileSync(new URL('../electron/headrush-catalog.json', import.meta.url), JSON.stringify({
  schema: 1, appVersion: catalog.appVersion, product: catalog.product,
  sourceSha256: createHash('sha256').update(raw).digest('hex'), blocks,
}));
console.log(`Extracted ${blocks.length} HeadRush native model contracts.`);
