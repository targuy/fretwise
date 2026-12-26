/** Source retrieval and conservative library maintenance. Never writes to hardware or plugin settings. */
import { open, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Equipment, Rig, ToneResource } from '../src/domain.js';
import type { NamCalibrationReport } from '../src/nam-calibration-report.js';
import { applyNamRigCalibration } from '../src/nam-rig-calibration.js';
import { calibrateNamResource, inspectToneCalibration } from './nam-calibration.js';
import { canonicalToneUrl } from './tone3000.js';

interface Library {
  listResources(): ToneResource[];
  listRigs(): Rig[];
  saveResources(resources: ToneResource[]): ToneResource[];
  saveRig(rig: Rig): Rig;
}
interface Options {
  store: Library;
  equipment: Equipment[];
  read: (file: NonNullable<ToneResource['localFile']>) => Promise<Uint8Array>;
  backup: () => Promise<void>;
  embedded?: (rig: Rig) => Promise<{ blockId: string; resource: ToneResource }[]>;
  minAuthorIntervalMs?: number;
  author?: (url: string) => Promise<{ description: string; url: string; modelsCount?: number }>;
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Only an existing documented TONE3000 URL qualifies. Never search by a similar capture name. */
export function namSourceUrl(resource: ToneResource): string | undefined {
  const enrichment = object(resource.metadata.enrichment);
  const candidates: unknown[] = [resource.url, resource.metadata.sourceToneUrl];
  if (Array.isArray(enrichment.sourceLinks)) candidates.push(...enrichment.sourceLinks);
  for (const candidate of candidates) {
    try { return canonicalToneUrl(candidate).url; } catch { /* Non-tone links are not followed. */ }
  }
  return undefined;
}

/** Exclusive, hash-named rollback copy, verified if another identical maintenance run created it. */
export async function backupNamLibrary(path: string): Promise<void> {
  const bytes = await readFile(path), hash = createHash('sha256').update(bytes).digest('hex');
  const target = `${path}.before-nam-calibration-v1-${hash.slice(0, 16)}`;
  try {
    const handle = await open(target, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (createHash('sha256').update(await readFile(target)).digest('hex') !== hash) throw new Error('Sauvegarde NAM différente. Aucune correction appliquée.');
}

/** One application owner, one maintenance operation. Store revisions protect concurrent editor changes. */
export class NamCalibrationService {
  private running?: Promise<NamCalibrationReport>;
  private runningKey?: string;
  private report?: NamCalibrationReport;
  constructor(private readonly options: Options) {}

  status(): NamCalibrationReport | undefined { return this.report; }

  run(remote = false, options: { excludeRigIds?: readonly string[]; applyRigs?: boolean } = {}): Promise<NamCalibrationReport> {
    const key = JSON.stringify([remote, options.applyRigs !== false, [...options.excludeRigIds ?? []].sort()]);
    if (this.running) return this.runningKey === key ? this.running : this.running.then(
      () => this.run(remote, options), () => this.run(remote, options));
    const operation = this.maintain(remote, options).catch(error => {
      this.report?.warnings.push('Correction NAM interrompue. Les changements déjà enregistrés restent visibles ; vérifiez le rapport.');
      throw error;
    });
    this.running = operation;
    this.runningKey = key;
    void operation.finally(() => { if (this.running === operation) this.running = undefined; }).catch(() => undefined);
    return operation;
  }

  private async maintain(remote: boolean, options: { excludeRigIds?: readonly string[]; applyRigs?: boolean }): Promise<NamCalibrationReport> {
    const report: NamCalibrationReport = { checkedAt: new Date().toISOString(), resourcesScanned: 0,
      resourcesUpdated: 0, rigsScanned: 0, rigsUpdated: 0, blocksUpdated: 0, warnings: [], items: [] };
    this.report = report;
    const resources = this.options.store.listResources().filter(resource => resource.kind === 'nam');
    const authors = new Map<string, { description: string; url: string; modelsCount?: number } | undefined>();
    const updated: ToneResource[] = [];
    const unreadable = new Set<string>();
    let nextAuthorRead = 0;
    for (const resource of resources) {
      report.resourcesScanned++;
      let next = resource;
      const url = namSourceUrl(resource);
      if (remote && url && this.options.author) {
        if (!authors.has(url)) {
          const delay = nextAuthorRead - Date.now();
          if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
          nextAuthorRead = Date.now() + (this.options.minAuthorIntervalMs ?? 0);
          try { authors.set(url, await this.options.author(url)); }
          catch { authors.set(url, undefined); report.warnings.push('Source TONE3000 indisponible ; données locales conservées.'); }
        }
        const author = authors.get(url);
        if (author) next = { ...next, metadata: { ...next.metadata,
          ...(next.metadata.tone3000Description && !next.metadata.tone3000DownloadedDescription ? { tone3000DownloadedDescription: next.metadata.tone3000Description } : {}),
          tone3000Description: { description: author.description, url: author.url },
          publicFacts: { ...object(next.metadata.publicFacts), modelsCount: author.modelsCount } } };
      }
      try {
        if (next.localFile?.format === 'nam') next = calibrateNamResource(next, await this.options.read(next.localFile));
        else {
          const author = object(next.metadata.tone3000Description);
          if (typeof author.description === 'string' && typeof author.url === 'string') next = {
            ...next, metadata: { ...next.metadata, namCalibration: inspectToneCalibration(author.description, author.url) },
          };
        }
        if (JSON.stringify(next) !== JSON.stringify(resource)) updated.push(next);
      } catch { unreadable.add(resource.id); report.warnings.push('Fichier NAM absent ou modifié : analyse et correction de cette ressource suspendues.'); }
    }
    let backedUp = false;
    const beforeWrite = async () => { if (!backedUp) { await this.options.backup(); backedUp = true; } };
    if (updated.length) {
      await beforeWrite();
      this.options.store.saveResources(updated);
      report.resourcesUpdated = updated.length;
    }
    const currentResources = this.options.store.listResources().filter(resource => !unreadable.has(resource.id));
    const excluded = new Set(options.excludeRigIds);
    for (const original of this.options.store.listRigs()) {
      const embedded = new Set<string>();
      if (original.toneNative && this.options.embedded) {
        try {
          const facts = await this.options.embedded(original);
          for (const fact of facts) {
            embedded.add(fact.blockId);
            (report.embeddedResources ??= []).push(fact.resource);
            report.resourcesScanned++;
          }
        } catch { report.warnings.push('Source NAM embarquée illisible : paramètres du preset conservés.'); }
      }
      const planned = applyNamRigCalibration(original, currentResources, this.options.equipment);
      if (!planned.rows.length) continue;
      report.rigsScanned++;
      const deferred = excluded.has(original.id) || options.applyRigs === false;
      if (planned.changed && !deferred) {
        await beforeWrite();
        this.options.store.saveRig(planned.rig);
        report.rigsUpdated++;
        report.blocksUpdated += planned.rows.filter(row => row.status === 'applied').length;
      }
      for (const row of planned.rows) report.items.push({ rigId: original.id, rigName: original.name,
        blockId: row.blockId, blockName: row.blockName, status: embedded.has(row.blockId) ? 'unsupported' : deferred ? 'manual-preserved' : row.status,
        message: embedded.has(row.blockId) ? 'TONE3000 embarqué : niveaux analysés, référence de l’entrée USB à vérifier dans le plugin.' : deferred ? 'Brouillon ouvert ou import en cours : correction différée jusqu’à l’enregistrement.' : row.warnings[0] ?? '' });
    }
    report.warnings = [...new Set(report.warnings)];
    this.report = report;
    return report;
  }
}
