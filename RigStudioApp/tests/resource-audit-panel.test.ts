import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { auditPage, filterAuditEntries, ResourceAuditPanel, type ResourceAuditFilters } from '../src/ResourceAuditPanel';
import type { ResourceAuditEntry, ResourceAuditReport } from '../src/resource-audit-domain';

const filters: ResourceAuditFilters = { query: '', kind: 'all', local: 'all', source: 'all' };
const entries: ResourceAuditEntry[] = [
  { id: 'one', name: 'Référence claire', kind: 'nam', local: 'present', sha256: 'a'.repeat(64), warnings: [], locations: [
    { target: 'disk', location: 'Documents/RigStudio/Bibliotheque/hash.nam', observedAt: '', presence: 'present', verification: 'sha256' },
    { target: 'headrush', location: 'Neural Amp Modeler/User/Alias Vintage.nam', observedAt: '', presence: 'unreachable', verification: 'name-index' },
  ] },
  { id: 'two', name: 'Référence claire', kind: 'ir', local: 'missing', warnings: [], locations: [
    { target: 'valeton', location: 'slot 12', observedAt: '', presence: 'present', verification: 'upload-history' },
  ] },
];

test('audit search finds clear names, path aliases and hashes without merging equal names', () => {
  assert.equal(filterAuditEntries(entries, filters).length, 2);
  assert.equal(filterAuditEntries(entries, { ...filters, query: 'reference CLAIRE vintage' })[0].id, 'one');
  assert.equal(filterAuditEntries(entries, { ...filters, query: 'a'.repeat(64) })[0].id, 'one');
  assert.deepEqual(filterAuditEntries(entries, { ...filters, kind: 'ir', local: 'missing', source: 'valeton' }).map(entry => entry.id), ['two']);
  assert.equal(filterAuditEntries(entries, { ...filters, source: 'reaper' }).length, 0);
});

test('audit pagination handles 600 files and clamps a stale page after filtering', () => {
  const many = Array.from({ length: 601 }, (_, index) => ({ ...entries[0], id: String(index) }));
  assert.equal(auditPage(many, 0).entries.length, 50);
  assert.deepEqual(auditPage(many, 12).entries.map(entry => entry.id), ['600']);
  assert.equal(auditPage(entries, 12).page, 0);
  assert.equal(auditPage([], 100).pages, 1);
  assert.equal(auditPage(many, -1).page, 0);
});

test('audit presentation separates offline observations, name-only evidence and upload history', () => {
  const report: ResourceAuditReport = { checkedAt: '', libraryDirectory: 'Documents/RigStudio/Bibliotheque', scannedFiles: 2, importedFiles: 1,
    uniqueFiles: 1, duplicateFiles: 0, entries, warnings: [], targets: [
      { target: 'headrush', label: 'HeadRush', state: 'unreachable', observedAt: '', files: 0, binaryRecovery: false, message: '' },
      { target: 'valeton', label: 'GP-150', state: 'partial', observedAt: '', files: 1, binaryRecovery: false, message: '' },
    ] };
  let calls = 0;
  const html = renderToStaticMarkup(createElement(ResourceAuditPanel, { locale: 'fr', report,
    onAudit: async () => { calls++; return report; }, onOpenLibrary: async () => { calls++; } }));
  assert.equal(calls, 0, 'render must never trigger a device read or write');
  assert.match(html, /Présence inconnue · source inaccessible/);
  assert.match(html, /Nom ou slot seulement · contenu non comparé/);
  assert.match(html, /Historique d’envoi · contenu distant non relu/);
  assert.match(html, /récupération du contenu binaire indisponible/);
  assert.match(html, /Bibliotheque/);
});
