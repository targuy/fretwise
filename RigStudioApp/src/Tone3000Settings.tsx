import { useEffect, useState } from 'react';
import { client } from './client';
import type { Locale } from './domain';
import type { Tone3000AccessReport, Tone3000AuthStatus, Tone3000DeviceGrant } from './tone3000-domain';
import { t, translateMessage } from './i18n';

/** Account settings expose status and a temporary user code, never stored credentials. */
export function Tone3000Settings({ locale, onDirty, onResourcesChanged }: {
  locale: Locale; onDirty: (dirty: boolean) => void; onResourcesChanged?: () => void;
}) {
  const [status, setStatus] = useState<Tone3000AuthStatus>();
  const [clientId, setClientId] = useState('');
  const [token, setToken] = useState('');
  const [grant, setGrant] = useState<Tone3000DeviceGrant>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [url, setUrl] = useState('');
  const [access, setAccess] = useState<Tone3000AccessReport>();
  const [selectedModel, setSelectedModel] = useState('');
  const dirty = !!token || clientId !== (status?.clientId ?? '');

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    let active = true;
    void client.tone3000Status().then(value => {
      if (active) { setStatus(value); setClientId(value.clientId); setGrant(value.pending); }
    }).catch(() => { if (active) setError('Connexion TONE3000 indisponible.'); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!grant) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const interval = Math.max(1, grant.interval) * 1000;
    async function poll() {
      if (!active) return;
      if (Date.now() >= grant!.expiresAt) {
        setGrant(undefined); setError('Code TONE3000 expiré. Recommencez la connexion.');
        void client.tone3000Cancel().catch(() => undefined); return;
      }
      try {
        const result = await client.tone3000Poll();
        if (!active) return;
        setStatus(result.status);
        if (result.state === 'connected') {
          setGrant(undefined); setAccess(undefined); setNotice('Compte TONE3000 connecté.'); return;
        }
        timer = setTimeout(poll, Math.max(1, result.status.pending?.interval ?? grant!.interval) * 1000);
      } catch (cause) {
        if (active) {
          setGrant(undefined);
          setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.');
        }
      }
    }
    timer = setTimeout(poll, interval);
    return () => { active = false; clearTimeout(timer); };
  }, [grant]);

  async function action(task: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await task(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.'); }
    finally { setBusy(false); }
  }
  async function connect() {
    const next = await client.tone3000Start();
    setGrant(next);
    await client.tone3000OpenLogin();
  }
  const expired = status?.expiresAt !== undefined && status.expiresAt <= Date.now();
  return <section className="settings-section" data-tone3000-settings>
    <div className="settings-section-heading"><span className="settings-number">05</span><div>
      <h2>{t(locale, 'Compte TONE3000')}</h2>
      <p>{t(locale, 'Connectez votre compte pour accéder aux modèles et télécharger leurs fichiers.')}</p>
    </div></div>
    <p className={status?.configured ? 'credential-ready' : 'needs-review'} data-tone3000-status>
      {t(locale, !status ? 'Chargement…' : status.configured ? expired ? 'Session TONE3000 à renouveler' : 'Authentification TONE3000 configurée' : 'Compte TONE3000 non connecté')}
    </p>
    <p className="small-text muted">{t(locale, 'Sans connexion, certaines pages publiques fournissent métadonnées et fichiers publics. Le téléchargement API nécessite une authentification.')}</p>
    <fieldset disabled={busy || !status} className="settings-controls">
      <label className="field">{t(locale, 'Identifiant public de l’application TONE3000')}
        <input data-tone3000-client-id value={clientId} onChange={event => setClientId(event.target.value)}
          autoComplete="off" spellCheck={false} maxLength={512}/>
      </label>
      <div className="credential-actions">
        <button className="secondary" data-tone3000-save-client disabled={!clientId.trim() || clientId === status?.clientId || !!grant}
          onClick={() => void action(async () => {
            const next = await client.tone3000SaveClientId(clientId.trim());
            setStatus(next); setClientId(next.clientId); setAccess(undefined); setNotice('Identifiant TONE3000 enregistré.');
          })}>{t(locale, 'Enregistrer l’identifiant')}</button>
        <button className="text-button" onClick={() => void action(() => client.openExternal('https://www.tone3000.com/api'))}>
          {t(locale, 'Configurer l’accès TONE3000')}
        </button>
      </div>
      {!status?.encryptionAvailable && <p className="info-panel">{t(locale, 'Chiffrement système indisponible. Connexion locale désactivée.')}</p>}
      <div className="credential-actions">
        <button className="primary" data-tone3000-connect disabled={!status?.clientId || dirty || !status.encryptionAvailable || !!grant}
          onClick={() => void action(connect)}>{t(locale, 'Connecter TONE3000')}</button>
        <button data-tone3000-disconnect className="text-button danger" disabled={!status?.configured && !grant}
          onClick={() => void action(async () => {
            setStatus(await client.tone3000Disconnect()); setGrant(undefined); setToken(''); setAccess(undefined);
            setNotice('Compte TONE3000 déconnecté.');
          })}>{t(locale, 'Déconnecter TONE3000')}</button>
      </div>
      {grant && <div className="info-panel" data-tone3000-grant>
        <p>{t(locale, 'Saisissez ce code sur TONE3000, puis autorisez la connexion :')}</p>
        <strong>{grant.userCode}</strong>
        <p>{t(locale, 'Expiration : {p0}', { p0: new Date(grant.expiresAt).toLocaleTimeString(locale) })}</p>
        <div className="credential-actions">
          <button className="secondary" onClick={() => void action(() => client.tone3000OpenLogin())}>{t(locale, 'Ouvrir la page de connexion')}</button>
          <button className="text-button" onClick={() => void action(async () => {
            setStatus(await client.tone3000Cancel()); setGrant(undefined);
          })}>{t(locale, 'Annuler la connexion')}</button>
        </div>
      </div>}
      <details><summary>{t(locale, 'Utiliser un jeton OAuth existant')}</summary>
        <p className="small-text muted">{t(locale, 'Jeton utilisateur uniquement. Les clés secrètes serveur ne sont pas acceptées.')}</p>
        <label className="field">{t(locale, 'Nouveau jeton OAuth')}
          <input data-tone3000-token type="password" value={token} autoComplete="new-password" spellCheck={false}
            maxLength={8192} onChange={event => setToken(event.target.value)}/>
        </label>
        <button data-tone3000-save-token className="secondary" disabled={!token.trim() || !status?.encryptionAvailable || !!grant}
          onClick={() => void action(async () => {
            const value = token.trim(); setToken('');
            setStatus(await client.tone3000SetToken(value)); setAccess(undefined); setNotice('Jeton TONE3000 enregistré et chiffré.');
          })}>{t(locale, 'Enregistrer le jeton')}</button>
      </details>
      <label className="field">{t(locale, 'URL du tone à vérifier')}
        <input data-tone3000-url type="url" value={url} onChange={event => { setUrl(event.target.value); setAccess(undefined); setSelectedModel(''); }}
          placeholder="https://www.tone3000.com/tones/soldano-slo100-90311" spellCheck={false} maxLength={1000}/>
      </label>
      <button className="secondary" disabled={!url.trim()} data-tone3000-inspect onClick={() => void action(async () => {
        setAccess(undefined); setSelectedModel(''); setAccess(await client.tone3000Inspect(url.trim()));
      })}>{t(locale, 'Vérifier l’accès')}</button>
      {access && <div className="info-panel" data-tone3000-access>
        <strong>{access.resource.name}</strong>
        <p>{t(locale, access.mode === 'api' ? 'Source : API TONE3000 authentifiée' : 'Source : page HTML publique')}</p>
        {access.mode === 'public-html' && access.apiStatus !== undefined && <p>
          {t(locale, 'Réponse API : HTTP {p0}', { p0: access.apiStatus })}
        </p>}
        <p>{t(locale, 'Modèles accessibles : {p0}', { p0: access.models.length })}</p>
        <p>{t(locale, access.download === 'authenticated-api' ? 'Téléchargement disponible par API authentifiée.' : access.download === 'public-html' ? 'Téléchargement disponible par lien public de cette page.' : 'Authentification requise pour télécharger les fichiers.')}</p>
        {access.limitation && <p className="small-text muted">{translateMessage(locale, access.limitation)}</p>}
        {access.models.length > 0 && access.download !== 'authentication-required' && <>
          <label className="field">{t(locale, 'Modèle à télécharger')}
            <select data-tone3000-model value={selectedModel} onChange={event => setSelectedModel(event.target.value)}>
              <option value="">{t(locale, 'Choisir un modèle')}</option>
              {access.models.map(model => <option key={model.id} value={String(model.id)}>{model.name}</option>)}
            </select>
          </label>
          <button className="primary" data-tone3000-download disabled={!selectedModel}
            onClick={() => void action(async () => {
              await client.tone3000Download(url.trim(), selectedModel);
              setNotice('Fichier téléchargé dans la bibliothèque NAM & IR.');
              onResourcesChanged?.();
            })}>{t(locale, 'Télécharger dans NAM & IR')}</button>
        </>}
      </div>}
    </fieldset>
    {(error || notice || busy) && <div className={`modal-result ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>
      {busy ? t(locale, 'Chargement…') : translateMessage(locale, error || notice)}
    </div>}
  </section>;
}
