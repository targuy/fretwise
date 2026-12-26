/** Explicit developer smoke: one paid AI call, one user-requested Tone bookmark; no device access. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { aiStatus, generateRig } from '../electron/ai.js';
import { importTone } from '../electron/tone3000.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';

mkdirSync('artifacts', { recursive: true });
const tone = await importTone('https://www.tone3000.com/tones/soldano-slo100-90311');
writeFileSync('artifacts/tone-smoke.json', JSON.stringify(tone, null, 2));
console.log(JSON.stringify({ toneId: tone.id, kind: tone.kind, source: tone.metadata.source }));
const status = aiStatus();
console.log(JSON.stringify({ ai: status }));
try {
  const rig = await generateRig({ description: 'Conçois un rig blues guitare clair et dynamique, avec un court delay discret. Chaîne de 3 à 4 équipements maximum. Réglages concrets, notes courtes en français.', kind: 'sound' }, [tone], REFERENCE_CATALOG);
  writeFileSync('artifacts/ai-smoke.json', JSON.stringify(rig, null, 2));
  console.log(JSON.stringify({ generated: true, provider: status.provider, model: status.model, blocks: rig.blocks.length, revision: rig.revision, saved: 'artifacts/ai-smoke.json', hardwareWrites: false }));
} catch (error) {
  console.log(JSON.stringify({ generated: false, provider: status.provider, error: error instanceof Error ? error.message : 'Échec IA' }));
  process.exitCode = 1;
}
