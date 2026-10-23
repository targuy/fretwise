/** Evidence-only catalogue enrichment. No I/O, downloads, installation changes or audio claims. */
import { createHash } from 'node:crypto';
import type { ResourceRole, ToneResource } from '../src/domain.js';
import bundledEvidence from './resource-evidence.json' with { type: 'json' };

export type EvidenceStatus = 'documented' | 'inferred' | 'unknown' | 'conflict';
export interface ResourceAssertion {
  source: 'nam-metadata' | 'wav-header' | 'tone3000-author' | 'manufacturer' | 'inventory' | 'local-catalogue' | 'filename';
  reference: string; field: string; value: string;
  scope: 'file' | 'package' | 'label'; confidence: 'documented' | 'inferred';
  sha256?: string;
}
export interface ResourceEvidenceRecord {
  match: { kind: 'nam' | 'ir'; sha256?: string; headrushPath?: string; toneId?: string };
  role: ResourceRole; status: EvidenceStatus; title?: string; description: string;
  keywords: string[]; assertions: ResourceAssertion[]; warnings: string[];
}
export interface ResourceEnrichment {
  version: 1; evidenceHash: string;
  classification: { role: ResourceRole; status: EvidenceStatus; evidence: ResourceAssertion[] };
  description: { text: string; status: EvidenceStatus };
  titles: string[]; keywords: string[]; sourceLinks: string[]; warnings: string[];
  /** True only for an exact local-file hash match, never for a matching remote pathname. */
  fileIdentityVerified: boolean;
  applied: { role?: ResourceRole; description?: string };
}
export interface EnrichmentReport {
  total: number; changed: number; changedIds: string[]; documented: number; inferred: number;
  unknown: number; conflicts: number; rolesAssigned: number; descriptionsAdded: number;
  preservedUserRoles: number; preservedUserDescriptions: number;
  issues: { id: string; name: string; status: EvidenceStatus; warnings: string[] }[];
}

const GENERIC_DESCRIPTIONS = new Set(['', 'Fichier listé sur le HeadRush Core ; contenu sonore non analysé.', 'Fichier conservé localement. Rôle sonore et compatibilité à renseigner et vérifier.']);
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, max = 300): string => typeof value === 'string' && !/^(?:t3k[- _](?:null|unset)|null|undefined)$/i.test(value.trim()) ? value.trim().slice(0, max) : '';
const unique = (values: string[], maximum = 40): string[] => [...new Set(values.filter(Boolean))].slice(0, maximum);
const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const stable = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, 'en')));
});

/** A preamp, power amp, pedal or studio capture is not silently promoted to a complete amp. */
function roleFromGear(value: unknown): ResourceRole {
  const normalized = text(value).toLowerCase().replace(/-/g, '_');
  if (normalized === 'amp') return 'amp';
  if (normalized === 'amp_cab') return 'amp_cab';
  if (normalized === 'cab' || normalized === 'cabinet') return 'cab';
  return 'unknown';
}

/** Read optional declarations from the NAM author, not measured sonic properties. */
export function inspectNamEvidence(bytes: Uint8Array): ResourceEvidenceRecord {
  if (bytes.byteLength < 2 || bytes.byteLength > 64 * 1024 * 1024) throw new Error('Métadonnées NAM : fichier limité à 64 Mio.');
  let parsed: Record<string, unknown>;
  try { parsed = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''))); }
  catch { throw new Error('Métadonnées NAM : JSON UTF-8 invalide.'); }
  if (!Object.keys(parsed).length) throw new Error('Métadonnées NAM : objet JSON attendu.');
  const metadata = object(parsed.metadata), digest = sha(bytes);
  const fields = ['name', 'modeled_by', 'gear_make', 'gear_model', 'gear_type', 'tone_type'] as const;
  const declarations = fields.flatMap(field => text(metadata[field]) ? [{
    source: 'nam-metadata' as const, reference: `sha256:${digest}`, field: `metadata.${field}`,
    value: text(metadata[field]), scope: 'file' as const, confidence: 'documented' as const, sha256: digest,
  }] : []);
  const role = roleFromGear(metadata.gear_type);
  const model = unique([text(metadata.gear_make), text(metadata.gear_model)]).join(' · ');
  const tone = text(metadata.tone_type);
  const title = text(metadata.name) || model;
  const description = [model ? `Équipement déclaré dans le NAM : ${model}.` : 'Fichier NAM sans référence physique documentée.',
    text(metadata.gear_type) ? `Type déclaré par son auteur : ${text(metadata.gear_type)}.` : 'Type de capture absent des métadonnées.',
    tone ? `Caractère déclaré : ${tone}.` : '', 'Déclarations du fichier ; rendu sonore non mesuré.'].filter(Boolean).join(' ');
  return { match: { kind: 'nam', sha256: digest }, role, status: role === 'unknown' ? 'unknown' : 'documented', title,
    description, keywords: unique([model, tone, text(metadata.gear_type), text(metadata.modeled_by)]), assertions: declarations,
    warnings: role === 'unknown' ? ['Le type de capture ne permet pas de choisir automatiquement ampli seul ou ampli+baffle.'] : [] };
}

