/** One card per AI service: connect it, pick a model from its own list, use it. */
import { useRef, useState } from 'react';
import { client } from './client';
import type { AICredentialStatus, AIKeyProvider, AIModelInfo, AIProviderId, AppSettings, Locale } from './domain';
import { AI_PROVIDERS, aiBlocker, baseUrlOf, isAIProvider, modelOf, providerInfo, withModel } from './ai-providers';
import type { AIProviderInfo } from './ai-providers';
import { t, translateMessage } from './i18n';

interface Props {
  locale: Locale;
  ai: AppSettings['ai'];
  savedProvider: AppSettings['ai']['provider'];
  credentials: AICredentialStatus;
  keys: Record<AIKeyProvider, string>;
  onKeys: (keys: Record<AIKeyProvider, string>) => void;
  onKeyAction: (provider: AIKeyProvider, action: 'save' | 'remove' | 'reuse') => Promise<boolean>;
  onChange: (ai: AppSettings['ai']) => void;
  /** Applies the choice at once, without a second click on the general save button. */
  onUse: (ai: AppSettings['ai']) => void;
}
interface ModelList { models?: AIModelInfo[]; error?: string; loading?: boolean }
const VISIBLE_MODELS = 60;

export function modelFacts(locale: Locale, model: AIModelInfo): string {
  return [model.name, model.size, model.contextTokens ? t(locale, 'Contexte : {p0}', { p0: model.contextTokens.toLocaleString(locale) }) : '',
    model.inputPrice !== undefined && model.outputPrice !== undefined ? t(locale, '{p0} $ lus / {p1} $ écrits par million', { p0: model.inputPrice, p1: model.outputPrice }) : '']
    .filter(Boolean).join(' · ');
}

