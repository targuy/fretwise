import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { Locale } from './domain';
import type { Tone3000AccessReport } from './tone3000-domain';
import { t, translateMessage } from './i18n';
import { ResourceTargetTransfer } from './ResourceTargetTransfer';
import { Tone3000ConnectionStatus } from './Tone3000ConnectionStatus';
import './tone3000-search.css';

type Gear = '' | 'amp' | 'amp-cab' | 'cab';
type Sort = 'best-match' | 'trending' | 'newest' | 'oldest' | 'downloads-all-time';

interface SearchTone {
  id: string; url: string; name: string; creator?: string;
  gearType?: string; modelsCount?: number; image?: string; description?: string;
}

function ToneImage({ tone }: { tone: SearchTone }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [tone.image]);
  return tone.image && !failed ? <img src={tone.image} alt={tone.name} loading="lazy"
    referrerPolicy="no-referrer" onError={() => setFailed(true)}/> : <span className="tone3000-placeholder" aria-hidden="true">
    <svg viewBox="0 0 160 120" fill="none"><rect x="26" y="18" width="108" height="84" rx="8"/>
      <path d="M26 42h108M44 30h4m12 0h4m12 0h4"/><circle cx="60" cy="72" r="17"/><circle cx="104" cy="72" r="17"/>
    </svg>
  </span>;
}

function gearLabel(type?: string): string {
  return type === 'amp-cab' ? 'NAM ampli + baffle' : type === 'amp' ? 'NAM ampli' : type === 'cab' ? 'Baffle' : 'Rôle à préciser';
}
interface SearchResult {
  query: string; format: 'nam' | 'ir'; source: 'api'; results: SearchTone[];
  total: number; page: number; totalPages: number;
}

