/** Recover a canonical local copy and reconcile presence without inventing remote byte identity. */
import { createHash } from 'node:crypto';
import type { ToneResource } from '../src/domain.js';
import type { ResourceAuditEntry, ResourceAuditLocation, ResourceAuditReport, ResourceAuditTarget } from '../src/resource-audit-domain.js';
import type { ResourceAuditAccept, ResourceAuditCandidate, ResourceAuditRemoteFile } from './resource-audit-input.js';
import type { ResourceFileVault } from './resource-files.js';
import { calibrateNamResource } from './nam-calibration.js';
import { namSourceUrl } from './nam-calibration-service.js';

interface Library { listResources(): ToneResource[]; saveResources(rows: ToneResource[]): ToneResource[]; saveResourceAudit?(rows: ToneResource[]): ToneResource[] }
interface Remote { files: ResourceAuditRemoteFile[]; complete: boolean; warnings: string[] }
interface Options {
  store: Library; vault: ResourceFileVault; backup: () => Promise<void>;
  scan: (accept: ResourceAuditAccept) => Promise<{ scanned: number; warnings: string[] }>;
  headrush?: () => Promise<Remote>;
  valeton?: () => Promise<Remote>;
  checkSoftware?: (resource: ToneResource) => Promise<{ location: string; presence: 'present' | 'missing' | 'unreachable' } | undefined>;
  recover?: (resource: ToneResource) => Promise<{ candidate?: ResourceAuditCandidate; message: string; exactSelection: boolean }>;
  persistReport?: (report: ResourceAuditReport) => Promise<void>;
}
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const sameLocation = (a: ResourceAuditLocation, b: ResourceAuditLocation) => a.target === b.target && a.location === b.location;

