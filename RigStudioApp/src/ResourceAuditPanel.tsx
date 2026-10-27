import { useEffect, useState } from 'react';
import type { Locale } from './domain';
import type { ResourceAuditEntry, ResourceAuditReport, ResourceAuditTarget } from './resource-audit-domain';
import { t, translateMessage } from './i18n';

export interface ResourceAuditFilters {
  query: string; kind: 'all' | 'nam' | 'ir';
  local: 'all' | ResourceAuditEntry['local']; source: 'all' | ResourceAuditTarget;
}
const TARGETS: ResourceAuditTarget[] = ['disk', 'headrush', 'valeton', 'tone3000', 'reaper'];
const TARGET_NAMES: Record<ResourceAuditTarget, string> = {
  disk: 'Dossier local', headrush: 'HeadRush', valeton: 'GP-150', tone3000: 'TONE3000', reaper: 'REAPER',
};
const PAGE_SIZE = 50;
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

/** Search clear aliases, hashes and every known path without merging identities by name. */
export function filterAuditEntries(entries: readonly ResourceAuditEntry[], filters: ResourceAuditFilters): ResourceAuditEntry[] {
  const terms = fold(filters.query).trim().split(/\s+/).filter(Boolean);
  return entries.filter(entry => {
    if (filters.kind !== 'all' && entry.kind !== filters.kind) return false;
    if (filters.local !== 'all' && entry.local !== filters.local) return false;
    if (filters.source !== 'all' && !entry.locations.some(location => location.target === filters.source)) return false;
    const haystack = fold([entry.name, entry.sha256 ?? '', ...entry.locations.map(location => location.location)].join(' '));
    return terms.every(term => haystack.includes(term));
  });
}

/** Bound pages after filters or a refreshed inventory reduce the result count. */
export function auditPage(entries: readonly ResourceAuditEntry[], requestedPage: number) {
  const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const page = Math.max(0, Math.min(Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 0, pages - 1));
  return { page, pages, entries: entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) };
}

export interface ResourceAuditPanelProps {
  locale: Locale; report?: ResourceAuditReport; busy?: boolean;
  onAudit: () => Promise<ResourceAuditReport>; onOpenLibrary: () => Promise<unknown>;
  onAddFolder?: () => Promise<unknown>;
}

