/** Copy-paste AI exchange: copy RigStudio's prompt, paste the JSON answered by any LLM. */
import { useState } from 'react';
import type { Locale, ManualStep } from './domain';
import { t } from './i18n';

export type ManualPromptStep = Extract<ManualStep, { status: 'prompt' }>;

interface Props {
  locale: Locale;
  step: ManualPromptStep;
  createLabel: string;
  busy: boolean;
  onAnswer: (response: string) => void;
  onRepair: () => void;
  onCancel: () => void;
}

export function ManualAIPanel({ locale, step, createLabel, busy, onAnswer, onRepair, onCancel }: Props) {
  const [answer, setAnswer] = useState('');
  const [copied, setCopied] = useState('');
  const [copyError, setCopyError] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(step.prompt);
      setCopied(step.prompt); setCopyError('');
    } catch {
      setCopyError(t(locale, 'Copie impossible. Sélectionnez le texte du prompt et copiez-le manuellement.'));
    }
  }
  const correction = step.stage !== 'design';
  return <section className="info-panel manual-ai" data-manual-stage={step.stage} aria-label={t(locale, 'Conception par copier-coller')}>
    {correction && <p role="alert"><strong>{t(locale, 'RigStudio a refusé la réponse collée.')}</strong>{' '}{t(locale, 'Copiez ce prompt de correction dans la même conversation, puis collez la nouvelle réponse.')}</p>}
    {!!step.problems?.length && <details open className="manual-ai-problems"><summary>{t(locale, 'Points à corriger : {p0}', { p0: step.problems.length })}</summary>
      <ul className="small-text">{step.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul></details>}
    {step.rejected && <p role="alert" className="manual-ai-rejected">{t(locale, step.rejected)}</p>}
    {!!step.repairs?.length && <div className="manual-ai-repair">
      <p>{t(locale, 'Votre LLM ne corrige pas ? RigStudio peut écarter lui-même ces réglages et garder les valeurs du catalogue :')}</p>
      <ul className="small-text">{step.repairs.map((change, index) => <li key={index}>{change}</li>)}</ul>
      <button type="button" className="secondary" data-action="manual-repair" disabled={busy} onClick={onRepair}>{t(locale, 'Créer sans ces réglages')}</button>
    </div>}
    <ol className="manual-ai-steps">
      <li>
        <div className="toolbar">
          <button type="button" className="primary" data-action="manual-copy-prompt" onClick={() => void copy()}>{correction ? t(locale, 'Copier le prompt de correction') : t(locale, 'Copier le prompt')}</button>
          <small>{t(locale, '{p0} caractères', { p0: step.chars.toLocaleString(locale) })}{copied === step.prompt ? ` · ${t(locale, 'Copié')}` : ''}</small>
        </div>
        {copyError && <><p className="small-text">{copyError}</p><textarea readOnly rows={4} value={step.prompt} onFocus={event => event.currentTarget.select()}/></>}
        <p className="small-text muted">{t(locale, 'Collez-le dans le LLM de votre choix (ChatGPT, Claude, Gemini…), de préférence avec la recherche web activée.')}</p>
      </li>
      <li>
        <label className="field">{t(locale, 'Réponse JSON du LLM')}
          <textarea rows={6} value={answer} data-action="manual-response" onChange={event => setAnswer(event.target.value)} placeholder={t(locale, 'Collez ici la réponse complète, bloc ```json compris.')}/>
        </label>
        <div className="toolbar">
          <button type="button" className="primary" data-action="manual-import" disabled={busy || !answer.trim()} onClick={() => onAnswer(answer)}>{createLabel}</button>
          <button type="button" className="secondary" disabled={busy} onClick={onCancel}>{t(locale, 'Annuler')}</button>
        </div>
      </li>
    </ol>
  </section>;
}
