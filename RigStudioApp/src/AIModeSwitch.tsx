/** Per-step choice between copy-paste and the selected AI. Both stay available at any time. */
import type { AICredentialStatus, AppSettings, Locale } from './domain';
import { aiBlocker, modelOf, providerInfo } from './ai-providers';
import { t } from './i18n';

export type AIMode = 'manual' | 'api';

interface Props {
  locale: Locale;
  /** Step name, used to address the two buttons. */
  step: 'design' | 'adaptation';
  mode: AIMode;
  ai: AppSettings['ai'];
  credentials: AICredentialStatus;
  /** Automatic mode ready to start, as reported by the application. */
  ready: boolean;
  /** A copied prompt is waiting for its answer in this step. */
  waiting: boolean;
  onChange: (mode: AIMode) => void;
  onSettings: () => void;
}

export function AIModeSwitch({ locale, step, mode, ai, credentials, ready, waiting, onChange, onSettings }: Props) {
  const provider = ai.provider === 'manual' ? undefined : providerInfo(ai.provider);
  const model = provider ? modelOf(ai, provider.id) || provider.name : 'API';
  const blocker = ready || mode === 'manual' ? undefined : aiBlocker(ai, id => credentials[id]?.configured === true);
  return <div className="ai-mode" data-ai-step={step} data-ai-mode={mode}>
    <div className="ai-mode-switch" role="group" aria-label={t(locale, 'Comment créer cette étape')}>
      <button type="button" data-action={`${step}-mode-manual`} aria-pressed={mode === 'manual'} onClick={() => onChange('manual')}>
        <span className="ai-mode-icon" aria-hidden="true">✍</span><span>{t(locale, 'Mode manuel')}</span>
        {waiting && <span className="ai-mode-waiting" title={t(locale, 'Une réponse est attendue')}/>}
      </button>
      <button type="button" data-action={`${step}-mode-api`} aria-pressed={mode === 'api'} disabled={!provider} onClick={() => onChange('api')}
        title={provider ? `${provider.name} · ${model}` : t(locale, 'Aucune IA choisie dans les Paramètres')}>
        <span className="ai-mode-icon" aria-hidden="true">✦</span><span className="ai-mode-model">{model}</span>
      </button>
    </div>
    <p className="ai-mode-help">
      {mode === 'manual'
        ? t(locale, 'Vous faites le relais : RigStudio prépare un texte, vous le collez dans l’IA de votre choix (ChatGPT, Claude, Gemini…), puis vous rapportez sa réponse. Sans clé.')
        : provider!.group === 'local'
          ? t(locale, 'Automatique : {p0} travaille sur votre ordinateur, gratuitement. Vous n’avez rien à copier.', { p0: provider!.name })
          : t(locale, 'Automatique : RigStudio interroge {p0} avec votre compte. Vous n’avez rien à copier.', { p0: provider!.name })}
      {!provider && <> <button type="button" className="text-button" data-action={`${step}-choose-ai`} onClick={onSettings}>{t(locale, 'Choisir une IA automatique')}</button></>}
      {provider && blocker && <strong className="ai-mode-blocked">{' '}{blocker === 'key-missing' ? t(locale, 'Il manque votre clé {p0}.', { p0: provider!.name }) : t(locale, 'Il reste à choisir un modèle {p0}.', { p0: provider!.name })}
        {' '}<button type="button" className="text-button" onClick={onSettings}>{t(locale, 'Terminer le réglage')}</button></strong>}
    </p>
  </div>;
}
