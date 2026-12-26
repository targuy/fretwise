import { useEffect, useRef, useState } from 'react';
import type { Locale, ToneResource } from './domain';
import type { NamCalibrationReport } from './nam-calibration-report';
import type { NamCalibration, NamCalibrationEvidence, NamCalibrationField } from './nam-calibration-domain';
import { t, translateMessage } from './i18n';

const fields = [
  ['inputLevelDbu', 'Référence d’entrée du modèle', 'dBu'],
  ['outputLevelDbu', 'Référence de sortie du modèle', 'dBu'],
  ['loudnessDb', 'Loudness déclaré', 'dB'],
  ['inputGainDb', 'Ajustement d’entrée déclaré', 'dB'],
  ['outputGainDb', 'Ajustement de sortie déclaré', 'dB'],
] as const;
type Facts = Pick<NamCalibration, 'status' | 'values' | 'evidence' | 'warnings'>;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Read declared levels only; a different file hash cannot lend its calibration to this resource. */
export function namCalibrationFacts(resource: ToneResource): Facts {
  const raw = object(resource.metadata.namCalibration);
  if (raw.schema !== 1) return { status: 'unknown', values: {}, evidence: [], warnings: [] };
  if (raw.sha256 !== undefined && raw.sha256 !== resource.localFile?.sha256) return {
    status: 'conflict', values: {}, evidence: [], warnings: ['Les niveaux relevés correspondent à un autre fichier. Relancez la recherche.'],
  };
  const values: Facts['values'] = {}, sourceValues = object(raw.values);
  for (const [key] of fields) if (typeof sourceValues[key] === 'number' && Number.isFinite(sourceValues[key])) values[key] = sourceValues[key];
  const evidence: NamCalibrationEvidence[] = Array.isArray(raw.evidence) ? raw.evidence.flatMap(item => {
    const entry = object(item);
    const declaredField = fields.find(([key]) => key === entry.field);
    if (!['nam-metadata', 'tone3000-description', 'nam-description'].includes(String(entry.source)) ||
      typeof entry.reference !== 'string' || !declaredField || entry.unit !== declaredField[2] ||
      typeof entry.value !== 'number' || !Number.isFinite(entry.value) ||
      !['dBu', 'dB'].includes(String(entry.unit)) || !['file', 'package'].includes(String(entry.scope))) return [];
    return [{ source: entry.source as NamCalibrationEvidence['source'], reference: entry.reference, field: entry.field as NamCalibrationField,
      value: entry.value, unit: entry.unit as NamCalibrationEvidence['unit'], scope: entry.scope as NamCalibrationEvidence['scope'],
      ...(typeof entry.path === 'string' ? { path: entry.path } : {}),
      ...(typeof entry.excerpt === 'string' ? { excerpt: entry.excerpt } : {}) }];
  }) : [];
  return { status: ['documented', 'incomplete', 'conflict', 'unknown'].includes(String(raw.status)) ? raw.status as Facts['status'] : 'unknown',
    values, evidence, warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((warning): warning is string => typeof warning === 'string') : [] };
}

const factStatus = (status: Facts['status']): string => ({ documented: 'Documenté', incomplete: 'Incomplet', conflict: 'Contradictoire', unknown: 'Inconnu' })[status];
const reportStatuses: Record<string, string> = { applied: 'Appliqué', updated: 'Mis à jour', unchanged: 'Inchangé',
  skipped: 'Non appliqué', blocked: 'Bloqué', warning: 'À vérifier', error: 'Erreur', unsupported: 'Non pris en charge',
  'manual-preserved': 'Choix manuel conservé', 'missing-evidence': 'Preuve insuffisante', conflict: 'Contradictoire', 'source-changed': 'Source modifiée' };
const reportStatus = (status: string): string => reportStatuses[status] ?? status;
const internalVariant = (entry: NamCalibrationEvidence): boolean => /\.config\.submodels\[\d+\](?:\.|$)/.test(entry.path ?? '');

