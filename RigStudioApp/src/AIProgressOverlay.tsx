/** Live view of an automatic design: a small pedal chain lights up as the work advances. */
import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { AIProgress, DesignTarget, Locale } from './domain';
import { TARGET_LABELS } from './domain';
import { providerName } from './ai-providers';
import { VARIANT_LABELS } from './AdaptationComparison';
import { PEDALS, elapsedText, pedalLabel, pedalOf, problemTexts, progressText } from './ai-progress';
import { t } from './i18n';

interface Props { locale: Locale; target: DesignTarget; provider: string; model: string }

export function AIProgressOverlay({ locale, target, provider, model }: Props) {
  const [progress, setProgress] = useState<AIProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    let active = true, polling = false;
    panel.current?.focus();
    const poll = async () => {
      setNow(Date.now());
      if (polling) return;
      polling = true;
      // The last known step stays displayed while the finished rig is being opened.
      try { const value = await client.aiProgress(); if (active && value) setProgress(value); }
      catch { /* The generation itself reports its errors; a missed refresh is harmless. */ }
      finally { polling = false; }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 500);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  async function stop() {
    setStopping(true);
    try { await client.aiCancel(); } catch { setStopping(false); }
  }
  const shown: AIProgress = progress ?? { id: '', startedAt: started, stageStartedAt: started, now, stage: 'prepare', provider, model, target,
    part: 1, parts: 1, webSearch: false, local: false, fixes: 0, received: 0, thinking: false, problems: [], cancelling: false };
  const state = stopping ? { ...shown, cancelling: true } : shown;
  const current = PEDALS.indexOf(pedalOf(state.stage)), text = progressText(locale, state);
  return <div className="ai-progress-backdrop" data-ai-progress={state.stage}>
    <section ref={panel} className="ai-progress" role="dialog" aria-modal="true" aria-label={t(locale, 'Création en cours')} tabIndex={-1}>
      <header><div><span className="eyebrow">{target === 'reference' ? t(locale, 'CONCEPTION DU SON') : t(locale, 'ADAPTATION POUR {p0}', { p0: t(locale, TARGET_LABELS[target]) })}</span>
        <strong>{model}</strong><small>{providerName(provider)}</small></div>
        <time aria-label={t(locale, 'Temps écoulé')}>{elapsedText(now - started)}</time></header>
      {state.parts > 1 && <div className="ai-progress-parts">{Array.from({ length: state.parts }, (_, index) => <span key={index} className={index + 1 < state.part ? 'done' : index + 1 === state.part ? 'active' : ''}>
        {t(locale, 'Version {p0} sur {p1}', { p0: index + 1, p1: state.parts })}{index + 1 === state.part && state.variant ? ` · ${t(locale, VARIANT_LABELS[state.variant])}` : ''}</span>)}</div>}
      <ol className="ai-chain">{PEDALS.map((pedal, index) => {
        const status = index < current || state.stage === 'save' ? 'done' : index === current ? 'active' : 'waiting';
        return <li key={pedal} className={status} aria-current={status === 'active' ? 'step' : undefined}>
          <span className="ai-pedal" aria-hidden="true"><i className="ai-led"/><i className="ai-knob"/><i className="ai-knob"/><i className="ai-switch">{status === 'done' ? '✓' : ''}</i></span>
          <span className="ai-pedal-label">{pedalLabel(locale, pedal)}</span></li>;
      })}</ol>
      <div className="ai-progress-text" role="status" aria-live="polite"><h2 key={text.title}>{text.title}</h2><p>{text.detail}</p></div>
      {state.fixes > 0 && !state.cancelling && <div className="ai-progress-fixes"><strong>{t(locale, 'Correction n° {p0}', { p0: state.fixes })}</strong>
        {!!state.problems.length && <ul>{problemTexts(locale, state.problems).map(problem => <li key={problem}>{problem}</li>)}</ul>}</div>}
      <footer><small>{state.local ? t(locale, 'Selon votre ordinateur, comptez de quelques secondes à plusieurs minutes.') : t(locale, 'Vous pouvez arrêter à tout moment, votre rig ouvert ne change pas.')}</small>
        <button type="button" className="secondary" data-action="ai-stop" disabled={state.cancelling} onClick={() => void stop()}>{t(locale, 'Arrêter')}</button></footer>
    </section>
  </div>;
}
