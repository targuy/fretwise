import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { Locale } from './domain';
import type { Tone3000AccessReport } from './tone3000-domain';
import { t, translateMessage } from './i18n';

interface SearchTone {
  id: string; url: string; name: string; creator?: string;
  gearType?: string; modelsCount?: number;
}
interface SearchResult {
  query: string; format: 'nam' | 'ir'; source: 'api'; results: SearchTone[];
  total: number; page: number; totalPages: number;
}

/** Explicit keyword searches and model selection; credentials remain in account settings. */
export function Tone3000Search({ locale, onResourcesChanged, onOpenSettings }: {
  locale: Locale; onResourcesChanged: () => void; onOpenSettings?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState<'nam' | 'ir'>('nam');
  const [result, setResult] = useState<SearchResult>();
  const [selectedTone, setSelectedTone] = useState<SearchTone>();
  const [access, setAccess] = useState<Tone3000AccessReport>();
  const [modelId, setModelId] = useState('');
  const [busy, setBusy] = useState<'' | 'search' | 'inspect' | 'download'>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const operation = useRef(0);
  useEffect(() => () => { operation.current++; }, []);

  function reset() {
    operation.current++; setResult(undefined); setSelectedTone(undefined); setAccess(undefined);
    setModelId(''); setBusy(''); setError(''); setNotice('');
  }
  async function search(page = 1) {
    const text = query.trim();
    if (!text || page < 1 || page > 5) return;
    const current = ++operation.current;
    setBusy('search'); setError(''); setNotice(''); setResult(undefined);
    setSelectedTone(undefined); setAccess(undefined); setModelId('');
    try {
      const next = await client.tone3000Search({ query: text, format, page });
      if (current === operation.current) setResult(next);
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : 'Recherche TONE3000 indisponible.');
    } finally { if (current === operation.current) setBusy(''); }
  }
  async function inspect(tone: SearchTone) {
    const current = ++operation.current;
    setBusy('inspect'); setError(''); setNotice(''); setSelectedTone(tone); setAccess(undefined); setModelId('');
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
    setBusy('download'); setError(''); setNotice('');
    try {
      await client.tone3000Download(selectedTone.url, modelId);
      // The completed import must refresh the library even if this panel was unmounted.
      onResourcesChanged();
      if (current === operation.current) setNotice('Fichier téléchargé dans la bibliothèque NAM & IR.');
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.');
    } finally { if (current === operation.current) setBusy(''); }
  }
  async function openWebsite() {
    const url = new URL('https://www.tone3000.com/search');
    url.searchParams.set('q', query.trim()); url.searchParams.set('format', format);
    if (format === 'nam') url.searchParams.set('architecture', '2');
    try { await client.openExternal(url.href); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.'); }
  }
  const locked = busy === 'download';
  return <section className="settings-section" data-tone3000-search>
    <div className="settings-section-heading"><div>
      <h2>{t(locale, 'Chercher un NAM ou une IR sur TONE3000')}</h2>
      <p>{t(locale, 'Saisissez les mots-clés du son recherché, puis choisissez un tone et son modèle.')}</p>
    </div></div>
    <form className="settings-ai-fields" onSubmit={event => { event.preventDefault(); if (!busy) void search(); }}>
      <label className="field">{t(locale, 'Mots-clés du son recherché')}
        <input data-tone3000-query value={query} maxLength={300} disabled={locked}
          onChange={event => { reset(); setQuery(event.target.value); }}/>
      </label>
      <label className="field">{t(locale, 'Format recherché')}
        <select data-tone3000-search-format value={format} disabled={locked}
          onChange={event => { reset(); setFormat(event.target.value as 'nam' | 'ir'); }}>
          <option value="nam">{t(locale, 'NAM A2')}</option><option value="ir">{t(locale, 'IR / WAV')}</option>
        </select>
      </label>
      <button className="primary" data-tone3000-search-submit type="submit" disabled={!!busy || !query.trim()}>
        {t(locale, 'Rechercher sur TONE3000')}
      </button>
    </form>
    {result && <div data-tone3000-search-results>
      <p>{t(locale, 'Résultats API TONE3000 : {p0}', { p0: result.total })}</p>
      {result.results.length === 0 && <p>{t(locale, 'Aucun tone trouvé pour ces mots-clés.')}</p>}
      <div className="credential-grid">{result.results.map(tone => <article className="credential-card" key={tone.id}>
        <h3>{tone.name}</h3>
        {tone.creator && <p>{t(locale, 'Créateur : {p0}', { p0: tone.creator })}</p>}
        {tone.modelsCount !== undefined && <p>{t(locale, 'Modèles : {p0}', { p0: tone.modelsCount })}</p>}
        <button className="secondary" data-tone3000-select={tone.id} disabled={!!busy}
          onClick={() => void inspect(tone)}>{t(locale, 'Choisir ce tone')}</button>
      </article>)}</div>
      <div className="credential-actions">
        <button className="secondary" disabled={!!busy || result.page <= 1}
          onClick={() => void search(result.page - 1)}>{t(locale, 'Page précédente')}</button>
        <span>{t(locale, 'Page {p0} sur {p1}', { p0: result.page, p1: Math.min(5, Math.max(1, result.totalPages)) })}</span>
        <button className="secondary" disabled={!!busy || result.page >= Math.min(5, result.totalPages)}
          onClick={() => void search(result.page + 1)}>{t(locale, 'Page suivante')}</button>
      </div>
    </div>}
    {selectedTone && access && <div className="info-panel" data-tone3000-search-selection>
      <strong>{selectedTone.name}</strong>
      <p>{t(locale, access.mode === 'api' ? 'Source : API TONE3000 authentifiée' : 'Source : page HTML publique')}</p>
      {access.mode === 'public-html' && access.apiStatus !== undefined && <p>{t(locale, 'Réponse API : HTTP {p0}', { p0: access.apiStatus })}</p>}
      {access.limitation && <p className="small-text muted">{translateMessage(locale, access.limitation)}</p>}
      {access.download === 'authentication-required' ? <p>{t(locale, 'Authentification requise pour télécharger les fichiers.')}</p> : access.models.length ? <>
        <label className="field">{t(locale, 'Modèle à télécharger')}
          <select data-tone3000-search-model value={modelId} disabled={!!busy} onChange={event => setModelId(event.target.value)}>
            <option value="">{t(locale, 'Choisir un modèle')}</option>
            {access.models.map(model => <option key={model.id} value={String(model.id)}>{model.name}</option>)}
          </select>
        </label>
        <button className="primary" data-tone3000-search-download disabled={!!busy || !modelId}
          onClick={() => void download()}>{t(locale, 'Télécharger dans NAM & IR')}</button>
      </> : <p>{t(locale, 'Aucun modèle téléchargeable disponible pour ce tone.')}</p>}
    </div>}
    {(busy || error || notice) && <div className={`modal-result ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>
      {busy ? t(locale, 'Chargement…') : translateMessage(locale, error || notice)}
    </div>}
    {error && <div className="credential-actions">
      {onOpenSettings && <button className="secondary" disabled={locked} onClick={onOpenSettings}>{t(locale, 'Ouvrir les paramètres TONE3000')}</button>}
      <button className="text-button" disabled={locked || !query.trim()} onClick={() => void openWebsite()}>
        {t(locale, 'Poursuivre sur le site TONE3000')}
      </button>
    </div>}
  </section>;
}
