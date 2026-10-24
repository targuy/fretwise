/** Publish immutable native copies, then require the host to confirm the actual loaded preset ID. */
import { randomUUID } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Rig } from '../src/domain.js';
import type { ReaperSnapshot } from '../src/reaper-domain.js';
import type { ReaperService } from './reaper.js';
import { composeTonePresetRig } from './tone-native.js';
import { createTonePresetCandidate, getToneProperty, parseTonePreset } from './tone-preset.js';
import { ToneSourceVault, writeNewTonePreset } from './tone-source-vault.js';

export async function createToneRigInReaper(host: Pick<ReaperService, 'status' | 'create' | 'loadTonePreset'>, vault: ToneSourceVault,
  rig: Rig, presetDirectory: string): Promise<ReaperSnapshot> {
  if (!rig.toneNative || !rig.blocks.length || rig.blocks.some(block => !block.equipmentId.startsWith('tone3000:'))) {
    throw new Error('Importez un preset natif TONE3000 avant de le jouer dans REAPER.');
  }
  const source = await vault.read(rig.toneNative);
  // Unique names are also the host program selectors. Never overwrite a personal preset.
  const suffix = randomUUID().slice(0, 8);
  const presetName = `RigStudio ${rig.name.slice(0, 45)} ${suffix}`;
  const bytes = composeTonePresetRig(rig, source, { name: presetName });
  const presetId = String(getToneProperty(parseTonePreset(bytes).root, 'id'));
  const primerName = `RigStudio Initialisation ${suffix}`;
  const primerBytes = createTonePresetCandidate(bytes, { name: primerName });
  const primerId = String(getToneProperty(parseTonePreset(primerBytes).root, 'id'));
  const status = await host.status();
  if (!status.connected) throw new Error('Lancez REAPER et connectez le studio PC avant de charger ce son.');
  if ((status.snapshot?.bridgeVersion ?? 0) < 2) {
    throw new Error('Connecteur REAPER ancien. Enregistrez votre projet, fermez uniquement la fenêtre REAPER dédiée à RigStudio, puis relancez-la depuis PC · REAPER.');
  }
  await mkdir(presetDirectory, { recursive: true });
  const targetPath = join(presetDirectory, `RigStudio-${presetId}.t3kpreset`);
  const primerPath = join(presetDirectory, `RigStudio-${primerId}.t3kpreset`);
  await writeNewTonePreset(targetPath, bytes);
  await writeNewTonePreset(primerPath, primerBytes);
  // Publication precedes creation: the new plugin instance sees the current program list.
  const created = await host.create(rig.name.slice(0, 100), true);
  const tone = created.effects.find(effect => /^VST3: TONE3000 \(/.test(effect.name));
  if (!tone) throw new Error('Le plugin TONE3000 VST3 manque dans le projet REAPER.');
  const loaded = await host.loadTonePreset({ guid: tone.guid, presetName, presetId: `user:${presetId}`,
    primerName, primerId: `user:${primerId}` });
  // Only this call's temporary primer is removed, after confirmed selection of the target.
  await unlink(primerPath).catch(() => {});
  return loaded;
}
