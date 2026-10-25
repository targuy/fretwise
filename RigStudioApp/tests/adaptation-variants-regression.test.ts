import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { configureGenerationTracing, generateRig, generateRigVariants, type GenerationInput } from '../electron/ai.js';
import { composeValetonPrst, decodeValetonPrst, localDeviceEquipment, validatePrst,
  valetonGenerationEquipment } from '../electron/devices.js';
import { headrushBinding, headrushEquipment } from '../electron/headrush.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, newRig, type AdaptationVariant, type Block, type Equipment, type Rig,
  type ToneResource } from '../src/domain.js';
import { assertAdaptationVariant, equipmentResourceKind } from '../src/resource-policy.js';
import { adaptationDraft } from '../src/rig-workflow.js';
import { withDecisions } from './ai-fixtures.js';

const description = 'Back in Black — AC/DC : crunch britannique sec, dynamique et accords nets.';
const capture: ToneResource = {
  id: 'qa:variants:marshall', name: 'QA Marshall JCM800 + V30', kind: 'nam', role: 'amp_cab',
  description: 'Fixture capture ampli et baffle ; aucune qualification audio.', aiEnabled: true,
  url: '', metadata: { amp: 'Marshall JCM800', cab: 'V30' }, retrievedAt: '2026-10-24T12:00:00.000Z',
  bindings: [{ target: 'valeton', slot: 8, confirmed: true },
    { target: 'headrush', fileName: 'Neural Amp Modeler/User/QA Marshall.nam', confirmed: true }],
};
const design = (): Rig => ({ ...newRig(), name: 'Back in Black', kind: 'song', description, revision: 7,
  blocks: ['marshall-jcm800', 'marshall-1960a'].map(id => makeBlock(REFERENCE_CATALOG.find(model => model.id === id)!)) });
const response = (candidate: unknown) => new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message',
  content: [{ type: 'output_text', text: JSON.stringify(withDecisions(candidate)) }] }] }));