export function AIProvidersSettings({ locale, ai, savedProvider, credentials, keys, onKeys, onKeyAction, onChange, onUse }: Props) {
  const [open, setOpen] = useState<AIProviderId>(ai.provider === 'manual' ? 'openai' : ai.provider);
  const [lists, setLists] = useState<Partial<Record<AIProviderId, ModelList>>>({});
  const [filter, setFilter] = useState('');
  const requests = useRef<Partial<Record<AIProviderId, number>>>({});
  const hasKey = (id: AIProviderId) => credentials[id].configured;
  const info = providerInfo(open), list = lists[open], model = modelOf(ai, open), used = savedProvider === open;
  const connected = !info.needsKey || hasKey(open);
  const blocker = aiBlocker({ ...ai, provider: open }, hasKey);

  async function browse(id: AIProviderId) {
    const request = (requests.current[id] ?? 0) + 1;
    requests.current[id] = request;
    setLists(value => ({ ...value, [id]: { loading: true } }));
    let result: ModelList;
    try { result = { models: await client.aiModels(id, providerInfo(id).defaultUrl ? baseUrlOf(ai, id) : undefined) }; }
    catch (cause) { result = { error: cause instanceof Error ? cause.message : String(cause) }; }
    // An older answer must not replace the one for the address just typed.
    if (requests.current[id] === request) setLists(value => ({ ...value, [id]: result }));
  }
  function show(id: AIProviderId) {
    setOpen(id); setFilter('');
    // A local server answers at once and for free: detect it as soon as its card opens.
    if (providerInfo(id).group === 'local' && !lists[id]?.models) void browse(id);
  }
  async function saveKey() {
    if (await onKeyAction(open, 'save')) void browse(open);
  }
  function setAddress(value: string) {
    requests.current[open] = (requests.current[open] ?? 0) + 1;
    setLists(previous => ({ ...previous, [open]: undefined }));
    onChange({ ...ai, baseUrls: { ...ai.baseUrls, [open]: value } });
  }
  const status = (provider: AIProviderInfo): string => savedProvider === provider.id ? t(locale, 'Utilisée')
    : provider.needsKey && !hasKey(provider.id) ? '' : modelOf(ai, provider.id) && (provider.needsKey || lists[provider.id]?.models || ai.models?.[provider.id]) ? t(locale, 'Prête') : '';
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = (list?.models ?? []).filter(row => words.every(word => `${row.id} ${row.name ?? ''}`.toLowerCase().includes(word)));
  const groups = [['local', t(locale, 'Sur votre ordinateur, gratuit')], ['cloud', t(locale, 'En ligne, avec un compte')], ['other', t(locale, 'Autre')]] as const;

  return <div className="ai-services">
    <label className="field ai-service-choice">{t(locale, 'IA utilisée par le mode automatique')}
      <select data-setting="provider" value={ai.provider} onChange={event => { const value = event.target.value; onChange({ ...ai, provider: value as AppSettings['ai']['provider'] }); if (isAIProvider(value)) show(value); }}>
        <option value="manual">{t(locale, 'Aucune : seulement le mode manuel')}</option>
        {AI_PROVIDERS.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
      </select><small>{t(locale, 'Le mode manuel reste disponible à chaque étape, quel que soit ce choix.')}</small></label>
    <div className="ai-services-layout">
      <nav className="ai-service-list" aria-label={t(locale, 'Services IA')}>{groups.map(([group, title]) => <div key={group}><h3>{title}</h3>
        {AI_PROVIDERS.filter(provider => provider.group === group).map(provider => <button type="button" key={provider.id} data-provider={provider.id}
          className={`${open === provider.id ? 'open' : ''} ${savedProvider === provider.id ? 'used' : ''}`} aria-pressed={open === provider.id} onClick={() => show(provider.id)}>
          <span className="ai-service-mark" data-mark={provider.id} aria-hidden="true">{provider.mark}</span><span>{provider.name}</span>{status(provider) && <em>{status(provider)}</em>}</button>)}</div>)}</nav>
      <section className="ai-service" key={open} data-provider-panel={open} aria-label={info.name}>
        <header><span className="ai-service-mark" data-mark={open} aria-hidden="true">{info.mark}</span><div><h3>{info.name}</h3><p>{t(locale, info.detail)}</p></div></header>
        <ol className="ai-service-steps">
          <li className={connected && (info.needsKey || list?.models) ? 'done' : ''}>
            {info.needsKey ? <><h4>{hasKey(open) ? t(locale, 'Clé enregistrée') : t(locale, 'Ajoutez votre clé')}</h4>
              <p>{t(locale, 'La clé relie RigStudio à votre compte {p0}. Elle est chiffrée sur cet ordinateur et jamais affichée.', { p0: info.name })}</p>
              {info.helpUrl && <button type="button" className="text-button" onClick={() => void client.openExternal(info.helpUrl!)}>{t(locale, 'Obtenir une clé sur le site de {p0}', { p0: info.name })} ↗</button>}
              {keyField()}</>
              : <><h4>{open === 'custom' ? t(locale, 'Indiquez l’adresse du service') : t(locale, 'Ouvrez {p0} sur votre ordinateur', { p0: info.name })}</h4>
                {info.helpUrl && <p>{t(locale, 'Installez l’application, téléchargez-y un modèle et laissez-la ouverte.')}{' '}<button type="button" className="text-button" onClick={() => void client.openExternal(info.helpUrl!)}>{t(locale, 'Télécharger {p0}', { p0: info.name })} ↗</button></p>}
                {open === 'custom' ? <>{addressField()}{keyField()}</> : <details><summary>{t(locale, 'Installée sur une autre machine ?')}</summary>{addressField()}</details>}</>}
          </li>
          <li className={model ? 'done' : ''}>
            <h4>{model ? t(locale, 'Modèle : {p0}', { p0: model }) : t(locale, 'Choisissez un modèle')}</h4>
            <div className="toolbar"><button type="button" className="secondary" data-action="browse-models" disabled={!connected || list?.loading} onClick={() => void browse(open)}>{list?.loading ? t(locale, 'Lecture de la liste…') : list?.models ? t(locale, 'Actualiser la liste') : t(locale, 'Voir les modèles disponibles')}</button>
              {list?.models && <small>{t(locale, '{p0} modèles trouvés', { p0: list.models.length })}</small>}</div>
            {list?.error && <p className="ai-service-error" role="alert">{translateMessage(locale, list.error)}</p>}
            {list?.models && !list.models.length && <p className="ai-service-error">{t(locale, 'Aucun modèle de texte trouvé. Téléchargez-en un dans {p0}, puis actualisez.', { p0: info.name })}</p>}
            {!!list?.models?.length && <>
              {list.models.length > 8 && <input type="search" className="ai-model-filter" value={filter} aria-label={t(locale, 'Chercher un modèle')} placeholder={t(locale, 'Chercher un modèle')} onChange={event => setFilter(event.target.value)}/>}
              <div className="ai-model-list" role="radiogroup" aria-label={t(locale, 'Modèles disponibles')}>{matching.slice(0, VISIBLE_MODELS).map(row => <label key={row.id} className={row.id === model ? 'selected' : ''}>
                <input type="radio" name={`model-${open}`} value={row.id} checked={row.id === model} onChange={() => onChange(withModel(ai, open, row.id))}/>
                <span><strong>{row.id}</strong><small>{modelFacts(locale, row)}</small></span>{row.loaded && <em>{t(locale, 'Déjà chargé')}</em>}</label>)}</div>
              {matching.length > VISIBLE_MODELS && <small>{t(locale, '{p0} autres modèles : précisez la recherche.', { p0: matching.length - VISIBLE_MODELS })}</small>}
              {!matching.length && <small>{t(locale, 'Aucun modèle ne correspond à cette recherche.')}</small>}
            </>}
            <label className="field">{t(locale, 'Ou saisissez son nom exact')}<input data-setting={open === 'openai' ? 'openaiModel' : open === 'anthropic' ? 'anthropicModel' : 'model'} value={model} maxLength={128} spellCheck={false} onChange={event => onChange(withModel(ai, open, event.target.value))}/></label>
          </li>
          <li className={used ? 'done' : ''}>
            <h4>{used ? t(locale, 'RigStudio utilise cette IA') : t(locale, 'Utilisez cette IA')}</h4>
            <div className="toolbar">{(!used || ai.provider !== open) && <button type="button" className="primary" data-action="use-provider" disabled={!!blocker} onClick={() => onUse({ ...ai, provider: open })}>{t(locale, 'Utiliser {p0}', { p0: info.name })}</button>}
              {used && <button type="button" className="text-button" data-action="stop-provider" onClick={() => onUse({ ...ai, provider: 'manual' })}>{t(locale, 'Ne plus utiliser d’IA automatique')}</button>}
              {blocker && <small>{blocker === 'key-missing' ? t(locale, 'Ajoutez d’abord votre clé.') : t(locale, 'Choisissez d’abord un modèle.')}</small>}</div>
            <p className="ai-service-note">{info.webSearch ? t(locale, 'Peut chercher sur le web le matériel utilisé dans un morceau.') : t(locale, 'Ne cherche pas sur le web : le modèle s’appuie sur ce qu’il connaît déjà.')}</p>
          </li>
        </ol>
      </section>
    </div>
  </div>;

  function keyField() {
    const saved = hasKey(open), reusable = credentials[open].source === 'disabled';
    return <><label className="field">{info.needsKey ? t(locale, 'Nouvelle clé') : t(locale, 'Clé, si ce service en demande une')}
      <input type="password" data-credential={open} value={keys[open]} autoComplete="new-password" spellCheck={false} placeholder={saved ? t(locale, 'Saisir une clé pour la remplacer') : t(locale, 'Collez votre clé ici')} onChange={event => onKeys({ ...keys, [open]: event.target.value })}/></label>
    <div className="credential-actions"><button type="button" className="secondary" disabled={!keys[open].trim()} onClick={() => void saveKey()}>{t(locale, 'Enregistrer la clé')}</button>
      {saved && <button type="button" className="text-button danger" onClick={() => void onKeyAction(open, 'remove')}>{t(locale, 'Retirer la clé locale')}</button>}
      {reusable && <button type="button" className="text-button" onClick={() => void onKeyAction(open, 'reuse')}>{t(locale, 'Réutiliser la configuration existante')}</button>}</div></>;
  }
  function addressField() {
    return <label className="field">{t(locale, 'Adresse du serveur')}<input data-setting="baseUrl" value={ai.baseUrls?.[open] ?? ''} placeholder={info.defaultUrl} spellCheck={false} maxLength={300} onChange={event => setAddress(event.target.value)}/></label>;
  }
}
