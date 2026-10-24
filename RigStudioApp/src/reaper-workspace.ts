import type { Equipment, Rig } from './domain';
import type { ReaperFx, ReaperMidiBinding, ReaperPlugin, ReaperScene } from './reaper-domain';
import { toneExportIssue } from './rig-workflow';

/** Prefer the current editor draft over its saved version; generic source attachments are not native presets. */
export function reaperToneSources(library: Rig[], draft?: Rig | null): Rig[] {
  const sources = draft ? [draft, ...library.filter(rig => rig.id !== draft.id)] : library;
  return sources.filter(rig => !toneExportIssue(rig));
}

/** Search host names and identifiers without interpreting plugin identity. */
export function filterReaperPlugins(plugins: ReaperPlugin[], query: string): ReaperPlugin[] {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return plugins.filter(plugin => words.every(word => `${plugin.name} ${plugin.ident}`.toLocaleLowerCase().includes(word)));
}

/** Names influence illustration only; the exact host identifier always selects the plugin. */
export function reaperIllustration(fx: Pick<ReaperFx, 'guid' | 'name'>): Equipment {
  const name = fx.name.toLowerCase();
  const category = /tone\s?3000|neural amp|\bnam\b/.test(name) ? 'Capture NAM'
    : /reverb|reaverb|raum|room|hall/.test(name) ? 'Réverbération'
    : /delay|echo/.test(name) ? 'Delay'
    : /\beq\b|reaeq|equal/.test(name) ? 'Égaliseur'
    : /gate/.test(name) ? 'Gate'
    : /comp/.test(name) ? 'Compresseur'
    : /amp/.test(name) ? 'Amplificateur' : 'Modulation';
  return { id: 'pc-plugin', name: fx.name, manufacturer: '', category,
    description: '', parameters: [], targets: [] };
}

export function normalizedReaperValue(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Valeur de paramètre invalide.');
  return Math.max(0, Math.min(1, value));
}

/** An all-device binding overlaps every device-specific binding on the same MIDI event. */
export function reaperMidiIssue(binding: ReaperMidiBinding, scenes: ReaperScene[], sceneId: string): string | undefined {
  if (!Number.isInteger(binding.channel) || binding.channel < 1 || binding.channel > 16
    || !Number.isInteger(binding.number) || binding.number < 0 || binding.number > 127
    || !Number.isInteger(binding.device) || binding.device < -1) return 'Canal MIDI : 1–16 ; numéro : 0–127.';
  if (scenes.some(scene => scene.id !== sceneId && scene.midi
    && scene.midi.type === binding.type && scene.midi.channel === binding.channel
    && scene.midi.number === binding.number
    && (scene.midi.device === -1 || binding.device === -1 || scene.midi.device === binding.device))) {
    return 'Ce message MIDI est déjà affecté à une autre scène.';
  }
  return undefined;
}

/** Pending edits and host dirtiness must both be resolved before switching projects. */
export function reaperSwitchGuard(pending: boolean, dirty: boolean): 'pending' | 'save' | 'ready' {
  return pending ? 'pending' : dirty ? 'save' : 'ready';
}
