/** Bounded reference-only repairs. Never infer a capture from an approximate identifier. */
import type { ResourceReferenceIssue } from './ai-resource-aliases.js';

const REFERENCE_PATH = /^(?:blocks\[\d+\]\.resourceId|blockDecisions\[\d+\]\.alternatives\[\d+\]\.resourceId|resourceDecisions\[\d+\]\.consideredResourceIds\[\d+\])$/;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Correction de référence IA invalide.');
  return value as Record<string, unknown>;
};

/** Provider schema constrains repairs to reported paths and known short aliases. */
export function resourceRepairFormat(issues: ResourceReferenceIssue[]): Record<string, unknown> {
  const paths = [...new Set(issues.map(issue => issue.path))];
  const aliases = [...new Set(issues.flatMap(issue => issue.allowedAliases))];
  if (!paths.length || paths.length !== issues.length || paths.some(path => !REFERENCE_PATH.test(path)) ||
      issues.some(issue => !issue.allowedAliases.length))
    throw new Error('Référence NAM/IR invalide sans correction compatible disponible.');
  // Structured Outputs limits total enum values. Refuse rather than trim the palette.
  if (paths.length + aliases.length > 1000)
    throw new Error('Trop de choix pour la correction structurée NAM/IR. Aucun choix supprimé.');
  return {type: 'json_schema', name: 'rigstudio_resource_fixes', strict: true, schema: {
    type: 'object', additionalProperties: false, required: ['resourceFixes'], properties: {
      resourceFixes: {type: 'array', minItems: paths.length, maxItems: paths.length, items: {
        type: 'object', additionalProperties: false, required: ['path', 'resourceId'], properties: {
          path: {type: 'string', enum: paths}, resourceId: {type: 'string', enum: aliases},
        },
      }},
    },
  }};
}

/** Apply only explicit provider-selected aliases at invalid fields, preserving every other byte value. */
export function applyResourceFixes(candidate: Record<string, unknown>, value: unknown,
  issues: ResourceReferenceIssue[]): Record<string, unknown> {
  resourceRepairFormat(issues); // Same bounds apply to providers without structured output support.
  const patch = record(value);
  if (Object.keys(patch).length !== 1 || !Object.hasOwn(patch, 'resourceFixes') ||
      !Array.isArray(patch.resourceFixes) || patch.resourceFixes.length !== issues.length)
    throw new Error('Correction NAM/IR refusée : seules les références invalides peuvent changer.');
  const result = structuredClone(candidate), seen = new Set<string>();
  for (const item of patch.resourceFixes) {
    const fix = record(item);
    if (Object.keys(fix).length !== 2 || typeof fix.path !== 'string' || typeof fix.resourceId !== 'string')
      throw new Error('Correction NAM/IR refusée : format de référence invalide.');
    const issue = issues.find(issue => issue.path === fix.path);
    if (!issue || seen.has(fix.path) || !issue.allowedAliases.includes(fix.resourceId))
      throw new Error('Correction NAM/IR refusée : référence hors des choix autorisés.');
    seen.add(fix.path);
    const parts: Array<string | number> = [];
    for (const match of fix.path.matchAll(/([A-Za-z]+)|\[(\d+)\]/g))
      parts.push(match[1] ?? Number(match[2]));
    let owner: unknown = result;
    for (const part of parts.slice(0, -1)) {
      if (!owner || typeof owner !== 'object' || !Object.hasOwn(owner, part))
        throw new Error('Correction NAM/IR refusée : chemin absent du candidat initial.');
      owner = (owner as Record<string | number, unknown>)[part];
    }
    if (!owner || typeof owner !== 'object')
      throw new Error('Correction NAM/IR refusée : chemin invalide.');
    const key = parts.at(-1)!;
    if (typeof key === 'number' && (!Array.isArray(owner) || key >= owner.length))
      throw new Error('Correction NAM/IR refusée : index invalide.');
    (owner as Record<string | number, unknown>)[key] = fix.resourceId;
  }
  return result;
}