async function withMockProvider(run: () => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-variants-qa-'));
  const previous = { fetch: globalThis.fetch, config: process.env.FRETWISE_CONFIG_DIR,
    secrets: process.env.FRETWISE_RIG_AI_SECRETS_FILE, key: process.env.OPENAI_API_KEY };
  try {
    process.env.FRETWISE_CONFIG_DIR = directory;
    process.env.FRETWISE_RIG_AI_SECRETS_FILE = join(directory, 'secrets.json');
    delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory, 'rig-ai.json'), JSON.stringify({ mode: 'openai', openai_model: 'mock-variants', web_search: false }));
    writeFileSync(join(directory, 'secrets.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-variants-secret' }));
    globalThis.fetch = (async () => { throw new Error('Unexpected network request in QA fixture.'); }) as typeof fetch;
    await run();
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [key, value] of [['FRETWISE_CONFIG_DIR', previous.config], ['FRETWISE_RIG_AI_SECRETS_FILE', previous.secrets], ['OPENAI_API_KEY', previous.key]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

function selected(catalogue: Equipment[], id: string, settings: Block['settings'] = {}): Block {
  const model = catalogue.find(item => item.id === id);
  assert.ok(model, `Qualified fixture model ${id}`);
  const block = makeBlock(model);
  return { ...block, settings: { ...block.settings, ...settings } };
}

test('four explicit variants preserve design and compile distinct editable native parameters', () => withMockProvider(async () => {
  const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const source = design(), original = structuredClone(source), template = Buffer.from(pack.template);
  const resources = [structuredClone(capture)], resourcesOriginal = structuredClone(resources);
  const gp = valetonGenerationEquipment(pack.template, pack.donors), hr = headrushEquipment();
  const equipment = [...REFERENCE_CATALOG, ...localDeviceEquipment(), ...hr];
  const donorBytes = pack.donors.map(donor => Buffer.from(donor.dataBase64, 'base64'));
  const donorOriginals = donorBytes.map(bytes => Buffer.from(bytes));
  const generated: Rig[] = [];
  let calls = 0;
  for (const target of ['headrush', 'valeton'] as const) {
    for (const variant of ['internal', 'nam'] as const) {
      const draft = adaptationDraft(source, target);
      draft.adaptation = { ...draft.adaptation!, variant, preferred: false };
      if (target === 'valeton') draft.native = decodeValetonPrst(template).native;
      const blocks = target === 'headrush'
        ? variant === 'nam'
          ? [{ ...selected(hr, 'headrush:Neural Amp Modeler', { Doubling: false, Input: 1.7, Bass: 4.2 }), resourceId: capture.id }]
          : [selected(hr, 'headrush:Amp', { Type: '69 Plexiglas 100W', Doubling: false, GainA: 63, Bass: 42 }), selected(hr, 'headrush:Cab', { Doubling: false })]
        : variant === 'nam'
          ? [{ ...selected(gp, 'valeton:3:268435463', { '0': 63, '2': 42 }), resourceId: capture.id }]
          : [selected(gp, 'valeton:4:117440576', { '0': 63, '3': 42 }), selected(gp, 'valeton:6:436207888')];
      globalThis.fetch = (async (_url, options) => {
        calls++;
        const payload = JSON.parse(String(options?.body)), prompt = JSON.parse(payload.input[0].content);
        assert.equal(prompt.variant, variant); assert.equal(prompt.target, target);
        assert.equal(prompt.rig.description, source.description);
        assert.ok(!JSON.stringify(payload).includes(template.toString('base64')), 'Opaque PRST must remain local.');
        if (variant === 'internal') {
          assert.deepEqual(prompt.resources, []);
          assert.ok(prompt.equipment.every((model: Equipment) => !equipmentResourceKind(model)));
          assert.ok(!JSON.stringify(payload).includes(capture.id));
          assert.ok(!JSON.stringify(payload).includes('QA Marshall.nam'));
        } else {
          assert.deepEqual(prompt.resources.map((item: { id: string; name: string }) => ({ id: item.id, name: item.name })),
            [{ id: 'NAM_001', name: capture.name }]);
          assert.ok(!JSON.stringify(prompt.resources).includes(capture.id), 'Wire references use exact request aliases.');
        }
        return response({ ...source, name: variant === 'nam' ? 'QANAM' : 'QAINT',
          blocks: blocks.map(block => block.resourceId ? { ...block, resourceId: 'NAM_001' } : block) });
      }) as typeof fetch;
      const result = await generateRig({ description, kind: 'song', target, variant, rig: draft }, resources, equipment, [], undefined, pack.donors);
      assert.equal(result.adaptation?.variant, variant);
      assert.equal(result.adaptation?.sourceRigId, source.id);
      assert.equal(result.adaptation?.sourceRevision, 7);
      assert.equal(result.id, draft.id); assert.notEqual(result.id, source.id);
      if (variant === 'nam') assert.equal(result.blocks[0].resourceId, capture.id, 'Persisted resource identity stays canonical.');
      assertAdaptationVariant(result, variant, resources, equipment, target);
      if (target === 'headrush') {
        const binding = headrushBinding(result, resources) as { blocks: { params: Record<string, unknown>; files: Record<string, string> }[] };
        assert.equal(binding.blocks[0].params[variant === 'nam' ? 'Input' : 'GainA'], variant === 'nam' ? 1.7 : 63);
        assert.equal(binding.blocks[0].params.Bass, variant === 'nam' ? 4.2 : 42);
        assert.equal(binding.blocks[0].params.Doubling, false);
        if (variant === 'nam') assert.deepEqual(Object.values(binding.blocks[0].files), ['Neural Amp Modeler/User/QA Marshall.nam']);
      } else {
        const bytes = composeValetonPrst(result, template, { resources, slot: 105 }, donorBytes);
        const module = variant === 'nam' ? 3 : 4, start = 132 + module * 68;
        validatePrst(bytes);
        assert.equal(bytes.readFloatLE(start + 8), 63);
        assert.equal(bytes.readFloatLE(start + 8 + (variant === 'nam' ? 2 : 3) * 4), 42);
        assert.equal(bytes.readUInt32LE(1092), variant === 'nam' ? 1 << 3 : (1 << 4) | (1 << 6));
        assert.equal(bytes.readUInt32LE(start + 4), variant === 'nam' ? 0x10000007 : 117440576);
        assert.equal(bytes.readUInt16LE(4), 105);
        if (variant === 'nam') assert.equal(bytes.readUInt16LE(42), 1);
        const edited = structuredClone(result);
        edited.blocks[0].settings['0'] = 74;
        const changed = composeValetonPrst(edited, template, { resources, slot: 105 }, donorBytes);
        assert.equal(changed.readFloatLE(start + 8), 74);
        assert.equal(bytes.readFloatLE(start + 8), 63, 'First export is immutable.');
        const changedOffsets = [...bytes.keys()].filter(index => bytes[index] !== changed[index]);
        assert.ok(changedOffsets.length > 0);
        assert.ok(changedOffsets.every(index => index === 14 || index === 15 || index >= start + 8 && index < start + 12), 'Parameter edit touches only its float and CRC.');
        assert.deepEqual(decodeValetonPrst(changed).blocks.filter(block => block.enabled).map(block => block.equipmentId), result.blocks.map(block => block.equipmentId));
        assert.equal(result.blocks[0].settings['0'], 63, 'Editing copy must not change generated rig.');
      }
      generated.push(result);
      assert.deepEqual(source, original); assert.deepEqual(resources, resourcesOriginal);
      assert.deepEqual(pack.template, template); assert.deepEqual(donorBytes, donorOriginals);
    }
  }
  assert.equal(calls, 4); assert.equal(new Set(generated.map(rig => rig.id)).size, 4);
}));

test('NAM unavailability preserves successful internal variant and never saves an empty document', () => withMockProvider(async () => {
  const source = design(), original = structuredClone(source), hr = headrushEquipment();
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return response({ ...source,
    blocks: [selected(hr, 'headrush:Amp', { Type: '69 Plexiglas 100W', Doubling: false })] }); }) as typeof fetch;
  const saved: Rig[] = [];
  const result = await generateRigVariants({ description, kind: 'song', target: 'headrush', rig: source }, [], [...REFERENCE_CATALOG, ...hr],
    [], undefined, [], undefined, rig => { saved.push(structuredClone(rig)); return rig; });
  assert.equal(calls, 1); assert.equal(result.rigs.length, 1); assert.equal(saved.length, 1);
  assert.equal(result.rigs[0].adaptation?.variant, 'internal');
  assert.deepEqual(result.unavailable.map(item => item.variant), ['nam']);
  assert.match(result.unavailable[0].error, /capture|NAM/i);
  assert.deepEqual(source, original);
}));

