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

test('documented HeadRush identities name existing modules or exact amp and cab selectors', () => {
  const labels = new Set(headrush.blocks.flatMap(block => [block.module,
    ...block.params.flatMap(parameter => ['Type', 'CabType'].includes(parameter.name) && 'options' in parameter
      ? parameter.options ?? [] : [])]));
  for (const [label, reference] of Object.entries(HEADRUSH_REFERENCE_IDENTITIES)) {
    assert.ok(labels.has(label), label);
    assert.match(reference.source, /^(?:https:\/\/(?:www\.headrushfx\.com|revalver\.headrushfx\.com)\/|RigStudioApp\/electron\/headrush-catalog\.json$)/);
    assert.ok(reference.manufacturer && reference.name);
    assert.doesNotMatch(reference.name, /^\d{2}\s/);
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
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Black Wah'].manufacturer, 'Dunlop');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Black Wah'].name, 'Cry Baby');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Black Wah'].legacyId, undefined,
    'Cry Baby family does not establish a GCB95 revision');
  for (const origin of ['Keeley Compressor', 'ProCo The Rat (LM308 Ver. )',
    'Ibanez TS9', 'Boss DS-1 (MIJ)', 'Dallas-Arbiter Fuzz Face (Germanium)']) {
    assert.equal(VALETON_LEGACY_IDENTITIES[origin], undefined, origin);
    assert.equal(PHYSICAL_REFERENCE_ALIASES[origin], undefined, origin);
  }
});

test('all native HeadRush reference families have documented identities without fabricated hardware', () => {
  const loaders = new Set(['IR', 'IR (1024)', 'Neural Amp Modeler', 'Amp Clone', 'Pedal Clone', 'SuperClone', 'C-Verb']);
  for (const block of headrush.blocks) {
    const family = block.module.replace(/ 2$/, '');
    if (loaders.has(family)) continue;
    const selector = ['Amp', 'Cab'].includes(block.category)
      ? block.params.find(parameter => ['Type', 'CabType'].includes(parameter.name)) : undefined;
    const labels = selector && 'options' in selector ? selector.options ?? [] : [family];
    for (const label of labels) assert.ok(HEADRUSH_REFERENCE_IDENTITIES[label], label);
  }
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['25 ON-1 Clean'].manufacturer, 'HeadRush');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['25 ON-1 Clean'].original, true);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Analog Flanger'].manufacturer, 'ReValver');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Analog Flanger'].original, true);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Auto-Tune'].manufacturer, 'Antares');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Auto-Tune'].original, undefined);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Flanger'].manufacturer, 'Avid');
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES['Ring Mod'].original, true);
  assert.equal(HEADRUSH_REFERENCE_IDENTITIES.Volume.original, true);
});

test('musical amp identities preserve actual models, families and channels rather than native aliases', () => {
  const expected = {
    '59 Tweed Deluxe': ['Fender', 'Tweed Deluxe'],
    '59 Tweed Prince': ['Fender', 'Princeton Tweed'],
    '65 Black Prince': ['Fender', 'Princeton Blackface'],
    '82 Lead 800 Bright': ['Marshall', 'JCM800 (Bright)'],
    '89 SL-100 Drive': ['Soldano', 'SLO-100 (Drive)'],
    '83 400R': ['Gallien-Krueger', '400RB'],
    '90 Michael ACM 900': ['Marshall', 'JCM900'],
    '05 Peavey 6505 Clean': ['Peavey', '6505 (Clean Channel)'],
    '05 Peavey 6505+ Clean': ['Peavey', '6505+ (Clean Channel)'],
    'Anxiety OD V2': ['Fulltone', 'OCD (variante V2)'],
  };
  for (const [label, [manufacturer, name]] of Object.entries(expected)) {
    const actual = HEADRUSH_REFERENCE_IDENTITIES[label];
    assert.deepEqual([actual.manufacturer, actual.name], [manufacturer, name], label);
  }
});

test('Valeton legacy aliases are exact observed origins rather than broad substrings', () => {
  const origins = new Set(valeton.models.map(model => model.origin));
  for (const origin of Object.keys(VALETON_LEGACY_IDENTITIES)) assert.ok(origins.has(origin), origin);
  for (const origin of Object.keys(PHYSICAL_REFERENCE_ALIASES)) assert.ok(origins.has(origin), origin);
});

test('AIR plug-ins identify their developer rather than their Pro Tools host', () => {
  for (const label of ['AIR Filter', 'AIR Flanger', 'AIR Vibrato', 'AIR Reverb',
    'Dyn Delay', 'AIR Delay', 'Multi Chorus', 'Rotary']) {
    const entry = HEADRUSH_REFERENCE_IDENTITIES[label];
    assert.equal(entry.manufacturer, 'AIR Music Technology', label);
    assert.match(entry.name, /^AIR /, label);
    assert.match(entry.manufacturerSource ?? '', /^https:\/\/www\.airmusictech\.com\//);
    assert.equal(entry.original, undefined, label);
  }
  assert.ok(!Object.values(HEADRUSH_REFERENCE_IDENTITIES).some(entry => entry.manufacturer === 'Pro Tools'));
});
