import type { Rig, Target } from './domain';
import { inferDesignTarget } from './rig-workflow';

/** The editor draft takes precedence over its persisted copy in both chain rows. */
export function chainWorkspace(current: Rig, library: Rig[], target: Target, selectedId?: string) {
  const sourceId = current.adaptation?.sourceRigId ?? current.id;
  const versions = library.filter(value => value.id !== current.id).concat(current);
  const generic = versions.find(value => value.id === sourceId && !value.adaptation && inferDesignTarget(value) === 'reference');
  const candidates = versions.filter(value => (value.adaptation?.target ?? inferDesignTarget(value)) === target &&
    (value.adaptation?.sourceRigId === sourceId || value.id === sourceId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const hardware = candidates.find(value => value.id === current.id)
    ?? candidates.find(value => value.id === selectedId)
    ?? candidates.find(value => value.adaptation?.preferred)
    ?? candidates[0];
  return { generic, hardware, candidates, sourceId };
}
