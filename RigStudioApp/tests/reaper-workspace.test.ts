import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { filterReaperPlugins, normalizedReaperValue, reaperIllustration, reaperMidiIssue, reaperSwitchGuard, reaperToneSources } from '../src/reaper-workspace';
import { newRig, type Rig } from '../src/domain';
import type { ReaperMidiBinding, ReaperScene } from '../src/reaper-domain';
import { messagesFromSource } from '../scripts/extract-ui-messages';
import { missingMessages, placeholders } from '../scripts/check-ui-translations';
import { REAPER_ROWS } from '../src/locales/reaper';

test('MIDI mappings reject all-device overlaps but allow separate devices and editing own mapping', () => {
  const midi: ReaperMidiBinding = { type: 'pc', channel: 2, number: 3, device: 4 };
  const scenes: ReaperScene[] = [{ id: 'clean', name: 'Clean', midi, fx: [] }];
  assert.equal(reaperMidiIssue(midi, scenes, 'clean'), undefined);
  assert.ok(reaperMidiIssue(midi, scenes, 'lead'));
  assert.ok(reaperMidiIssue({ ...midi, device: -1 }, scenes, 'lead'));
  assert.equal(reaperMidiIssue({ ...midi, device: 5 }, scenes, 'lead'), undefined);
  assert.equal(reaperMidiIssue({ ...midi, channel: 3 }, scenes, 'lead'), undefined);
  assert.equal(reaperMidiIssue({ ...midi, type: 'cc' }, scenes, 'lead'), undefined);
  const anyDevice = [{ ...scenes[0], midi: { ...midi, device: -1 } }];
  assert.ok(reaperMidiIssue({ ...midi, device: 9 }, anyDevice, 'lead'));
  for (const invalid of [{ channel: 0 }, { channel: 17 }, { channel: NaN }, { number: 128 }, { number: -1 }, { device: -2 }, { number: 1.5 }]) {
    assert.ok(reaperMidiIssue({ ...midi, ...invalid }, [], 'new'));
  }
});

test('switch protection and normalized parameter inputs preserve pending host work', () => {
  assert.equal(reaperSwitchGuard(true, true), 'pending');
  assert.equal(reaperSwitchGuard(true, false), 'pending');
  assert.equal(reaperSwitchGuard(false, true), 'save');
  assert.equal(reaperSwitchGuard(false, false), 'ready');
  assert.equal(normalizedReaperValue(-0.5), 0);
  assert.equal(normalizedReaperValue(1.5), 1);
  assert.equal(normalizedReaperValue(0.627), 0.627);
  for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => normalizedReaperValue(value));
});

test('catalog searches preserve exact host identifiers, illustration does not claim device identity', () => {
  const plugins = [{ name: 'VST3: TONE3000', ident: 'original.vst3' }, { name: 'VST: ReaDelay (Cockos)', ident: 'readelay.dll' }];
  assert.deepEqual(filterReaperPlugins(plugins, 'tone vst3'), [plugins[0]]);
  assert.deepEqual(filterReaperPlugins(plugins, '.dll'), [plugins[1]]);
  assert.deepEqual(filterReaperPlugins(plugins, ' '), plugins);
  assert.deepEqual(filterReaperPlugins(plugins, 'reverb'), []);
  const art = reaperIllustration({ guid: '{native-guid}', name: 'My TONE3000' });
  assert.equal(art.name, 'My TONE3000');
  assert.equal(art.category, 'Capture NAM');
  assert.deepEqual(art.targets, []);
  assert.equal(reaperIllustration({ guid: '2', name: 'VST: ReaDelay' }).category, 'Delay');
  assert.equal(reaperIllustration({ guid: '3', name: 'VST: ReaVerbate (Cockos)' }).category, 'Réverbération');
});

test('PC source picker excludes generic attachments and preserves unsaved native draft settings', () => {
  const native: Rig = { ...newRig(), id: 'tone-source', name: 'Native',
    toneNative: { profile: 'tone3000-preset-v1', sha256: 'a'.repeat(64), byteLength: 500, fileName: 'Source.t3kpreset' },
    blocks: [{ id: 'nam', equipmentId: 'tone3000:nam', name: 'Capture', enabled: true, settings: { outputGain: -3 } }] };
  const generic = { ...native, id: 'attached-only', blocks: [{ ...native.blocks[0], equipmentId: 'reference-amp' }] };
  const missing = { ...native, id: 'no-vault', toneNative: undefined };
  const edited = structuredClone(native); edited.blocks[0].settings.outputGain = -6;
  assert.deepEqual(reaperToneSources([native, generic, missing]), [native]);
  assert.deepEqual(reaperToneSources([native, generic, missing], edited), [edited]);
  assert.equal(reaperToneSources([native], edited)[0].blocks[0].settings.outputGain, -6);
  assert.equal(native.blocks[0].settings.outputGain, -3);
});

test('every PC workspace message is available in all seven languages', async () => {
  const sources: string[] = [];
  for (const file of ['src/ReaperWorkspace.tsx', 'src/reaper-workspace.ts']) {
    sources.push(...messagesFromSource(file, await readFile(file, 'utf8')).map(item => item.source));
  }
  for (const [locale, missing] of Object.entries(missingMessages(sources))) assert.deepEqual(missing, [], locale);
  assert.equal(new Set(REAPER_ROWS.map(row => row[0])).size, REAPER_ROWS.length);
  for (const row of REAPER_ROWS) for (const value of row) {
    assert.ok(value.trim());
    assert.deepEqual(placeholders(value), placeholders(row[0]));
  }
});