function matching(resource: ToneResource, evidence: ResourceEvidenceRecord): boolean {
  if (resource.kind !== evidence.match.kind) return false;
  // A hash-bearing local resource is classified from its own bytes, never a coincidental path.
  if (resource.localFile) return evidence.match.sha256 === resource.localFile.sha256;
  if (evidence.match.headrushPath && resource.bindings.some(binding => binding.target === 'headrush' && binding.fileName === evidence.match.headrushPath)) return true;
  return !!evidence.match.toneId && resource.id === `tone3000:${evidence.match.toneId}`;
}

function importedPageEvidence(resource: ToneResource): ResourceEvidenceRecord | undefined {
  if (!['tone3000-public-page', 'tone3000-api-v1'].includes(String(resource.metadata.source))) return undefined;
  const role = roleFromGear(resource.metadata.gearType ?? resource.metadata.gear);
  if (!/^https:\/\/(?:www\.)?tone3000\.com\/tones\/[a-z0-9-]+\/?$/.test(resource.url)) return undefined;
  const keywords = Array.isArray(resource.metadata.keywords) ? resource.metadata.keywords.map(value => text(value)).filter(Boolean) : [];
  const applied = object(object(resource.metadata.enrichment).applied);
  const sourceDescription = applied.description === resource.description ? '' : resource.description;
  return { match: { kind: resource.kind === 'ir' ? 'ir' : 'nam', toneId: resource.id.replace(/^tone3000:/, '') },
    role, status: role === 'unknown' ? 'unknown' : 'documented', title: resource.name, description: sourceDescription,
    keywords, warnings: ['Catégorie déclarée sur TONE3000 ; contenu installé non comparé.'], assertions: [{
      source: 'tone3000-author', reference: resource.url, field: 'gear', value: String(resource.metadata.gearType ?? resource.metadata.gear ?? 'unknown'),
      scope: 'package', confidence: 'documented',
    }] };
}

/** Restore only the exact bounded evidence shape emitted by inspectNamEvidence at import. */
function retainedNamEvidence(resource: ToneResource): ResourceEvidenceRecord | undefined {
  if (resource.kind !== 'nam' || !resource.localFile || !/^[a-f0-9]{64}$/.test(resource.localFile.sha256)) return undefined;
  const raw = object(resource.metadata.namEvidence), match = object(raw.match), digest = resource.localFile.sha256;
  if (match.kind !== 'nam' || match.sha256 !== digest || !Array.isArray(raw.assertions) || raw.assertions.length > 6) return undefined;
  const fields = new Set(['metadata.name', 'metadata.modeled_by', 'metadata.gear_make', 'metadata.gear_model', 'metadata.gear_type', 'metadata.tone_type']);
  const assertions: ResourceAssertion[] = [];
  for (const item of raw.assertions) {
    const row = object(item);
    if (row.source !== 'nam-metadata' || row.reference !== `sha256:${digest}` || row.sha256 !== digest || row.scope !== 'file' || row.confidence !== 'documented' || !fields.has(String(row.field)) || !text(row.value) || text(row.value).length !== String(row.value).length || assertions.some(a => a.field === row.field)) return undefined;
    assertions.push({ source: 'nam-metadata', reference: `sha256:${digest}`, field: String(row.field), value: String(row.value), scope: 'file', confidence: 'documented', sha256: digest });
  }
  const role = roleFromGear(assertions.find(item => item.field === 'metadata.gear_type')?.value);
  if (raw.role !== role || raw.status !== (role === 'unknown' ? 'unknown' : 'documented') || typeof raw.description !== 'string' || raw.description.length > 6000 || !Array.isArray(raw.keywords) || raw.keywords.length > 40 || !Array.isArray(raw.warnings) || raw.warnings.length > 10) return undefined;
  return { match: { kind: 'nam', sha256: digest }, role, status: role === 'unknown' ? 'unknown' : 'documented', title: text(raw.title),
    description: raw.description, keywords: raw.keywords.map(value => text(value)), assertions, warnings: raw.warnings.map(value => text(value, 1000)) };
}