export class ResourceLibraryAudit {
  private running?: Promise<ResourceAuditReport>;
  private latest?: ResourceAuditReport;
  constructor(private readonly options: Options) {}
  status(): ResourceAuditReport | undefined { return this.latest; }
  isBusy(): boolean { return !!this.running; }
  restore(value: unknown): boolean {
    const row = object(value), targets = new Set(['disk', 'headrush', 'valeton', 'tone3000', 'reaper']);
    const text = (item: unknown, max = 2048): item is string => typeof item === 'string' && item.length <= max;
    if (row.libraryDirectory !== this.options.vault.directory || !text(row.checkedAt, 64) || !Number.isFinite(Date.parse(row.checkedAt)) ||
      !['scannedFiles', 'importedFiles', 'uniqueFiles', 'duplicateFiles'].every(key => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0) ||
      !Array.isArray(row.targets) || row.targets.length > 5 || !Array.isArray(row.entries) || row.entries.length > 20000 ||
      !Array.isArray(row.warnings) || row.warnings.some(item => !text(item))) return false;
    for (const item of row.targets) {
      const target = object(item);
      if (!targets.has(String(target.target)) || !text(target.label) || !text(target.message) || !text(target.observedAt, 64) || !Number.isFinite(Date.parse(target.observedAt)) ||
        !['complete', 'partial', 'unreachable'].includes(String(target.state)) || typeof target.binaryRecovery !== 'boolean' || !Number.isSafeInteger(target.files)) return false;
    }
    for (const item of row.entries) {
      const entry = object(item);
      if (!text(entry.id) || !text(entry.name, 512) || !['nam', 'ir'].includes(String(entry.kind)) || !['present', 'missing', 'unverified'].includes(String(entry.local)) ||
        !Array.isArray(entry.warnings) || entry.warnings.some(item => !text(item)) || !Array.isArray(entry.locations) || entry.locations.length > 4096) return false;
      for (const location of entry.locations) {
        const place = object(location);
        if (!targets.has(String(place.target)) || !text(place.location, 8192) || !text(place.observedAt, 64) || !Number.isFinite(Date.parse(place.observedAt)) ||
          !['present', 'missing', 'unreachable'].includes(String(place.presence)) || !['sha256', 'embedded-sha256', 'name-index', 'upload-history'].includes(String(place.verification))) return false;
      }
    }
    this.latest = value as ResourceAuditReport; return true;
  }
  run(): Promise<ResourceAuditReport> {
    if (this.running) return this.running;
    const operation = this.audit(); this.running = operation;
    void operation.finally(() => { if (this.running === operation) this.running = undefined; }).catch(() => undefined);
    return operation;
  }
  private async audit(): Promise<ResourceAuditReport> {
    await this.options.backup();
    const now = new Date().toISOString();
    const report: ResourceAuditReport = { checkedAt: now, libraryDirectory: this.options.vault.directory,
      scannedFiles: 0, importedFiles: 0, uniqueFiles: 0, duplicateFiles: 0, targets: [], entries: [], warnings: [] };
    this.latest = report;
    const remotes = new Map<'headrush' | 'valeton', Remote>();
    for (const target of ['headrush', 'valeton'] as const) {
      const read = this.options[target];
      if (!read) { report.targets.push({ target, label: target, state: 'unreachable', observedAt: now, files: 0, binaryRecovery: false, message: 'Appareil non connecté ; présence actuelle inconnue.' }); continue; }
      try {
        const result = await read(); remotes.set(target, result);
        report.targets.push({ target, label: target, state: result.complete ? 'complete' : 'partial', observedAt: now,
          files: result.files.length, binaryRecovery: false, message: 'Inventaire de noms ; contenu binaire distant non relu.' });
        report.warnings.push(...result.warnings);
      } catch { report.targets.push({ target, label: target, state: 'unreachable', observedAt: now, files: 0, binaryRecovery: false, message: 'Appareil inaccessible ; dernier inventaire conservé.' }); }
    }
    // A qualified device reader may have refreshed the native catalogue before this snapshot.
    const original = this.options.store.listResources();
    const working = new Map(original.map(resource => [resource.id, structuredClone(resource)]));
    const local = new Map<string, ResourceAuditEntry>();
    const initiallyPresent = new Set<string>();
    const addLocation = (row: ResourceAuditEntry, location: ResourceAuditLocation) => {
      const index = row.locations.findIndex(old => sameLocation(old, location));
      if (index >= 0) row.locations[index] = location; else row.locations.push(location);
    };
    const retain: ResourceAuditAccept = async candidate => {
      report.scannedFiles++;
      try {
        const digest = hash(candidate.bytes), existed = local.has(digest);
        const aliasesByHash = [...working.values()].filter(resource => resource.localFile?.sha256 === digest);
        const previous = aliasesByHash.find(resource => resource.id === `local:${digest}`) ?? aliasesByHash[0];
        let retained = await this.options.vault.importBytes(candidate.bytes, candidate.fileName, [...working.values()]);
        if (previous) retained = { ...previous, localFile: previous.localFile ?? retained.localFile,
          metadata: { ...previous.metadata, namEvidence: retained.metadata.namEvidence, namCalibration: retained.metadata.namCalibration } };
        // Only newly recovered source facts may supplement a new canonical record. Reinspection wins.
        if (!previous && candidate.metadata) {
          const { namEvidence: _evidence, namCalibration: _calibration, ...facts } = candidate.metadata;
          if (JSON.stringify(facts).length <= 32000) retained.metadata = { ...facts, ...retained.metadata,
            ...(facts.tone3000Description ? { tone3000Description: facts.tone3000Description } : {}),
            ...(facts.publicFacts ? { publicFacts: facts.publicFacts } : {}),
            ...(facts.sourceToneUrl ? { sourceToneUrl: facts.sourceToneUrl } : {}),
            ...(facts.toneModelId ? { toneModelId: facts.toneModelId } : {}) };
          if (retained.kind === 'nam') retained = calibrateNamResource(retained, candidate.bytes);
        }
        const locations = Array.isArray(object(retained.metadata.resourceAudit).locations) ? object(retained.metadata.resourceAudit).locations as ResourceAuditLocation[] : [];
        const location: ResourceAuditLocation = { target: candidate.target, location: candidate.location, observedAt: now,
          presence: 'present', verification: candidate.embedded ? 'embedded-sha256' : 'sha256', sha256: digest };
        const aliases = [...locations.filter(item => !sameLocation(item, location)), location].slice(-64);
        retained.metadata = { ...retained.metadata, resourceAudit: { checkedAt: now, local: 'present', sha256: digest, locations: aliases } };
        working.set(retained.id, retained);
        for (const alias of aliasesByHash.filter(resource => resource.id !== retained.id)) {
          const previousAudit = object(alias.metadata.resourceAudit);
          working.set(alias.id, { ...alias, metadata: { ...alias.metadata, resourceAudit: { ...previousAudit,
            checkedAt: now, local: 'present', sha256: digest, locations: aliases } } });
        }
        let row = local.get(digest);
        if (!row) {
          row = { id: `sha256:${digest}`, resourceId: retained.id, name: retained.name, kind: retained.kind as 'nam' | 'ir',
            sha256: digest, local: 'present', locations: [], warnings: [] };
          local.set(digest, row);
          if (!initiallyPresent.has(digest)) report.importedFiles++;
        } else report.duplicateFiles++;
        addLocation(row, location);
        report.uniqueFiles = local.size;
        if (existed && previous && previous.name !== candidate.fileName) row.warnings = [];
      } catch { report.warnings.push(`${candidate.location.slice(0, 1200)} : fichier NAM/IR refusé (format ou intégrité).`); }
    };
    // Verify every managed pointer before scanning other sources. Missing bytes remain missing.
    for (const resource of original.filter(row => row.localFile && (row.kind === 'nam' || row.kind === 'ir'))) {
      try {
        const bytes = await this.options.vault.read(resource.localFile!); initiallyPresent.add(resource.localFile!.sha256);
        await retain({ target: 'disk', location: `${this.options.vault.directory}/${resource.localFile!.sha256}.${resource.localFile!.format}`,
          fileName: resource.localFile!.fileName, format: resource.localFile!.format, bytes });
      }
      catch { const next = working.get(resource.id)!; next.metadata = { ...next.metadata, resourceAudit: { checkedAt: now, local: 'missing' } }; }
    }
    const scanned = await this.options.scan(retain); report.warnings.push(...scanned.warnings);
    report.targets.push({ target: 'disk', label: 'Bibliothèque locale', state: scanned.warnings.length ? 'partial' : 'complete', observedAt: now,
      files: local.size, binaryRecovery: true, message: 'Copies locales uniques vérifiées par SHA-256 ; fichiers source conservés.' });
    for (const target of ['tone3000', 'reaper'] as const) report.targets.push({ target, label: target, state: 'partial', observedAt: now,
      files: [...local.values()].filter(row => row.locations.some(location => location.target === target)).length,
      binaryRecovery: true, message: 'Bibliothèques et projets enregistrés vérifiés ; instance audio active non vérifiée.' });
    // Explicit TONE3000 identifiers are the only permitted remote recovery route.
    if (this.options.recover) {
      let nextRequest = 0;
      for (const resource of original.filter(row => (row.kind === 'nam' || row.kind === 'ir') && (!row.localFile || !local.has(row.localFile.sha256)))) {
        if (!namSourceUrl(resource)) continue;
        const delay = nextRequest - Date.now(); if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        nextRequest = Date.now() + 1500;
        try {
          const result = await this.options.recover(resource);
          const current = working.get(resource.id)!;
          if (!result.candidate) current.metadata = { ...current.metadata,
            resourceAudit: { ...object(current.metadata.resourceAudit), recoveryMessage: result.message } };
          if (result.candidate) {
            await retain(result.candidate);
            const digest = hash(result.candidate.bytes), recovered = local.get(digest);
            const expected = resource.localFile?.sha256;
            if (recovered && expected === digest && result.exactSelection) {
              const next = working.get(resource.id)!;
              next.metadata = { ...next.metadata, resourceAudit: { ...object(next.metadata.resourceAudit),
                checkedAt: now, local: 'present', sha256: digest, recoveryMessage: result.message } };
            } else if (recovered) {
              const next = working.get(resource.id)!;
              next.metadata = { ...next.metadata, resourceAudit: { ...object(next.metadata.resourceAudit),
                checkedAt: now, local: 'unverified', candidateResourceId: recovered.resourceId,
                candidateSha256: digest, recoveryMessage: result.message } };
            } else {
              const next = working.get(resource.id)!;
              next.metadata = { ...next.metadata, resourceAudit: { ...object(next.metadata.resourceAudit),
                recoveryMessage: 'Un fichier candidat a été refusé : format, taille ou intégrité à vérifier.' } };
            }
          }
        } catch { report.warnings.push('Récupération TONE3000 indisponible ; copie manquante conservée comme telle.'); }
      }
    }
    for (const [target, remote] of remotes) {
      for (const file of remote.files) {
        const matches = [...working.values()].filter(resource => resource.kind === file.kind && resource.bindings.some(binding => binding.target === target &&
          (target === 'headrush' ? binding.fileName === file.location : `${resource.kind === 'nam' ? 'NAM' : 'IR'}:${binding.slot}` === file.location)));
        if (!matches.length && target === 'headrush') {
          const identity = `resource-audit:v1:${file.kind}:${file.location}`;
          const id = `studio:headrush:${hash(identity).slice(0, 32)}`;
          const added: ToneResource = { id, name: file.name, url: '', description: 'Fichier observé sur l’appareil ; contenu binaire non relu.',
            kind: file.kind, role: 'unknown', metadata: { source: 'studio-headrush-inventory', identity, irRole: file.role }, retrievedAt: file.observedAt,
            bindings: [{ target, fileName: file.location, confirmed: true }], revision: 0 };
          working.set(id, added); matches.push(added);
        }
        const matched = matches[0], pointer = matched?.localFile, exact = pointer ? local.get(pointer.sha256) : undefined;
        const observation: ResourceAuditLocation = { target, location: file.location, observedAt: file.observedAt, presence: 'present', verification: file.verification };
        for (const resource of matches) {
          const status = object(resource.metadata.resourceAudit);
          resource.metadata = { ...resource.metadata, resourceAudit: { ...status, checkedAt: now,
            remote: { ...object(status.remote), [target]: observation } } };
        }
        if (exact) addLocation(exact, observation);
        else report.entries.push({ id: `${target}:${file.kind}:${file.location}`, resourceId: matched?.id, name: file.name, kind: file.kind,
          local: object(matched?.metadata.resourceAudit).candidateSha256 ? 'unverified' : 'missing', locations: [observation], warnings: ['Contenu distant non téléchargeable par le protocole qualifié.'] });
      }
    }
    if (this.options.checkSoftware) for (const resource of working.values()) {
      const binding = resource.bindings.find(value => value.target === 'tone3000');
      if (!binding || !['nam', 'ir'].includes(resource.kind)) continue;
      const checked = await this.options.checkSoftware(resource).catch(() => {
        report.warnings.push('Une installation logicielle n’a pas pu être vérifiée ; son état reste inconnu.'); return undefined;
      });
      if (!checked) continue;
      const observation: ResourceAuditLocation = { target: 'tone3000', location: checked.location, observedAt: now,
        presence: checked.presence, verification: 'name-index' };
      const previous = object(resource.metadata.resourceAudit);
      resource.metadata = { ...resource.metadata, resourceAudit: { ...previous, checkedAt: now,
        remote: { ...object(previous.remote), tone3000: observation } } };
      if (checked.presence === 'missing') binding.confirmed = false;
      const row = resource.localFile ? local.get(resource.localFile.sha256) : undefined;
      if (row) addLocation(row, observation);
      else report.entries.push({ id: `tone3000:${resource.id}`, resourceId: resource.id, name: resource.name,
        kind: resource.kind as 'nam' | 'ir', local: 'missing', locations: [observation], warnings: [] });
    }
    // Clear a presence claim only after a complete matching namespace was reread.
    for (const resource of working.values()) for (const binding of resource.bindings.filter(row => row.target === 'headrush' || row.target === 'valeton')) {
      const remote = remotes.get(binding.target as 'headrush' | 'valeton');
      const location = binding.target === 'headrush' ? binding.fileName : `${resource.kind === 'nam' ? 'NAM' : 'IR'}:${binding.slot}`;
      if (!location || !['nam', 'ir'].includes(resource.kind)) continue;
      const found = remote?.files.some(file => file.kind === resource.kind && file.location === location);
      if (found) continue;
      const previous = object(resource.metadata.resourceAudit);
      const observation: ResourceAuditLocation = { target: binding.target as 'headrush' | 'valeton', location, observedAt: now, presence: remote?.complete ? 'missing' : 'unreachable', verification: 'name-index' };
      resource.metadata = { ...resource.metadata, resourceAudit: { ...previous, checkedAt: now, remote: { ...object(previous.remote), [binding.target]: observation } } };
      if (remote?.complete) binding.confirmed = false;
      const row = resource.localFile ? local.get(resource.localFile.sha256) : undefined;
      if (row) addLocation(row, observation);
      else {
        let entry = report.entries.find(value => value.resourceId === resource.id);
        if (!entry) {
          entry = { id: `reference:${resource.id}`, resourceId: resource.id, name: resource.name,
            kind: resource.kind as 'nam' | 'ir', local: 'missing', locations: [], warnings: [] };
          report.entries.push(entry);
        }
        addLocation(entry, observation);
      }
    }
    const changed = [...working.values()].filter(resource => JSON.stringify(resource) !== JSON.stringify(original.find(old => old.id === resource.id)));
    const missing = new Map<string, ResourceAuditEntry>();
    for (const resource of working.values()) {
      const file = resource.localFile;
      if (!file || local.has(file.sha256) || missing.has(file.sha256)) continue;
      missing.set(file.sha256, { id: `sha256:${file.sha256}`, resourceId: resource.id, name: resource.name,
        kind: resource.kind as 'nam' | 'ir', sha256: file.sha256, local: object(resource.metadata.resourceAudit).local === 'unverified' ? 'unverified' : 'missing',
        locations: [{ target: 'disk', location: `${this.options.vault.directory}/${file.sha256}.${file.format}`, observedAt: now, presence: 'missing', verification: 'sha256', sha256: file.sha256 }],
        warnings: ['La copie locale exacte référencée est absente ou altérée.'] });
    }
    if (missing.size) {
      const disk = report.targets.find(target => target.target === 'disk'); if (disk) disk.state = 'partial';
      report.entries.push(...missing.values());
    }
    const disk = report.targets.find(target => target.target === 'disk'); if (disk) disk.files = local.size;
    if (changed.length) (this.options.store.saveResourceAudit ?? this.options.store.saveResources).call(this.options.store, changed);
    report.uniqueFiles = local.size; report.entries.unshift(...local.values());
    for (const target of report.targets.filter(value => value.target === 'tone3000' || value.target === 'reaper')) {
      target.files = report.entries.filter(entry => entry.locations.some(location =>
        location.target === target.target && location.presence === 'present')).length;
    }
    for (const entry of report.entries) {
      const message = entry.resourceId ? object(working.get(entry.resourceId)?.metadata.resourceAudit).recoveryMessage : undefined;
      if (typeof message === 'string' && message) entry.warnings.push(message);
    }
    report.warnings = [...new Set(report.warnings)];
    await this.options.persistReport?.(report);
    return report;
  }
}