/** Resource-card facts retain source units and distinguish declared reference levels from gain trims. */
export function NamCalibrationFacts({ resource, locale }: { resource: ToneResource; locale: Locale }) {
  if (resource.kind !== 'nam') return null;
  const facts = namCalibrationFacts(resource), populated = fields.filter(([key]) => facts.values[key] !== undefined);
  return <section data-nam-calibration-facts={resource.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 14, marginTop: 14 }}>
    <h3>{resource.name}</h3>
    <p className="small-text" style={{ marginTop: 8 }}><strong>{t(locale, 'Niveaux déclarés')}</strong>{' · '}{t(locale, factStatus(facts.status))}</p>
    {populated.length ? <dl className="metadata-list" style={{ gridTemplateColumns: 'minmax(130px, 1fr) minmax(100px, 1fr)' }}>
      {populated.map(([key, label, unit]) => <div key={key} style={{ display: 'contents' }}>
        <dt>{t(locale, label)}</dt><dd>{facts.values[key]!.toLocaleString(locale, { maximumFractionDigits: 4 })}{' '}{unit}</dd>
      </div>)}
    </dl> : <p className="small-text muted">{t(locale, 'Aucun niveau exploitable relevé pour ce fichier.')}</p>}
    <p className="small-text muted">{t(locale, 'Une référence en dBu n’est pas un ajustement de gain en dB.')}</p>
    {facts.evidence.some(internalVariant) && <p className="small-text muted">{t(locale, 'Pour un NAM A2, les niveaux effectifs viennent de la racine ; les variantes internes restent informatives.')}</p>}
    {(facts.evidence.length > 0 || facts.warnings.length > 0) && <details className="metadata-details">
      <summary>{t(locale, 'Sources et limites des niveaux')}</summary>
      {facts.evidence.map((entry, index) => <div key={index} style={{ marginTop: 12, overflowWrap: 'anywhere' }}>
        <strong>{t(locale, entry.source === 'nam-metadata' ? 'Métadonnées du fichier NAM' : entry.source === 'tone3000-description' ? 'Description TONE3000' : 'Description dans le NAM')}</strong>
        <p>{entry.field}{' : '}{entry.value.toLocaleString(locale, { maximumFractionDigits: 4 })}{' '}{entry.unit}{' · '}{t(locale, internalVariant(entry) ? 'Variante interne (information)' : entry.scope === 'file' ? 'Ce fichier' : 'Ensemble de modèles')}</p>
        <code>{entry.reference}</code>{entry.path && <p>{entry.path}</p>}{entry.excerpt && <p>{entry.excerpt}</p>}
      </div>)}
      {facts.warnings.map((warning, index) => <p key={index} className="small-text" style={{ marginTop: 10 }}>{translateMessage(locale, warning)}</p>)}
    </details>}
  </section>;
}

