import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withDecisions } from './ai-fixtures.js';
import { generateRig } from '../electron/ai.js';
import { validateRig, RigSettingError } from '../electron/store.js';
import type { Equipment } from '../src/domain.js';

// A discrete selector the device catalogues expose without option names becomes a
// continuous control, exactly like the BOSS AC-2 "Mode" taken from the Valeton
// catalogue. A generator naming one of its positions is the mistake under test.
const equipment: Equipment[] = [{
  id: 'ref-test-acoustic', name: 'AC Test', manufacturer: 'Test', category: 'Simulation',
  description: 'Reference acoustic simulator', targets: [], parameters: [
    { key: 'body', label: 'Body', default: 5, min: 0, max: 10, step: 0.1, unit: '/10' },
    { key: 'mode', label: 'Mode', default: 6.7, min: 0, max: 10, step: 0.1, unit: '/10' },
    { key: 'voice', label: 'Voice', default: 'Natural', options: ['Natural', 'Bright'] },
  ],
}];

const candidate = (settings: Record<string, unknown>): Record<string, unknown> => ({
  name: 'Scène acoustique', description: 'Guitare acoustique amplifiée', tags: ['acoustique'],
  notes: 'Réglages à écouter.', blocks: [{ equipmentId: 'ref-test-acoustic', name: 'AC Test', enabled: true, settings }],
});

const response = (value: unknown): Response => new Response(JSON.stringify({
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(withDecisions(value)) }] }],
}));

async function withFakeProvider(run: (bodies: string[]) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-setting-correction-'));
  const previous = { fetch: globalThis.fetch, config: process.env.FRETWISE_CONFIG_DIR,
    secrets: process.env.FRETWISE_RIG_AI_SECRETS_FILE, key: process.env.OPENAI_API_KEY };
  try {
    process.env.FRETWISE_CONFIG_DIR = directory;
    process.env.FRETWISE_RIG_AI_SECRETS_FILE = join(directory, 'secrets.json');
    delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory, 'rig-ai.json'), JSON.stringify({ mode: 'openai', openai_model: 'fixture-model', web_search: false }));
    writeFileSync(join(directory, 'secrets.json'), JSON.stringify({ OPENAI_API_KEY: 'fixture-private-key' }));
    await run([]);
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [name, value] of [['FRETWISE_CONFIG_DIR', previous.config],
      ['FRETWISE_RIG_AI_SECRETS_FILE', previous.secrets], ['OPENAI_API_KEY', previous.key]]) {
      if (value === undefined) delete process.env[name!]; else process.env[name!] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a named position written into a numeric control is corrected once instead of losing the design', () => withFakeProvider(async () => {
  const bodies: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ''));
    return response(candidate(bodies.length === 1 ? { body: 4, mode: 'Standard', voice: 'Natural' }
      : { body: 4, mode: 6.7, voice: 'Natural' }));
  }) as unknown as typeof fetch;
  const rig = await generateRig({ description: 'Un son de concert, guitare acoustique', kind: 'sound', target: 'reference' }, [], equipment);
  assert.equal(bodies.length, 2);
  assert.equal(rig.blocks[0].settings.mode, 6.7);
  assert.equal(rig.blocks[0].settings.body, 4);
  // The correction request must name the control, its type and its bounds, and
  // carry the rejected proposal so the model repairs rather than redesigns.
  const payload = JSON.parse(bodies[1]) as { input: Array<{ content: unknown }>; tools?: unknown };
  const sent = payload.input.map(entry => typeof entry.content === 'string' ? entry.content : JSON.stringify(entry.content)).join('\n');
  const correction = (JSON.parse(sent.slice(sent.indexOf('{'))) as {
    parameterCorrection?: { settingIssues?: Array<Record<string, unknown>>; previousCandidate?: unknown } }).parameterCorrection;
  assert.ok(correction, 'the correction request must carry parameterCorrection');
  assert.deepEqual(correction.settingIssues, [{ equipmentId: 'ref-test-acoustic', model: 'AC Test', key: 'mode',
    label: 'Mode', min: 0, max: 10, unit: '/10', problem: 'type', expectedType: 'number', got: '"Standard"' }]);
  assert.ok(correction.previousCandidate, 'the rejected proposal must be returned to the model');
  // A correction never re-opens research: it repairs values already chosen.
  assert.equal(payload.tools, undefined);
}));

test('a second faulty proposal is rejected with the control named, without a third call', () => withFakeProvider(async () => {
  const bodies: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ''));
    return response(candidate({ body: 4, mode: 'Standard', voice: 'Natural' }));
  }) as unknown as typeof fetch;
  await assert.rejects(generateRig({ description: 'Un son de concert, guitare acoustique', kind: 'sound', target: 'reference' }, [], equipment),
    /Type invalide : Mode\..*réglage mode attend un nombre entre 0 et 10 \/10, reçu "Standard"/s);
  assert.equal(bodies.length, 2);
}));

test('every faulty setting of a document is reported in one pass, with its own expectation', () => {
  const now = '2026-12-23T10:00:00.000Z';
  const document = {
    id: 'ac0a0d6a-0000-4000-8000-000000000001', name: 'Essai', description: 'Essai', kind: 'sound',
    tags: [], notes: '', revision: 0, createdAt: now, updatedAt: now,
    blocks: [{ id: 'ac0a0d6a-0000-4000-8000-000000000002', name: 'AC Test', equipmentId: 'ref-test-acoustic',
      enabled: true, settings: { body: 42, mode: 'Standard', voice: 'Piezo', unknown: 1 } }],
  };
  try {
    validateRig(document, equipment, []);
    assert.fail('the document must be rejected');
  } catch (error) {
    assert.ok(error instanceof RigSettingError);
    assert.deepEqual(error.issues.map(issue => [issue.key, issue.problem]).sort(),
      [['body', 'range'], ['mode', 'type'], ['unknown', 'unknown-key'], ['voice', 'choice']]);
    assert.match(error.message, /Paramètre inconnu : unknown pour AC Test/);
    assert.match(error.message, /Réglage hors limites : Body\. AC Test \(ref-test-acoustic\), réglage body attend un nombre entre 0 et 10 \/10, reçu 42\./);
    assert.match(error.message, /Choix invalide : Voice\..*Natural \/ Bright, reçu "Piezo"\./);
  }
});

test('a valid document still validates unchanged', () => {
  const now = '2026-12-23T10:00:00.000Z';
  const rig = validateRig({
    id: 'ac0a0d6a-0000-4000-8000-000000000001', name: 'Essai', description: 'Essai', kind: 'sound',
    tags: [], notes: '', revision: 0, createdAt: now, updatedAt: now,
    blocks: [{ id: 'ac0a0d6a-0000-4000-8000-000000000002', name: 'AC Test', equipmentId: 'ref-test-acoustic',
      enabled: true, settings: { body: 4 } }],
  }, equipment, []);
  assert.deepEqual(rig.blocks[0].settings, { body: 4, mode: 6.7, voice: 'Natural' });
});