test('variant label cannot hide active internal amplification or disabled capture player', () => {
  const hr = headrushEquipment();
  const nam = { ...selected(hr, 'headrush:Neural Amp Modeler'), resourceId: capture.id };
  const amp = selected(hr, 'headrush:Amp');
  assert.throws(() => assertAdaptationVariant({ blocks: [{ ...nam, enabled: false }] }, 'internal', [capture], hr, 'headrush'), /NAM|capture/i);
  assert.throws(() => assertAdaptationVariant({ blocks: [amp] }, 'nam', [capture], hr, 'headrush'), /active/i);
  assert.throws(() => assertAdaptationVariant({ blocks: [nam, amp] }, 'nam', [capture], hr, 'headrush'), /interne/i);
  for (const altered of [{ ...capture, role: 'unknown' as const }, { ...capture, bindings: [] }]) {
    assert.throws(() => assertAdaptationVariant({ blocks: [nam] }, 'nam', [altered], hr, 'headrush'), /installée|qualifiée|active/i);
  }
  assert.doesNotThrow(() => assertAdaptationVariant({ blocks: [nam] }, 'nam', [{ ...capture, aiEnabled: false }], hr, 'headrush'),
    'Excluding a capture from AI choices must not disable a manual installed selection.');
});

test('target/variant mismatch rejects before provider call and preserves source', () => withMockProvider(async () => {
  const source = design(), original = structuredClone(source);
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('Must not call provider.'); }) as typeof fetch;
  for (const [target, variant] of [['reference', 'internal'], ['headrush', 'source'], ['tone3000', 'nam'], ['valeton', 'forged']] as const) {
    await assert.rejects(generateRig({ description, kind: 'song', target, variant: variant as AdaptationVariant, rig: source } as GenerationInput,
      [capture], [...REFERENCE_CATALOG, ...headrushEquipment()]), /Variante incompatible/i);
  }
  assert.equal(calls, 0); assert.deepEqual(source, original);
}));

