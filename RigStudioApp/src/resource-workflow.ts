import type { Binding, Target, ToneResource, ResourceRole, Rig } from './domain';
import { TARGET_LABELS } from './domain';
import { resourceInstalledForTarget, resourceIsAIEnabled, resourceRole } from './resource-policy';

export const RESOURCE_ROLE_LABELS: Record<ResourceRole, string> = {
  amp: 'Ampli', cab: 'Baffle', amp_cab: 'Ampli + baffle', unknown: 'Rôle à préciser',
};
export interface ResourceFilters {
  query: string; kind: 'all' | ToneResource['kind']; role: 'all' | ResourceRole;
  target: 'all' | Target; installation: 'all' | 'confirmed' | 'unconfirmed' | 'none';
  ai: 'all' | 'enabled' | 'disabled';
}
export const EMPTY_RESOURCE_FILTERS: ResourceFilters = { query: '', kind: 'all', role: 'all', target: 'all', installation: 'all', ai: 'all' };
function searchable(value: string): string { return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase(); }
function resourceSearchText(resource: ToneResource): string {
  const enrichment=resource.metadata.enrichment;
  const fields=enrichment&&typeof enrichment==='object'?enrichment as Record<string,unknown>:{};
  const keywords=[fields.keywords,fields.titles,resource.metadata.keywords].flatMap(value=>Array.isArray(value)?value.filter(item=>typeof item==='string'):[]);
  return [resource.name, resource.description, resource.creator, resource.url,
    resource.kind, RESOURCE_ROLE_LABELS[resourceRole(resource)], resource.localFile?.fileName,
    ...keywords,
    ...resource.bindings.flatMap(binding => [TARGET_LABELS[binding.target], binding.fileName, binding.slot === undefined ? '' : `slot ${binding.slot}`])].join(' ');
}
function matchesWords(text: string, query: string): boolean {
  const normalized = searchable(text);
  return searchable(query).trim().split(/\s+/).every(word => normalized.includes(word));
}
export function resourceMatchesQuery(resource: ToneResource, query: string): boolean {
  return matchesWords(resourceSearchText(resource), query);
}
export function rigMatchesQuery(rig: Rig, resources: ToneResource[], query: string): boolean {
  const ids = new Set(rig.blocks.flatMap(block => block.resourceId ? [block.resourceId] : []));
  return matchesWords([rig.name, rig.description, ...rig.tags, ...rig.blocks.map(block => block.name),
    ...resources.filter(resource => ids.has(resource.id)).map(resourceSearchText)].join(' '), query);
}
export function filterResources(resources: ToneResource[], filters: ResourceFilters): ToneResource[] {
  return resources.filter(resource => {
    if (!resourceMatchesQuery(resource, filters.query) || filters.kind !== 'all' && resource.kind !== filters.kind ||
      filters.role !== 'all' && resourceRole(resource) !== filters.role ||
      filters.ai !== 'all' && resourceIsAIEnabled(resource) !== (filters.ai === 'enabled')) return false;
    const bindings = resource.bindings.filter(binding => filters.target === 'all' || binding.target === filters.target);
    if (filters.installation === 'none') return bindings.length === 0;
    if (filters.installation === 'confirmed') return bindings.some(binding => binding.confirmed);
    if (filters.installation === 'unconfirmed') return bindings.some(binding => !binding.confirmed);
    return filters.target === 'all' || bindings.length > 0;
  });
}
export interface DeviceResource { resource: ToneResource; binding: Binding }
export function deviceResources(resources: ToneResource[], target: Target): { confirmed: DeviceResource[]; unconfirmed: DeviceResource[] } {
  const entries = resources.flatMap(resource => resource.bindings.filter(binding => binding.target === target).map(binding => ({ resource, binding })));
  const bySlotAndName = (left: DeviceResource, right: DeviceResource) => left.resource.kind.localeCompare(right.resource.kind) ||
    (left.binding.slot ?? Infinity) - (right.binding.slot ?? Infinity) || left.resource.name.localeCompare(right.resource.name, 'fr');
  return { confirmed: entries.filter(value => value.binding.confirmed).sort(bySlotAndName),
    unconfirmed: entries.filter(value => !value.binding.confirmed).sort(bySlotAndName) };
}
export function bindingLocation(binding: Binding): string {
  return [binding.slot === undefined ? '' : `Slot ${binding.slot}`, binding.fileName].filter(Boolean).join(' · ') || 'Emplacement à renseigner';
}
export function canConfirmBinding(resource: ToneResource, binding?: Binding): boolean {
  if (!binding || resource.kind === 'unknown') return false;
  if (binding.target === 'valeton') return Number.isInteger(binding.slot) && binding.slot! >= 1 && binding.slot! <= (resource.kind === 'snaptone' ? 100 : 20);
  if (resource.kind === 'snaptone') return false;
  if (binding.target === 'headrush') return resourceInstalledForTarget({ ...resource, bindings: [{ ...binding, confirmed: true }] }, 'headrush');
  return !!binding.fileName?.trim();
}
export function resourceRoleIssue(resource: ToneResource): string {
  return resource.kind === 'ir' && !['cab', 'unknown'].includes(resourceRole(resource)) ? 'Rôle incompatible avec une IR : choisir Baffle ou Rôle à préciser.' : '';
}