/** The explicit refresh returns evidence and corrections; rendering never modifies resources or rigs. */
export function NamCalibrationPanel({ locale, resources, onRefresh, report, busy = false }: {
  locale: Locale; resources: ToneResource[]; onRefresh: () => Promise<NamCalibrationReport>;
  report?: NamCalibrationReport; busy?: boolean;
}) {
  const [latest, setLatest] = useState(report);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false), active = useRef(true);
  useEffect(() => { setLatest(report); }, [report]);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const local = [...resources.filter(resource => resource.kind === 'nam' && resource.localFile), ...(latest?.embeddedResources ?? [])];
  async function refresh() {
    if (running.current || busy) return;
    running.current = true; setWorking(true); setError('');
    try { const next = await onRefresh(); if (active.current) setLatest(next); }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : 'Recherche des niveaux NAM impossible.'); }
    finally { running.current = false; if (active.current) setWorking(false); }
  }
  const checked = latest && Number.isFinite(Date.parse(latest.checkedAt)) ? new Date(latest.checkedAt).toLocaleString(locale) : latest?.checkedAt;
  return <section className="settings-section" data-nam-calibration-panel>
    <div className="settings-section-heading"><div><h2>{t(locale, 'Niveaux et calibration des NAM')}</h2>
      <p>{t(locale, 'Relevé à l’import et au démarrage. Les corrections des rigs utilisent uniquement les valeurs qualifiées.')}</p>
    </div></div>
    <button className="secondary" data-nam-calibration-refresh disabled={busy || working || !resources.some(resource => resource.kind === 'nam')} onClick={() => void refresh()}>
      {t(locale, busy || working ? 'Recherche des niveaux NAM…' : 'Rechercher les niveaux et corriger les rigs')}
    </button>
    <p className="small-text muted" style={{ marginTop: 10 }}>{t(locale, 'Les corrections concernent les rigs enregistrés dans RigStudio. Réexportez ou renvoyez-les pour les appliquer à l’appareil.')}</p>
    {error && <p className="modal-result error" role="alert">{translateMessage(locale, error)}</p>}
    {latest && <div data-nam-calibration-report role="status" style={{ marginTop: 15 }}>
      <p className="small-text muted">{t(locale, 'Dernier relevé : {p0}', { p0: checked ?? '' })}</p>
      <dl className="metadata-list" style={{ gridTemplateColumns: 'minmax(140px, 1fr) auto' }}>
        <dt>{t(locale, 'Ressources NAM examinées')}</dt><dd>{latest.resourcesScanned}</dd>
        <dt>{t(locale, 'Fiches mises à jour')}</dt><dd>{latest.resourcesUpdated}</dd>
        <dt>{t(locale, 'Rigs examinés')}</dt><dd>{latest.rigsScanned}</dd>
        <dt>{t(locale, 'Rigs mis à jour')}</dt><dd>{latest.rigsUpdated}</dd>
        <dt>{t(locale, 'Blocs ajustés')}</dt><dd>{latest.blocksUpdated}</dd>
      </dl>
      {latest.items.length > 0 && <div style={{ overflowX: 'auto' }}><table className="resource-table" data-nam-calibration-items>
        <thead><tr><th>{t(locale, 'Rig')}</th><th>{t(locale, 'Bloc')}</th><th>{t(locale, 'État')}</th><th>{t(locale, 'Résultat du réglage')}</th></tr></thead>
        <tbody>{latest.items.map((item, index) => <tr key={`${item.rigId}:${item.blockId}:${index}`} data-nam-calibration-status={item.status}>
          <td>{item.rigName}</td><td>{item.blockName}</td><td>{t(locale, reportStatus(item.status))}</td><td>{translateMessage(locale, item.message)}</td>
        </tr>)}</tbody>
      </table></div>}
      {latest.warnings.length > 0 && <details className="metadata-details"><summary>{t(locale, 'Limites du relevé : {p0}', { p0: latest.warnings.length })}</summary>
        {latest.warnings.map((warning, index) => <p key={index}>{translateMessage(locale, warning)}</p>)}
      </details>}
    </div>}
    <details className="metadata-details" data-nam-calibration-sources><summary>{t(locale, 'Faits relevés dans les fichiers : {p0}', { p0: local.length })}</summary>
      {local.map((resource, index) => <NamCalibrationFacts key={`${resource.id}:${index}`} resource={resource} locale={locale}/>)}
    </details>
    <details className="metadata-details"><summary>{t(locale, 'Ce que les corrections peuvent appliquer')}</summary>
      <p>{t(locale, 'Les réglages d’ampli capturés et les poids NAM restent conservés.')}</p>
      <p>{t(locale, 'GP-150 : conversion dB vers Gain/VOL non qualifiée. Aucune équivalence inventée.')}</p>
      <p>{t(locale, 'TONE3000 : la référence de votre interface audio reste un réglage externe.')}</p>
      <p>{t(locale, 'HeadRush en USB : utiliser le canal guitare sec et éviter une double écoute directe/logicielle. La référence d’entrée USB doit être vérifiée avant toute compensation en dBu.')}</p>
      <p>{t(locale, 'Normalisation et calibration sont suivies séparément pour éviter une double correction.')}</p>
    </details>
  </section>;
}