test('provider may decline NAM musical fit without fabricating capture selection', () => withMockProvider(async () => {
  const source = design(), hr = headrushEquipment();
  globalThis.fetch = (async () => response({ unavailableReason: 'Aucune capture installée ne correspond suffisamment à cette intention musicale.' })) as typeof fetch;
  await assert.rejects(generateRig({ description, kind: 'song', target: 'headrush', variant: 'nam', rig: adaptationDraft(source, 'headrush') },
    [capture], [...REFERENCE_CATALOG, ...hr]), /Variante indisponible.*intention musicale/i);
}));

test('GP NAM omitted settings become editable donor values without changing compiled sound bytes', () => withMockProvider(async () => {
  const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const source = design(), draft = adaptationDraft(source, 'valeton');
  draft.native = decodeValetonPrst(pack.template).native;
  draft.adaptation = { ...draft.adaptation!, variant: 'nam' };
  const gp = valetonGenerationEquipment(pack.template, pack.donors);
  const sparse = { ...draft, name: 'QAINHER', blocks: [{ ...selected(gp, 'valeton:3:268435463'), settings: {}, resourceId: capture.id }] };
  const original = structuredClone(sparse), templateOriginal = Buffer.from(pack.template), donorsOriginal = structuredClone(pack.donors);
  const donors = pack.donors.map(donor => Buffer.from(donor.dataBase64, 'base64'));
  const before = composeValetonPrst(sparse, pack.template, { resources: [capture], slot: 105 }, donors);
  globalThis.fetch = (async () => response(sparse)) as typeof fetch;
  const traces: GenerationTrace[] = [];
  configureGenerationTracing(async trace => { traces.push(trace); }, { required: true });
  try {
    const result = await generateRig({ description, kind: 'song', target: 'valeton', variant: 'nam', rig: draft },
      [capture], [...REFERENCE_CATALOG, ...localDeviceEquipment()], [], undefined, pack.donors);
    assert.deepEqual(Object.keys(result.blocks[0].settings).sort(), ['0', '1', '2', '3', '4', '5']);
    for (let parameter = 0; parameter < 6; parameter++) {
      assert.equal(result.blocks[0].settings[String(parameter)], before.readFloatLE(132 + 3 * 68 + 8 + parameter * 4));
    }
    const after = composeValetonPrst(result, pack.template, { resources: [capture], slot: 105 }, donors);
    assert.deepEqual(after, before, 'Materializing inherited parameters must leave native bytes identical.');
    assert.equal(traces.length, 1); assert.equal(traces[0].status, 'accepted');
    assert.deepEqual(traces[0].selection.inheritedSettings, [{ blockIndex: 0, parameterKeys: ['0', '1', '2', '3', '4', '5'] }]);
    assert.deepEqual(traces[0].selection.blocks[0].settings, result.blocks[0].settings);
    assert.deepEqual(result.native, draft.native);
    assert.deepEqual(sparse, original); assert.deepEqual(pack.template, templateOriginal); assert.deepEqual(pack.donors, donorsOriginal);
  } finally { configureGenerationTracing(undefined); }
}));
