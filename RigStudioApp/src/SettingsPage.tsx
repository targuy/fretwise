import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { client } from './client';
import { TARGET_LABELS } from './domain';
import type { AICredentialStatus, AIKeyProvider, AppSettings, FretWiseLinkStatus, Locale, Target } from './domain';
import { t, translateMessage } from './i18n';
import { LanguageMenu } from './LanguageMenu';
import { rebaseSettingsDraft } from './settings-workflow';
import { Tone3000Settings } from './Tone3000Settings';

interface Props {
  locale: Locale; settings: AppSettings; credentials: AICredentialStatus;
  onSave: (settings: AppSettings) => Promise<AppSettings>;
  onLanguage: (locale: Locale) => void; onCredentials: (status: AICredentialStatus) => void;
  onDirty: (dirty: boolean) => void; connection: ReactNode;
  fretwiseLink: FretWiseLinkStatus;
  onFretwiseConnect: (origin: string, code: string) => Promise<FretWiseLinkStatus>;
  onFretwiseDisconnect: () => Promise<FretWiseLinkStatus>;
  suggestedFretwiseOrigin?: string;
  usage?: ReactNode;
  onResourcesChanged?: () => void;
}
export function SettingsPage({ locale, settings, credentials, onSave, onLanguage, onCredentials, onDirty, connection,
  fretwiseLink, onFretwiseConnect, onFretwiseDisconnect, suggestedFretwiseOrigin, usage, onResourcesChanged }: Props) {
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const previous = useRef(settings);
  const [keys, setKeys] = useState<Record<AIKeyProvider, string>>({ openai: '', anthropic: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [toneDirty, setToneDirty] = useState(false);
  const [fretwiseOrigin, setFretwiseOrigin] = useState(fretwiseLink.origin || suggestedFretwiseOrigin || '');
  const [fretwiseCode, setFretwiseCode] = useState('');
  const [confirmFretwiseOrigin, setConfirmFretwiseOrigin] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  useEffect(() => {
    if (!fretwiseLink.connected && suggestedFretwiseOrigin && !fretwiseOrigin) {
      setFretwiseOrigin(suggestedFretwiseOrigin);
    }
  }, [fretwiseLink.connected, suggestedFretwiseOrigin, fretwiseOrigin]);
  useEffect(() => { const base = previous.current; setDraft(value => rebaseSettingsDraft(value, base, settings)); previous.current = settings; }, [settings]);
  useEffect(() => { onDirty(dirty || !!keys.openai || !!keys.anthropic || toneDirty); }, [dirty, keys, toneDirty, onDirty]);
  const patchAI = (patch: Partial<AppSettings['ai']>) => setDraft({ ...draft, ai: { ...draft.ai, ...patch } });
  async function save() {
    setBusy(true); setError(''); setNotice('');
    try { setDraft(await onSave(draft)); setNotice('Paramètres enregistrés.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  async function keyAction(provider: AIKeyProvider, action: 'save' | 'remove' | 'reuse') {
    setBusy(true); setError(''); setNotice('');
    try {
      const status = await client.setAIKey({ provider, action, ...(action === 'save' ? { key: keys[provider].trim() } : {}) });
      onCredentials(status); setKeys(value => ({ ...value, [provider]: '' }));
      setNotice(action === 'save' ? 'Clé enregistrée localement. Aucun appel IA de test effectué.' : action === 'remove' ? 'Clé locale retirée. Réutilisation automatique des anciennes clés désactivée.' : 'Réutilisation de la configuration existante activée.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  async function connectFretWise() {
    setBusy(true); setError(''); setNotice('');
    try {
      await onFretwiseConnect(fretwiseOrigin.trim(), fretwiseCode.trim());
      setFretwiseCode(''); setConfirmFretwiseOrigin(false);
      setNotice('RigStudio est connecté à FretWise.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  async function disconnectFretWise() {
    setBusy(true); setError(''); setNotice('');
    try {
      await onFretwiseDisconnect();
      setNotice('RigStudio est déconnecté de FretWise.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  const sourceLabels = { local: t(locale, 'Clé locale RigStudio'), legacy: t(locale, 'Configuration existante du Studio'), environment: t(locale, 'Variable d’environnement'), none: t(locale, 'Aucune clé configurée'), disabled: t(locale, 'Clé désactivée') };
  return <div className="page-content settings-page">
    <div className="page-heading"><div><span className="eyebrow">{t(locale, 'VOTRE ATELIER, VOS CHOIX')}</span><h1>{t(locale, 'Paramètres')}</h1><p>{t(locale, 'Choisissez votre langue, vos appareils et les services de conception IA.')}</p></div><span className="count-tag">{t(locale, 'Enregistré sur cet ordinateur')}</span></div>
    <fieldset disabled={busy} className="settings-controls">
      <section className="settings-section"><div className="settings-section-heading"><span className="settings-number">01</span><div><h2>{t(locale, 'Langue de l’application')}</h2><p>{t(locale, 'Le changement est immédiat et conserve les brouillons ouverts.')}</p></div></div><LanguageMenu locale={locale} onChange={onLanguage}/></section>
      <section className="settings-section"><div className="settings-section-heading"><span className="settings-number">02</span><div><h2>{t(locale, 'Mes appareils possédés')}</h2><p>{t(locale, 'Les appareils cochés sont proposés pour adapter et exporter vos rigs. Les créations existantes restent conservées.')}</p></div></div>
        <div className="owned-device-grid">{(['headrush', 'valeton', 'tone3000'] as Target[]).map(target => <label className={`owned-device-choice ${draft.ownedDevices.includes(target) ? 'selected' : ''}`} key={target}><input data-device={target} type="checkbox" checked={draft.ownedDevices.includes(target)} onChange={event => setDraft({ ...draft, ownedDevices: event.target.checked ? [...draft.ownedDevices, target] : draft.ownedDevices.filter(value => value !== target) })}/><span><strong>{t(locale, TARGET_LABELS[target])}</strong><small>{t(locale, target === 'headrush' ? 'Connexion réseau au Core' : target === 'valeton' ? 'Export de fichier PRST' : 'Preset du plugin PC')}</small></span></label>)}</div>
        {!draft.ownedDevices.length && <p className="info-panel">{t(locale, 'Aucun appareil sélectionné. La conception générique, la bibliothèque et les exports PDF / JSON restent disponibles.')}</p>}
      </section>
      <section className="settings-section"><div className="settings-section-heading"><span className="settings-number">03</span><div><h2>{t(locale, 'Conception par intelligence artificielle')}</h2><p>{t(locale, 'Choisissez le fournisseur et le modèle. Les demandes IA utilisent votre compte auprès de ce fournisseur.')}</p></div></div>
        <div className="settings-ai-fields"><label className="field">{t(locale, 'Fournisseur IA')}<select data-setting="provider" value={draft.ai.provider} onChange={event => patchAI({ provider: event.target.value as AppSettings['ai']['provider'] })}><option value="manual">{t(locale, 'Mode manuel — sans IA')}</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option></select></label><label className="field">{t(locale, 'Modèle OpenAI')}<input data-setting="openaiModel" value={draft.ai.openaiModel} onChange={event => patchAI({ openaiModel: event.target.value })} spellCheck={false} maxLength={120}/></label><label className="field">{t(locale, 'Modèle Anthropic')}<input data-setting="anthropicModel" value={draft.ai.anthropicModel} onChange={event => patchAI({ anthropicModel: event.target.value })} spellCheck={false} maxLength={120}/></label></div>
        <label className="checkbox-line settings-web-search"><input data-setting="webSearch" type="checkbox" checked={draft.ai.webSearch} onChange={event => patchAI({ webSearch: event.target.checked })}/><span><strong>{t(locale, 'Autoriser la recherche web pour la conception')}</strong><small>{t(locale, 'Lorsque le fournisseur le permet, la recherche peut compléter les références musicales. Aucun appel n’est lancé en enregistrant les paramètres.')}</small></span></label>
        <div className="settings-save"><span>{t(locale, dirty ? 'Modifications à enregistrer' : 'Paramètres enregistrés')}</span><button data-action="save-settings" className="primary" disabled={!dirty || !draft.ai.openaiModel.trim() || !draft.ai.anthropicModel.trim()} onClick={() => void save()}>{t(locale, 'Enregistrer les paramètres')}</button>{dirty && <button className="text-button" onClick={() => setDraft(structuredClone(settings))}>{t(locale, 'Annuler les modifications')}</button>}</div>
      </section>
      <section className="settings-section"><div className="settings-section-heading"><span className="settings-number">04</span><div><h2>{t(locale, 'Clés des fournisseurs IA')}</h2><p>{t(locale, 'Les clés existantes ne sont jamais affichées. Une nouvelle clé se saisit uniquement pour la remplacer.')}</p></div></div>
        <div className="credential-grid">{(['openai', 'anthropic'] as AIKeyProvider[]).map(provider => <section className="credential-card" key={provider}><div><h3>{provider === 'openai' ? 'OpenAI' : 'Anthropic'}</h3><span className={credentials[provider].configured ? 'credential-ready' : 'needs-review'}>{t(locale, credentials[provider].configured ? 'Configurée' : 'Non configurée')}</span></div><p>{t(locale, sourceLabels[credentials[provider].source])}</p><label className="field">{t(locale, 'Nouvelle clé')}<input type="password" value={keys[provider]} autoComplete="new-password" spellCheck={false} placeholder={t(locale, 'Saisir une clé pour la remplacer')} onChange={event => setKeys({ ...keys, [provider]: event.target.value })}/></label><div className="credential-actions"><button className="secondary" disabled={!keys[provider].trim()} onClick={() => void keyAction(provider, 'save')}>{t(locale, 'Enregistrer la clé')}</button><button className="text-button danger" onClick={() => void keyAction(provider, 'remove')}>{t(locale, 'Retirer la clé locale')}</button><button className="text-button" onClick={() => void keyAction(provider, 'reuse')}>{t(locale, 'Réutiliser la configuration existante')}</button></div></section>)}</div>
      </section>
      <section className="settings-section fretwise-link-settings"><div className="settings-section-heading"><span className="settings-number">05</span><div><h2>{t(locale, 'Connexion FretWise')}</h2><p>{t(locale, 'Le code est envoyé une fois en HTTPS à l’origine confirmée, jamais dans un lien.')}</p></div></div>
        <div className="fretwise-link-status" role="status">
          <strong className={fretwiseLink.connected ? 'credential-ready' : 'needs-review'}>{t(locale, fretwiseLink.connected ? 'RigStudio connecté' : 'RigStudio n’est pas connecté.')}</strong>
          {fretwiseLink.connected && <span>{t(locale, 'Origine vérifiée : {p0}', { p0: fretwiseLink.origin })}</span>}
        </div>
        {!fretwiseLink.secureStorageAvailable && <p className="info-panel">{t(locale, 'Stockage système chiffré indisponible. Configurez un trousseau système avant liaison.')}</p>}
        <label className="field fretwise-link-field">{t(locale, 'Origine HTTPS publique')}<input type="url" value={fretwiseOrigin} autoComplete="url" spellCheck={false} placeholder="https://fretwise.example" onChange={event => { setFretwiseOrigin(event.target.value); setConfirmFretwiseOrigin(false); }}/><small>{t(locale, 'Confirmez le domaine FretWise public. RigStudio n’utilise jamais automatiquement l’origine d’une demande de morceau.')}</small></label>
        <label className="field fretwise-link-field">{t(locale, 'Code de liaison')}<input type="password" value={fretwiseCode} autoComplete="off" spellCheck={false} maxLength={256} placeholder={t(locale, 'Collez le code à usage unique généré par FretWise.')} onChange={event => setFretwiseCode(event.target.value)}/><small>{t(locale, 'Collez le code à usage unique généré par FretWise. Aucun mot de passe ni cookie requis.')}</small></label>
        <label className="checkbox-line fretwise-link-confirm"><input type="checkbox" checked={confirmFretwiseOrigin} onChange={event => setConfirmFretwiseOrigin(event.target.checked)}/><span>{t(locale, 'J’ai vérifié et confirme cette origine FretWise.')}</span></label>
        <div className="fretwise-link-actions">
          <button className="primary" disabled={!fretwiseLink.secureStorageAvailable || !fretwiseCode.trim() || !confirmFretwiseOrigin || !fretwiseOrigin.trim()} onClick={() => void connectFretWise()}>{t(locale, 'Connecter RigStudio')}</button>
          {fretwiseLink.connected && <button className="text-button danger" onClick={() => void disconnectFretWise()}>{t(locale, 'Déconnecter')}</button>}
        </div>
      </section>
      {(error || notice || busy) && <div className={`modal-result ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>{busy ? t(locale, 'Enregistrement…') : translateMessage(locale, error || notice)}</div>}
    </fieldset>
    <Tone3000Settings locale={locale} onDirty={setToneDirty} onResourcesChanged={onResourcesChanged}/>
    {usage}
    {connection}
  </div>;
}