/** Audit controls recover local copies only; device presence never implies binary recovery. */
export function ResourceAuditPanel({ locale, report, busy = false, onAudit, onOpenLibrary, onAddFolder }: ResourceAuditPanelProps) {
  const [result, setResult] = useState(report), [working, setWorking] = useState(false), [error, setError] = useState('');
  const [filters, setFilters] = useState<ResourceAuditFilters>({ query: '', kind: 'all', local: 'all', source: 'all' });
  const [page, setPage] = useState(0);
  useEffect(() => { setResult(report); setPage(0); }, [report]);
  const disabled = busy || working;
  const date = (value: string) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(locale) : t(locale, 'Date inconnue');
  const run = async (action: () => Promise<unknown>) => {
    if (disabled) return;
    setWorking(true); setError('');
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setWorking(false); }
  };
  const change = (patch: Partial<ResourceAuditFilters>) => { setFilters(previous => ({ ...previous, ...patch })); setPage(0); };
  const filtered = filterAuditEntries(result?.entries ?? [], filters), visible = auditPage(filtered, page);
  return <section className="settings-section resource-audit-panel" data-testid="resource-audit-panel" aria-busy={disabled}>
    <h2>{t(locale, 'Bibliothèque locale NAM et IR')}</h2>
    <p>{t(locale, 'Conservez vos originaux et retrouvez les copies disponibles sur vos appareils et logiciels.')}</p>
    <p className="small-text">{t(locale, 'Dossier de la bibliothèque')} : <code style={{ overflowWrap: 'anywhere' }}>{result?.libraryDirectory || t(locale, 'Documents / RigStudio / Bibliotheque')}</code></p>
    <div className="button-row" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
      <button className="secondary" disabled={disabled} onClick={() => void run(onOpenLibrary)}>{t(locale, 'Ouvrir le dossier')}</button>
      {onAddFolder && <button className="secondary" disabled={disabled} onClick={() => void run(onAddFolder)}>{t(locale, 'Ajouter un dossier source')}</button>}
      <button disabled={disabled} onClick={() => void run(async () => { setResult(await onAudit()); setPage(0); })}>
        {t(locale, disabled ? 'Vérification en cours…' : 'Vérifier et compléter la bibliothèque')}
      </button>
    </div>
    <p className="small-text muted">{t(locale, 'Les copies récupérables complètent le dossier local. Aucun fichier ni réglage appareil n’est modifié.')}</p>
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {!result && <p className="info-panel">{t(locale, 'Lancez une vérification pour relever les fichiers et leurs emplacements.')}</p>}
    {result && <>
      <p role="status">{t(locale, 'Vérifié le {p0}', { p0: date(result.checkedAt) })}</p>
      <p>{t(locale, '{p0} fichiers examinés · {p1} copies ajoutées · {p2} contenus uniques · {p3} doublons', {
        p0: result.scannedFiles, p1: result.importedFiles, p2: result.uniqueFiles, p3: result.duplicateFiles,
      })}</p>
      <div className="ai-usage-table"><table><thead><tr>
        <th>{t(locale, 'Source')}</th><th>{t(locale, 'État de la vérification')}</th><th>{t(locale, 'Fichiers')}</th><th>{t(locale, 'Dernier relevé')}</th>
      </tr></thead><tbody>{result.targets.map(target => <tr key={target.target}>
        <td>{t(locale, TARGET_NAMES[target.target])}</td>
        <td style={{ whiteSpace: 'normal', minWidth: 240 }}><strong>{t(locale, target.state === 'complete' ? 'Vérification complète' : target.state === 'partial' ? 'Vérification partielle' : 'Source inaccessible')}</strong>
          <p className="small-text">{translateMessage(locale, target.message)}</p>
          {target.target === 'valeton' && !target.binaryRecovery && <p className="small-text">{t(locale, 'GP-150 : noms et slots lisibles ; récupération du contenu binaire indisponible.')}</p>}
        </td><td>{target.files.toLocaleString(locale)}</td><td>{date(target.observedAt)}</td>
      </tr>)}</tbody></table></div>
      <p className="info-panel">{t(locale, 'Un appareil hors ligne ne signifie pas que ses fichiers sont absents. Un nom ou un slot ne prouve pas le contenu du fichier.')}</p>
      {result.warnings.length > 0 && <details className="info-panel"><summary>{t(locale, 'Points à vérifier')} · {result.warnings.length}</summary>
        <ul>{result.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>
      </details>}
      <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginTop: 20 }}>
        <label className="field">{t(locale, 'Rechercher un fichier')}<input value={filters.query} onChange={event => change({ query: event.target.value })} placeholder={t(locale, 'Nom, chemin ou empreinte')} /></label>
        <label className="field">{t(locale, 'Type de fichier')}<select value={filters.kind} onChange={event => change({ kind: event.target.value as ResourceAuditFilters['kind'] })}>
          <option value="all">{t(locale, 'Tous les types')}</option><option value="nam">NAM</option><option value="ir">IR</option>
        </select></label>
        <label className="field">{t(locale, 'Copie locale')}<select value={filters.local} onChange={event => change({ local: event.target.value as ResourceAuditFilters['local'] })}>
          <option value="all">{t(locale, 'Tous les états')}</option><option value="present">{t(locale, 'Copie locale disponible')}</option>
          <option value="missing">{t(locale, 'Copie locale absente')}</option><option value="unverified">{t(locale, 'Copie locale non vérifiée')}</option>
        </select></label>
        <label className="field">{t(locale, 'Source')}<select value={filters.source} onChange={event => change({ source: event.target.value as ResourceAuditFilters['source'] })}>
          <option value="all">{t(locale, 'Toutes les sources')}</option>{TARGETS.map(target => <option key={target} value={target}>{t(locale, TARGET_NAMES[target])}</option>)}
        </select></label>
      </div>
      <p>{t(locale, '{p0} fichiers affichés sur {p1}', { p0: visible.entries.length, p1: filtered.length })}</p>
      <div className="ai-usage-table"><table><thead><tr><th>{t(locale, 'Fichier')}</th><th>{t(locale, 'Type de fichier')}</th><th>{t(locale, 'Copie locale')}</th><th>{t(locale, 'Emplacements et preuves')}</th></tr></thead>
        <tbody>{visible.entries.map(entry => <tr key={entry.id} data-audit-entry={entry.id}>
          <td style={{ minWidth: 200, maxWidth: 350, overflowWrap: 'anywhere' }}><strong>{entry.name}</strong>{entry.sha256 && <details><summary>{t(locale, 'Empreinte SHA-256')}</summary><code style={{ overflowWrap: 'anywhere' }}>{entry.sha256}</code></details>}</td>
          <td>{entry.kind.toUpperCase()}</td>
          <td>{t(locale, entry.local === 'present' ? 'Copie locale disponible' : entry.local === 'missing' ? 'Copie locale absente' : 'Copie locale non vérifiée')}</td>
          <td style={{ whiteSpace: 'normal', minWidth: 240, maxWidth: 450 }}><details><summary>{t(locale, '{p0} emplacements', { p0: entry.locations.length })}</summary>
            {entry.locations.map((location, index) => <div className="info-panel" key={index}>
              <strong>{t(locale, TARGET_NAMES[location.target])}</strong> · {t(locale, location.presence === 'present' ? 'Présence observée' : location.presence === 'missing' ? 'Absence observée' : 'Présence inconnue · source inaccessible')}
              <p className="small-text" style={{ overflowWrap: 'anywhere' }}>{location.location}</p>
              <p className="small-text">{t(locale, location.verification === 'sha256' ? 'Contenu comparé par SHA-256' : location.verification === 'embedded-sha256' ? 'Contenu intégré comparé par SHA-256' : location.verification === 'name-index' ? 'Nom ou slot seulement · contenu non comparé' : 'Historique d’envoi · contenu distant non relu')}</p>
              {location.sha256 && <code className="small-text" style={{ overflowWrap: 'anywhere' }}>{location.sha256}</code>}
              <p className="small-text muted">{date(location.observedAt)}</p>
            </div>)}
            {entry.warnings.length > 0 && <ul>{entry.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
          </details></td>
        </tr>)}</tbody></table></div>
      {!filtered.length && <p>{t(locale, 'Aucun fichier ne correspond aux filtres.')}</p>}
      <div className="button-row" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginTop: 16 }} aria-label={t(locale, 'Pages des fichiers')}>
        <button className="secondary" disabled={visible.page === 0} onClick={() => setPage(visible.page - 1)}>{t(locale, 'Page précédente')}</button>
        <span>{t(locale, 'Page {p0} sur {p1}', { p0: visible.page + 1, p1: visible.pages })}</span>
        <button className="secondary" disabled={visible.page + 1 >= visible.pages} onClick={() => setPage(visible.page + 1)}>{t(locale, 'Page suivante')}</button>
      </div>
    </>}
  </section>;
}
