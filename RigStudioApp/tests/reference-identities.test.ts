import assert from 'node:assert/strict';
import test from 'node:test';
import headrush from '../electron/headrush-catalog.json';
import valeton from '../electron/valeton-catalog.json';
import {
  HEADRUSH_REFERENCE_IDENTITIES, PHYSICAL_REFERENCE_ALIASES, VALETON_LEGACY_IDENTITIES,
} from '../src/reference-identities.js';

const normalized = (value: string): string => value.normalize('NFKD')
  .toLowerCase().replace(/[^a-z0-9]/g, '');
const physical = (label: string): string => {
  const entry = HEADRUSH_REFERENCE_IDENTITIES[label];
  return normalized(entry.identity ?? `${entry.manufacturer} ${entry.name}`);
};

test('documented HeadRush identities name existing modules or exact amp selectors', () => {
  const labels = new Set(headrush.blocks.flatMap(block => [block.module,
    ...block.params.flatMap(parameter => parameter.name === 'Type' && 'options' in parameter
      ? parameter.options ?? [] : [])]));
  for (const [label, reference] of Object.entries(HEADRUSH_REFERENCE_IDENTITIES)) {
    assert.ok(labels.has(label), label);
    assert.equal(reference.source, 'https://www.headrushfx.com/products/pedalboard/index.html');
    assert.ok(reference.manufacturer && reference.name);
  }
});

test('equivalent known pedals reuse existing reference identities', () => {
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Green JRC-OD'].legacyId, 'ibanez-ts808');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['K Drive'].legacyId, 'klon-centaur');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Tri Fuzz'].legacyId, 'ehx-big-muff');
  assert.equal(VALETON_LEGACY_IDENTITIES['Boss BD-2'], 'boss-bd2');
  assert.equal(VALETON_LEGACY_IDENTITIES['Ibanez TS808'], 'ibanez-ts808');
  assert.equal(VALETON_LEGACY_IDENTITIES['Klon Centaur'], 'klon-centaur');
  assert.equal(normalized(PHYSICAL_REFERENCE_ALIASES['EH Big Muff Pi']), physical('Tri Fuzz'));
  assert.equal(normalized(PHYSICAL_REFERENCE_ALIASES['Boss CE-1 (Ch Mode)']), physical('Chorus'));
});

test('revision, channel and superficially similar references remain different', () => {
  assert.notEqual(physical('Anxiety OD'), physical('Anxiety OD V2'));
  assert.notEqual(physical('69 Plexiglas 100W'), physical('68 Plexiglas 50W'));
  assert.notEqual(physical('82 Lead 800 100W'), physical('82 Lead 800 50W'));
  assert.notEqual(physical('Chorus'), physical('Vibrato'));
  assert.notEqual(physical('Wham'), physical('Chord Wham'));
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Black Op'].legacyId, undefined);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Gray Comp'].legacyId, undefined);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['MX Dist'].legacyId, undefined);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Black Wah'], undefined);
  for (const origin of ['Keeley Compressor', 'ProCo The Rat (LM308 Ver. )',
    'Ibanez TS9', 'Boss DS-1 (MIJ)', 'Dallas-Arbiter Fuzz Face (Germanium)']) {
    assert.equal(VALETON_LEGACY_IDENTITIES[origin], undefined, origin);
    assert.equal(PHYSICAL_REFERENCE_ALIASES[origin], undefined, origin);
  }
});

test('Valeton legacy aliases are exact observed origins rather than broad substrings', () => {
  const origins = new Set(valeton.models.map(model => model.origin));
  for (const origin of Object.keys(VALETON_LEGACY_IDENTITIES)) assert.ok(origins.has(origin), origin);
  for (const origin of Object.keys(PHYSICAL_REFERENCE_ALIASES)) assert.ok(origins.has(origin), origin);
});
