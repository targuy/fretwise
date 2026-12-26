import assert from 'node:assert/strict';
import test from 'node:test';
import { configureAISettings, generateRig } from '../electron/ai.js';
import { headrushEquipment, headrushGenerationEquipment, prepareHeadrushBinding } from '../electron/headrush.js';
import { validateRig } from '../electron/store.js';
import { makeBlock, newRig } from '../src/domain.js';
import { uniqueHeadRushEquipment } from '../src/headrush-models.js';
import { equipmentResourceKind } from '../src/resource-policy.js';
import { withDecisions } from './ai-fixtures.js';

test('HeadRush catalogue removes every secondary copy only when its original exists', () => {
  const native = headrushEquipment(), offered = uniqueHeadRushEquipment(native);
  assert.equal(native.length, 275);
  assert.equal(offered.length, 139);
  const ids = new Set(native.map(model => model.id));
  for (const model of native) {
    const duplicate = model.id.endsWith(' 2') && ids.has(model.id.slice(0, -2));
    assert.equal(offered.includes(model), !duplicate, model.id);
  }
  const fixtures = ['headrush:Orphan 2', 'headrush:Anxiety OD V2', 'headrush:12 String',
    'valeton:example 2', 'reference-example 2'].map(id => ({ id }));
  assert.deepEqual(uniqueHeadRushEquipment(fixtures), fixtures);
});

test('secondary blocks in existing rigs still validate and export with their exact identities', () => {
  const equipment = headrushEquipment();
  const original = equipment.find(model => model.id === 'headrush:Tri Fuzz')!;
  const secondary = equipment.find(model => model.id === 'headrush:Tri Fuzz 2')!;
  const rig = { ...newRig(), blocks: [makeBlock(original), makeBlock(secondary)] };
  const snapshot = structuredClone(rig);
  const validated = validateRig(rig, equipment, []);
  assert.doesNotThrow(() => prepareHeadrushBinding(validated));
  assert.deepEqual(rig, snapshot);
  assert.deepEqual(validated.blocks.map(block => block.equipmentId),
    ['headrush:Tri Fuzz', 'headrush:Tri Fuzz 2']);
});

test('actual HeadRush AI request offers the deduplicated palette', async () => {
  const equipment = headrushEquipment(), previousFetch = globalThis.fetch;
  configureAISettings({ settings: () => ({ language: 'fr', ownedDevices: ['headrush'], revision: 0,
    ai: { provider: 'openai', openaiModel: 'fixture', anthropicModel: 'fixture', webSearch: false } }),
  key: () => 'synthetic-catalogue-test' });
  try {
    let calls = 0, offeredIds: string[] = [];
    globalThis.fetch = (async (_url, options) => {
      calls++;
      const request = JSON.parse(String(options?.body));
      const context = JSON.parse(request.input[0].content) as { equipment: { id: string }[] };
      offeredIds = context.equipment.map(model => model.id).sort();
      const candidate = withDecisions({ name: 'Unique fuzz', description: 'Fuzz test', notes: '', tags: [],
        blocks: [{ equipmentId: 'headrush:Tri Fuzz', name: 'Fuzz', enabled: true,
          settings: makeBlock(equipment.find(model => model.id === 'headrush:Tri Fuzz')!).settings }] });
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message',
        content: [{ type: 'output_text', text: JSON.stringify(candidate) }] }] }));
    }) as typeof fetch;
    await generateRig({ description: 'One fuzz', kind: 'sound', target: 'headrush', variant: 'internal' }, [], equipment);
    assert.equal(calls, 1);
    assert.deepEqual(offeredIds, headrushGenerationEquipment().filter(model => !equipmentResourceKind(model))
      .map(model => model.id).sort());
  } finally { globalThis.fetch = previousFetch; configureAISettings(undefined); }
});