/** Explicit keyword searches and model selection; credentials remain in account settings. */
export function Tone3000Search({ locale, onResourcesChanged, onOpenSettings, onBack, onTransferBusyChange }: {
  locale: Locale; onResourcesChanged: () => void; onOpenSettings?: () => void; onBack?: () => void;
  onTransferBusyChange?: (busy: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState<'nam' | 'ir'>('nam');
  const [gear, setGear] = useState<Gear>('');
  const [sort, setSort] = useState<Sort>('best-match');
  const [result, setResult] = useState<SearchResult>();
  const [selectedTone, setSelectedTone] = useState<SearchTone>();
  const [access, setAccess] = useState<Tone3000AccessReport>();
  const [modelId, setModelId] = useState('');
  const [busy, setBusy] = useState<'' | 'search' | 'inspect' | 'download'>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [assetWarning, setAssetWarning] = useState('');
  const [downloadedResourceId, setDownloadedResourceId] = useState<string>();
  const [transferring, setTransferring] = useState(false);
  const operation = useRef(0);
  useEffect(() => () => { operation.current++; }, []);

  function reset() {
    operation.current++; setResult(undefined); setSelectedTone(undefined); setAccess(undefined);
    setModelId(''); setBusy(''); setError(''); setNotice(''); setAssetWarning(''); setDownloadedResourceId(undefined);
  }
  async function search(page = 1) {
    const text = query.trim();
    if (!text || page < 1 || page > 5) return;
    const current = ++operation.current;
    setBusy('search'); setError(''); setNotice(''); setAssetWarning(''); setResult(undefined);
    setSelectedTone(undefined); setAccess(undefined); setModelId('');
    setDownloadedResourceId(undefined);
    try {
      const next = await client.tone3000Search({ query: text, format, ...(gear ? { gear } : {}), sort, page });
      if (current === operation.current) setResult(next);
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : 'Recherche TONE3000 indisponible.');
    } finally { if (current === operation.current) setBusy(''); }
  }
  async function inspect(tone: SearchTone) {
    const current = ++operation.current;
    setBusy('inspect'); setError(''); setNotice(''); setAssetWarning(''); setSelectedTone(tone); setAccess(undefined); setModelId('');
    setDownloadedResourceId(undefined);
    try {
      const next = await client.tone3000Inspect(tone.url);
      if (current === operation.current) setAccess(next);
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.');
    } finally { if (current === operation.current) setBusy(''); }
  }
  async function download() {
    if (!selectedTone || !modelId || !access || access.download === 'authentication-required') return;
    const current = ++operation.current;
    setBusy('download'); setError(''); setNotice(''); setAssetWarning('');
    try {
      const downloaded = await client.tone3000Download(selectedTone.url, modelId);
      // The completed import must refresh the library even if this panel was unmounted.
      onResourcesChanged();
      if (current === operation.current) {
        setNotice('Fichier téléchargé dans la bibliothèque NAM & IR.');
        setDownloadedResourceId(downloaded.resourceId);
        if ('assetWarning' in downloaded && typeof downloaded.assetWarning === 'string') setAssetWarning(downloaded.assetWarning);
      }
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.');
    } finally { if (current === operation.current) setBusy(''); }
  }
  async function exportBundle() {
    if (!downloadedResourceId) return;
    const current = ++operation.current;
    setBusy('download'); setError(''); setNotice('');
    try {
      const exported = await client.exportToneResourceBundle(downloadedResourceId);
      if (current === operation.current) setNotice(exported.message);
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.');
    } finally { if (current === operation.current) setBusy(''); }
  }
  async function openWebsite() {
    const url = new URL('https://www.tone3000.com/search');
    url.searchParams.set('q', query.trim()); url.searchParams.set('format', format);
    if (gear) url.searchParams.set('gears', gear);
    url.searchParams.set('sort', sort);
    if (format === 'nam') url.searchParams.set('architecture', '2');
    try { await client.openExternal(url.href); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.'); }
  }
  const locked = busy === 'download' || transferring;
  return <section className="tone3000-catalogue" data-tone3000-search>
    <header className="tone3000-catalogue-heading">
      <div><span className="eyebrow">{t(locale, 'CATALOGUE TONE3000')}</span><h1>{t(locale, 'NAM3000')}</h1>
        <p>{t(locale, 'Trouvez votre capture. Choisissez votre modèle. Gardez vos fichiers.')}</p>
      </div>
      <div className="tone3000-heading-actions">
        {onBack && <button className="secondary" disabled={locked} onClick={onBack}>{t(locale, 'Retour à NAM & IR')}</button>}
        {onOpenSettings && <button className="text-button" disabled={locked} onClick={onOpenSettings}>{t(locale, 'Ouvrir les paramètres TONE3000')}</button>}
      </div>
    </header>
    <Tone3000ConnectionStatus locale={locale} refreshKey={`${busy}:${error}`}/>
    <form className="tone3000-search-controls" onSubmit={event => { event.preventDefault(); if (!busy) void search(); }}>
      <label className="field tone3000-query">{t(locale, 'Mots-clés du son recherché')}
        <input data-tone3000-query value={query} maxLength={200} disabled={locked}
          onChange={event => { reset(); setQuery(event.target.value); }}/>
      </label>
      <button className="primary tone3000-search-button" data-tone3000-search-submit type="submit" disabled={!!busy || query.trim().length < 2}>
        {t(locale, 'Rechercher sur TONE3000')}
      </button>
      <div className="tone3000-search-filters">
        <label className="field">{t(locale, 'Format recherché')}
          <select data-tone3000-search-format value={format} disabled={locked}
            onChange={event => { reset(); setFormat(event.target.value as 'nam' | 'ir'); setGear(''); }}>
            <option value="nam">{t(locale, 'NAM A2')}</option><option value="ir">{t(locale, 'IR / WAV')}</option>
          </select>
        </label>
        <label className="field">{t(locale, 'Type de capture')}
          <select data-tone3000-search-gear value={gear} disabled={locked}
            onChange={event => { reset(); setGear(event.target.value as Gear); }}>
            <option value="">{t(locale, 'Tous les types')}</option>
            {format === 'nam' && <><option value="amp">{t(locale, 'NAM ampli')}</option><option value="amp-cab">{t(locale, 'NAM ampli + baffle')}</option></>}
            <option value="cab">{t(locale, 'Baffle')}</option>
          </select>
        </label>
        <label className="field">{t(locale, 'Trier par')}
          <select data-tone3000-search-sort value={sort} disabled={locked}
            onChange={event => { reset(); setSort(event.target.value as Sort); }}>
            <option value="best-match">{t(locale, 'Pertinence')}</option><option value="downloads-all-time">{t(locale, 'Popularité')}</option>
            <option value="trending">{t(locale, 'Tendances')}</option><option value="newest">{t(locale, 'Plus récents')}</option>
            <option value="oldest">{t(locale, 'Plus anciens')}</option>
          </select>
        </label>
      </div>
    </form>
    {(busy || error || notice) && <div className={`tone3000-feedback modal-result ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>
      {busy ? t(locale, 'Chargement…') : translateMessage(locale, error || notice)}
    </div>}
    {assetWarning && <div className="tone3000-asset-warning info-panel" role="status">{translateMessage(locale, assetWarning)}</div>}
    {error && <div className="credential-actions">
      <button className="text-button" disabled={locked || !query.trim()} onClick={() => void openWebsite()}>{t(locale, 'Poursuivre sur le site TONE3000')}</button>
    </div>}
    <div className={`tone3000-browser ${selectedTone ? 'has-selection' : ''}`}>
      <div className="tone3000-results">
        {result ? <div data-tone3000-search-results>
          <div className="tone3000-results-heading"><h2>{t(locale, 'Résultats')}</h2><span className="count-tag">{t(locale, '{p0} tones', { p0: result.total })}</span></div>
          {result.results.length === 0 && <div className="tone3000-empty"><p>{t(locale, 'Aucun tone trouvé pour ces mots-clés.')}</p></div>}
          <div className="tone3000-card-grid">{result.results.map(tone => <article className={`tone3000-result-card ${selectedTone?.id === tone.id ? 'selected' : ''}`} key={tone.id}>
            <div className="tone3000-result-image"><ToneImage tone={tone}/><span className="tone3000-format-tag">{result.format === 'nam' ? 'NAM A2' : 'IR'}</span></div>
            <div className="tone3000-result-content"><span className="tone3000-role-tag">{t(locale, gearLabel(tone.gearType))}</span><h3>{tone.name}</h3>
              {tone.creator && <p className="tone3000-creator">{t(locale, 'Créateur : {p0}', { p0: tone.creator })}</p>}
              {tone.description && <p className="tone3000-card-description">{tone.description}</p>}
              <div className="tone3000-card-footer">
                <span>{tone.modelsCount !== undefined ? t(locale, 'Modèles : {p0}', { p0: tone.modelsCount }) : ''}</span>
                <button className="secondary" data-tone3000-select={tone.id} disabled={!!busy} aria-pressed={selectedTone?.id === tone.id}
                  onClick={() => void inspect(tone)}>{t(locale, 'Choisir ce tone')}</button>
              </div>
            </div>
          </article>)}</div>
          <div className="tone3000-pagination">
            <button className="secondary" disabled={!!busy || result.page <= 1} onClick={() => void search(result.page - 1)}>{t(locale, 'Page précédente')}</button>
            <span>{t(locale, 'Page {p0} sur {p1}', { p0: result.page, p1: Math.min(5, Math.max(1, result.totalPages)) })}</span>
            <button className="secondary" disabled={!!busy || result.page >= Math.min(5, result.totalPages)} onClick={() => void search(result.page + 1)}>{t(locale, 'Page suivante')}</button>
          </div>
        </div> : <div className="tone3000-empty"><span className="tone3000-empty-symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg></span>
          <h2>{t(locale, 'Le son commence par quelques mots.')}</h2><p>{t(locale, 'Cherchez un ampli, un baffle, un créateur ou une couleur sonore.')}</p>
          <div className="tone3000-empty-tags"><span>{t(locale, 'NAM ampli')}</span><span>{t(locale, 'NAM ampli + baffle')}</span><span>{t(locale, 'IR / WAV')}</span></div>
        </div>}
      </div>
      {selectedTone && <aside className="tone3000-selection" data-tone3000-search-selection>
        <div className="tone3000-selection-image"><ToneImage tone={selectedTone}/></div>
        <div className="tone3000-selection-content"><span className="eyebrow">{t(locale, 'VOTRE SÉLECTION')}</span><h2>{selectedTone.name}</h2>
          <span className="tone3000-role-tag">{t(locale, gearLabel(selectedTone.gearType))}</span>
          {selectedTone.creator && <p className="tone3000-creator">{t(locale, 'Créateur : {p0}', { p0: selectedTone.creator })}</p>}
          {selectedTone.description && <p className="tone3000-selection-description">{selectedTone.description}</p>}
          {selectedTone.gearType === 'amp-cab' && <p className="tone3000-combo-note">{t(locale, 'Capture NAM incluant ampli et baffle. Aucune IR externe ajoutée.')}</p>}
          {access && <>
            <p className="tone3000-access-source">{t(locale, access.mode === 'api' ? 'Source : API TONE3000 authentifiée' : 'Source : page HTML publique')}</p>
            {access.mode === 'public-html' && access.apiStatus !== undefined && <p className="small-text muted">{t(locale, 'Réponse API : HTTP {p0}', { p0: access.apiStatus })}</p>}
            {access.limitation && <p className="small-text muted">{translateMessage(locale, access.limitation)}</p>}
            {access.download === 'authentication-required' ? <p>{t(locale, 'Authentification requise pour télécharger les fichiers.')}</p> : access.models.length ? <>
              <label className="field">{t(locale, 'Modèle à télécharger')}
                <select data-tone3000-search-model value={modelId} disabled={!!busy} onChange={event => {
                  setModelId(event.target.value); setDownloadedResourceId(undefined); setNotice(''); setAssetWarning('');
                }}>
                  <option value="">{t(locale, 'Choisir un modèle')}</option>
                  {access.models.map(model => <option key={model.id} value={String(model.id)}>{model.name}</option>)}
                </select>
              </label>
              <button className="primary tone3000-download" data-tone3000-search-download disabled={!!busy || !modelId}
                onClick={() => void download()}>{t(locale, 'Télécharger dans NAM & IR')}</button>
              {downloadedResourceId && <button className="secondary tone3000-download" data-tone3000-export-bundle disabled={!!busy}
                onClick={() => void exportBundle()}>{t(locale, 'Exporter fichier, fiche et image')}</button>}
              {downloadedResourceId && format === 'nam' && <ResourceTargetTransfer
                key={downloadedResourceId} locale={locale} resourceId={downloadedResourceId}
                resourceName={selectedTone.name} kind="nam" disabled={!!busy}
                preview={(target, id, name) => client.resourceTargetPreview(target, id, name)}
                apply={(target, previewId) => client.resourceTargetApply(target, downloadedResourceId, previewId)}
                recover={(target, id) => client.resourceTargetRecover(target, id)}
                onBusyChange={working => { setTransferring(working); onTransferBusyChange?.(working); }} onTransferred={() => onResourcesChanged()}/>}
              <p className="tone3000-retention-note">{t(locale, 'Fichier et métadonnées conservés localement. Image conservée lorsqu’elle est disponible.')}</p>
            </> : <p>{t(locale, 'Aucun modèle téléchargeable disponible pour ce tone.')}</p>}
          </>}
        </div>
      </aside>}
    </div>
    <footer className="tone3000-attribution">{t(locale, 'Powered by TONE3000')}</footer>
  </section>;
}
