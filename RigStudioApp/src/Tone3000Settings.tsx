import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { Locale } from './domain';
import type { Tone3000AccessReport, Tone3000AuthStatus, Tone3000DeviceGrant } from './tone3000-domain';
import { t, translateMessage } from './i18n';
import { tone3000SessionPresentation } from './tone3000-session-workflow';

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
  const [advanced, setAdvanced] = useState(false);
  const [editingClient, setEditingClient] = useState(false);
  const [confirmReplacement, setConfirmReplacement] = useState(false);
  const showClientEditor = editingClient || !status?.clientId;
  const dirty = !!token || showClientEditor && !!clientId.trim() && clientId.trim() !== status?.clientId;
  const replacementNeedsConfirmation = !!status?.configured && !!status.clientId && clientId.trim() !== status.clientId;
  const presentation = tone3000SessionPresentation(status);
  const generation = useRef(0);
  const controls = useRef({ busy, grant: !!grant, dirty });
  controls.current = { busy, grant: !!grant, dirty };

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    let active = true;
    let reading = false;
    async function refresh() {
      if (!active || reading || controls.current.busy || controls.current.grant || controls.current.dirty) return;
      reading = true;
      const current = ++generation.current;
      setStatus(previous => previous ? { ...previous, state: 'checking' } : previous);
      try {
        const value = await client.tone3000Status();
        if (active && current === generation.current) { setStatus(value); setGrant(value.pending); }
      } catch {
        if (active && current === generation.current) setStatus(previous => ({
          clientId: '', configured: false, encryptionAvailable: false, ...previous,
          state: 'offline', error: 'Connexion TONE3000 indisponible. Session conservée ; réessayez.',
        }));
      } finally { reading = false; }
    }
    const focus = () => { void refresh(); };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 60000);
    window.addEventListener('focus', focus);
    window.addEventListener('online', focus);
    return () => { active = false; generation.current++; window.clearInterval(timer); window.removeEventListener('focus', focus); window.removeEventListener('online', focus); };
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
        if (result.state === 'unverified') {
          setGrant(undefined); setError(result.status.error || 'Connexion TONE3000 indisponible. Session conservée ; réessayez.'); return;
        }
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
    generation.current++; controls.current.busy = true;
    setBusy(true); setError(''); setNotice('');
    try { await task(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Connexion TONE3000 indisponible.'); }
    finally { controls.current.busy = false; setBusy(false); }
  }
  async function connect() {
    const checked = await client.tone3000Verify();
    setStatus(checked);
    if (checked.state === 'connected') { setNotice('Compte TONE3000 déjà connecté. Aucune nouvelle autorisation nécessaire.'); return; }
    if (!['disconnected', 'reauth-required'].includes(checked.state)) throw new Error(checked.error || 'Connexion TONE3000 indisponible. Session conservée ; réessayez.');
    const next = await client.tone3000Start();
    setGrant(next);
    await client.tone3000OpenLogin();
  }
  return <section className="settings-section" data-tone3000-settings>
    <div className="settings-section-heading"><span className="settings-number">05</span><div>
      <h2>{t(locale, 'Compte TONE3000')}</h2>
      <p>{t(locale, status?.canRefresh ? 'Votre compte reste connecté. La session est vérifiée et renouvelée automatiquement.' : 'La connexion est vérifiée automatiquement. Une nouvelle autorisation est demandée uniquement si nécessaire.')}</p>
    </div></div>
    <p className={presentation.connected ? 'credential-ready' : 'needs-review'} data-tone3000-status data-tone3000-state={status?.state ?? 'checking'}>
      {t(locale, presentation.label)}
    </p>
    {(status?.account?.displayName || status?.account?.username) && <p data-tone3000-account>
      {t(locale, 'Compte : {p0}', { p0: status.account.displayName || status.account.username! })}
      {status.account.displayName && status.account.username && <small>{' · @'}{status.account.username}</small>}
    </p>}
    {status?.verifiedAt && <p className="small-text muted" data-tone3000-verified>
      {t(locale, 'Dernière vérification : {p0}', { p0: new Date(status.verifiedAt).toLocaleString(locale) })}
    </p>}
    {status?.error && <p className="info-panel" role="status">{translateMessage(locale, status.error)}</p>}
    <p className="small-text muted">{t(locale, 'Sans connexion, certaines pages publiques fournissent métadonnées et fichiers publics. Le téléchargement API nécessite une authentification.')}</p>
    <fieldset disabled={busy || !status} className="settings-controls">
      <div className="credential-actions">
        {presentation.canConnect && <button className="primary" data-tone3000-connect disabled={!status?.clientId || dirty || !status.encryptionAvailable || !!grant}
          onClick={() => void action(connect)}>{t(locale, status?.state === 'reauth-required' ? 'Reconnecter TONE3000' : 'Connecter TONE3000')}</button>}
        {presentation.canVerify && <button className="secondary" data-tone3000-verify disabled={dirty || !!grant}
          onClick={() => void action(async () => {
            const checked = await client.tone3000Verify(); setStatus(checked);
            if (checked.state === 'connected') setNotice('Connexion TONE3000 vérifiée.');
          })}>{t(locale, 'Actualiser la connexion')}</button>}
        <button data-tone3000-disconnect className="text-button danger" disabled={!status?.configured && !grant}
          onClick={() => void action(async () => {
            setStatus(await client.tone3000Disconnect()); setGrant(undefined); setToken(''); setAccess(undefined);
            setNotice('Compte TONE3000 déconnecté.');
          })}>{t(locale, 'Déconnecter TONE3000')}</button>
      </div>
      {!status?.encryptionAvailable && <p className="info-panel">{t(locale, 'Chiffrement système indisponible. Connexion locale désactivée.')}</p>}
      {presentation.canConnect && !status?.clientId && <p className="small-text muted">{t(locale, 'L’accès à l’application doit être configuré une seule fois dans les paramètres avancés.')}</p>}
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
      <details data-tone3000-advanced open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
        <summary>{t(locale, 'Paramètres avancés TONE3000')}</summary>
        <p className="small-text muted">{t(locale, 'L’identifiant public identifie RigStudio auprès de TONE3000. Ce n’est ni votre adresse e-mail, ni votre connexion utilisateur.')}</p>
        {!!status?.clientId && <p className="small-text" data-tone3000-client-stored>{t(locale, 'Identifiant d’application déjà enregistré.')}</p>}
        {!showClientEditor && <button className="text-button" data-tone3000-edit-client disabled={!!grant}
          onClick={() => { setEditingClient(true); setConfirmReplacement(false); }}>{t(locale, 'Remplacer l’identifiant d’application')}</button>}
        {showClientEditor && <div>
          <label className="field">{t(locale, 'Identifiant public de l’application TONE3000')}
            <input data-tone3000-client-id value={clientId} onChange={event => { setClientId(event.target.value); setConfirmReplacement(false); }}
              autoComplete="off" spellCheck={false} maxLength={255}/>
          </label>
          {replacementNeedsConfirmation && <label className="checkbox-line">
            <input data-tone3000-confirm-client type="checkbox" checked={confirmReplacement} onChange={event => setConfirmReplacement(event.target.checked)}/>
            <span>{t(locale, 'Je confirme le remplacement de l’identifiant et la déconnexion du compte TONE3000.')}</span>
          </label>}
          <div className="credential-actions">
            <button className="secondary" data-tone3000-save-client disabled={!clientId.trim() || clientId.trim() === status?.clientId || !!grant || replacementNeedsConfirmation && !confirmReplacement}
              onClick={() => void action(async () => {
                const next = await client.tone3000SaveClientId(clientId.trim());
                setStatus(next); setClientId(''); setEditingClient(false); setConfirmReplacement(false);
                setAccess(undefined); setNotice('Identifiant TONE3000 enregistré.');
              })}>{t(locale, 'Enregistrer l’identifiant')}</button>
            {editingClient && <button className="text-button" onClick={() => { setEditingClient(false); setClientId(''); setConfirmReplacement(false); }}>
              {t(locale, 'Annuler les modifications')}
            </button>}
          </div>
        </div>}
        <button className="text-button" onClick={() => void action(() => client.openExternal('https://www.tone3000.com/api'))}>{t(locale, 'Configurer l’accès TONE3000')}</button>
        <h3>{t(locale, 'Utiliser un jeton OAuth existant')}</h3>
        <p className="small-text muted">{t(locale, 'Jeton utilisateur uniquement. Les clés secrètes serveur ne sont pas acceptées.')}</p>
        <label className="field">{t(locale, 'Nouveau jeton OAuth')}
          <input data-tone3000-token type="password" value={token} autoComplete="new-password" spellCheck={false}
            maxLength={8192} onChange={event => setToken(event.target.value)}/>
        </label>
        <button data-tone3000-save-token className="secondary" disabled={!token.trim() || !status?.encryptionAvailable || !!grant}
          onClick={() => void action(async () => {
            const value = token.trim(); setToken('');
            setStatus(await client.tone3000SetToken(value)); setAccess(undefined);
            const checked = await client.tone3000Verify(); setStatus(checked);
            setNotice(checked.state === 'connected' ? 'Compte TONE3000 connecté.' : 'Jeton TONE3000 enregistré et chiffré.');
          })}>{t(locale, 'Enregistrer le jeton')}</button>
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
      </details>
    </fieldset>
    {(error || notice || busy) && <div className={`modal-result ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>
      {busy ? t(locale, 'Chargement…') : translateMessage(locale, error || notice)}
    </div>}
  </section>;
}