/** Pure, deterministic and idempotent. Save changed documents through the Store CAS separately. */
export function enrichResources(resources: readonly ToneResource[], additionalEvidence: readonly ResourceEvidenceRecord[] = []): { resources: ToneResource[]; report: EnrichmentReport } {
  const evidence = [...bundledEvidence.records as ResourceEvidenceRecord[], ...additionalEvidence];
  const report: EnrichmentReport = { total: resources.length, changed: 0, changedIds: [], documented: 0, inferred: 0,
    unknown: 0, conflicts: 0, rolesAssigned: 0, descriptionsAdded: 0, preservedUserRoles: 0, preservedUserDescriptions: 0, issues: [] };
  const enriched = resources.map(resource => {
    let records = evidence.filter(item => matching(resource, item));
    const retained = retainedNamEvidence(resource);
    if (retained) records.push(retained);
    const page = importedPageEvidence(resource);
    if (page) records.push(page);
    records = records.filter((item, index, all) => all.findIndex(other => stable(other) === stable(item)) === index);
    const previous = object(resource.metadata.enrichment), previousApplied = object(previous.applied);
    const declared = unique(records.filter(item => item.status === 'documented' && item.role !== 'unknown').map(item => item.role));
    const conflict = records.some(item => item.status === 'conflict') || declared.length > 1;
    const role: ResourceRole = conflict ? 'unknown' : (declared[0] as ResourceRole | undefined) ?? 'unknown';
    const status: EvidenceStatus = conflict ? 'conflict' : role !== 'unknown' ? 'documented' : records.some(item => item.status === 'inferred') ? 'inferred' : 'unknown';
    const assertions = records.flatMap(item => item.assertions).filter((item, index, values) => values.findIndex(other => JSON.stringify(other) === JSON.stringify(item)) === index);
    const warnings = unique([...records.flatMap(item => item.warnings), ...(conflict ? ['Sources contradictoires : rôle automatique maintenu inconnu.'] : []),
      ...(records.length ? [] : ['Aucune preuve documentaire reliée à ce fichier. Son nom ne suffit pas à déterminer son rôle.'])]);
    const descriptions = unique(records.map(item => item.description), 4);
    const description = descriptions.join(' ').slice(0, 6000) || `Ressource ${resource.kind.toUpperCase()} recensée : ${resource.name}. Rôle non documenté ; ampli, baffle ou espace acoustique à vérifier. Aucun contenu sonore analysé.`;
    const roleEdited = resource.metadata.roleUserConfirmed === true || (previousApplied.role !== undefined && resource.role !== previousApplied.role);
    const preserveRole = roleEdited || (resource.role !== undefined && resource.role !== 'unknown' && previousApplied.role === undefined);
    const descriptionEdited = resource.metadata.descriptionUserConfirmed === true || (previousApplied.description !== undefined && resource.description !== previousApplied.description);
    const preserveDescription = descriptionEdited || (previousApplied.description === undefined && !GENERIC_DESCRIPTIONS.has(resource.description));
    let nextRole = resource.role;
    if (!preserveRole && (role !== 'unknown' || previousApplied.role !== undefined)) nextRole = role;
    const nextDescription = preserveDescription ? resource.description : description;
    if (preserveRole) report.preservedUserRoles++;
    if (preserveDescription) report.preservedUserDescriptions++;
    if (nextRole !== resource.role) report.rolesAssigned++;
    if (nextDescription !== resource.description) report.descriptionsAdded++;
    if (preserveRole && resource.role && resource.role !== 'unknown' && role !== 'unknown' && resource.role !== role) warnings.push('Le rôle choisi par l’utilisateur diffère de la source ; choix conservé.');
    const applied: ResourceEnrichment['applied'] = { ...previousApplied };
    if (!preserveRole && nextRole !== undefined) applied.role = nextRole;
    if (!preserveDescription) applied.description = nextDescription;
    const enrichment: ResourceEnrichment = {
      version: 1, evidenceHash: sha(stable(records)), classification: { role, status, evidence: assertions },
      description: { text: description, status }, titles: unique(records.map(item => item.title ?? '')),
      keywords: unique(records.flatMap(item => item.keywords)), sourceLinks: unique(assertions.map(item => item.reference).filter(value => /^https:\/\//.test(value))),
      warnings, fileIdentityVerified: !!resource.localFile && records.some(item => item.match.sha256 === resource.localFile!.sha256), applied,
    };
    const result: ToneResource = { ...resource, ...(nextRole === undefined ? {} : { role: nextRole }), description: nextDescription,
      metadata: { ...resource.metadata, enrichment } };
    if (JSON.stringify(result) !== JSON.stringify(resource)) { report.changed++; report.changedIds.push(resource.id); }
    if (status === 'conflict') report.conflicts++; else report[status]++;
    if (status !== 'documented' || warnings.length) report.issues.push({ id: resource.id, name: resource.name, status, warnings });
    return result;
  });
  return { resources: enriched, report };
}
