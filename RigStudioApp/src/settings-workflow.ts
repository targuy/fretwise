import type { AppSettings, Target } from './domain';

/** Language changes are immediate; preserve unsaved independent device and AI edits. */
export function rebaseSettingsDraft(draft: AppSettings, previous: AppSettings, saved: AppSettings): AppSettings {
  return { ...saved,
    ownedDevices: JSON.stringify(draft.ownedDevices) === JSON.stringify(previous.ownedDevices) ? [...saved.ownedDevices] : [...draft.ownedDevices],
    ai: JSON.stringify(draft.ai) === JSON.stringify(previous.ai) ? { ...saved.ai } : { ...draft.ai },
  };
}
export function selectableTargets(owned: Target[], current?: Target): Target[] {
  return current && !owned.includes(current) ? [current, ...owned] : [...owned];
}
