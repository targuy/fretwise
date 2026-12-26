import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withDecisions } from './ai-fixtures.js';
import { generateRig } from '../electron/ai.js';
import type { Equipment } from '../src/domain.js';

// Claude sometimes answers a first-stage design from memory although the web search
// server tool is offered. The Messages API cannot force a server tool, so the only
// remedy is one explicit re-ask; a complete design must not be thrown away silently.
const equipment: Equipment[] = [{
  id: 'ref-test-acoustic', name: 'AC Test', manufacturer: 'Test', category: 'Simulation',
  description: 'Reference acoustic simulator', targets: [], parameters: [
    { key: 'body', label: 'Body', default: 5, min: 0, max: 10, step: 0.1, unit: '/10' },
  ],
}];

const candidate = {
  name: 'Scène acoustique', description: 'Guitare acoustique amplifiée', tags: ['acoustique'],
  notes: 'Réglages à écouter.',
  blocks: [{ equipmentId: 'ref-test-acoustic', name: 'AC Test', enabled: true, settings: { body: 4 } }],
};

const text = () => ({ type: 'text', text: JSON.stringify(withDecisions(candidate)) });
const searchBlocks = () => [
  { type: 'server_tool_use', id: 'srvtoolu_fixture', name: 'web_search', input: { query: 'martin sc-18e live rig' } },
  { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_fixture', content: [
    { type: 'web_search_result', url: 'https://example.com/martin-sc-18e', title: 'Fixture source' }] },
];
const reply = (blocks: unknown[]): Response => new Response(JSON.stringify({ stop_reason: 'end_turn', content: blocks }));

async function withFakeAnthropic(run: () => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-web-search-retry-'));
  const previous = { fetch: globalThis.fetch, config: process.env.FRETWISE_CONFIG_DIR,
    secrets: process.env.FRETWISE_RIG_AI_SECRETS_FILE, key: process.env.ANTHROPIC_API_KEY };
  try {
    process.env.FRETWISE_CONFIG_DIR = directory;
    process.env.FRETWISE_RIG_AI_SECRETS_FILE = join(directory, 'secrets.json');
    delete process.env.ANTHROPIC_API_KEY;
    writeFileSync(join(directory, 'rig-ai.json'), JSON.stringify({ mode: 'anthropic', anthropic_model: 'fixture-model', web_search: true }));
    writeFileSync(join(directory, 'secrets.json'), JSON.stringify({ ANTHROPIC_API_KEY: 'fixture-private-key' }));
    await run();
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [name, value] of [['FRETWISE_CONFIG_DIR', previous.config],
      ['FRETWISE_RIG_AI_SECRETS_FILE', previous.secrets], ['ANTHROPIC_API_KEY', previous.key]]) {
      if (value === undefined) delete process.env[name!]; else process.env[name!] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

// The research cache is a module singleton: each test needs its own subject so a
// neighbour's successful research cannot satisfy it without a search of its own.
const request = (description: string) => ({ description, kind: 'sound' as const, target: 'reference' as const });

test('a design answered without the demanded search is re-asked once with the call named', () => withFakeAnthropic(async () => {
  const bodies: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ''));
    return reply(bodies.length === 1 ? [text()] : [...searchBlocks(), text()]);
  }) as unknown as typeof fetch;
  const rig = await generateRig(request('Martin SC-18E en concert acoustique'), [], equipment);
  assert.equal(bodies.length, 2);
  assert.equal(rig.blocks[0].settings.body, 4);
  assert.ok(rig.notes.includes('https://example.com/martin-sc-18e'), 'the accepted design must carry the searched sources');
  // The retry asks for the same design, search included, and names the missed call.
  const payload = JSON.parse(bodies[1]) as { tools?: Array<{ type?: string }>; messages: Array<{ content: Array<{ text?: string }> }> };
  assert.equal(payload.tools?.[0]?.type, 'web_search_20250305');
  const sent = payload.messages.flatMap(message => message.content.map(block => block.text ?? '')).join('\n');
  assert.ok(sent.includes('Appelle web_search au moins une fois'), 'the retry must name the tool call that was missed');
  assert.ok(!JSON.parse(bodies[0]).system[0].text.includes('Appelle web_search au moins une fois'),
    'the first attempt must not carry the retry instruction');
}));

test('a second answer without a search is rejected, without a third call', () => withFakeAnthropic(async () => {
  const bodies: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ''));
    return reply([text()]);
  }) as unknown as typeof fetch;
  await assert.rejects(generateRig(request('Gibson J-45 en concert acoustique'), [], equipment),
    /Le fournisseur n’a pas effectué la recherche web demandée\./);
  assert.equal(bodies.length, 2);
}));

test('a searched first answer costs no retry', () => withFakeAnthropic(async () => {
  const bodies: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ''));
    return reply([...searchBlocks(), text()]);
  }) as unknown as typeof fetch;
  const rig = await generateRig(request('Taylor 814ce en concert acoustique'), [], equipment);
  assert.equal(bodies.length, 1);
  assert.equal(rig.name, 'Scène acoustique');
}));
