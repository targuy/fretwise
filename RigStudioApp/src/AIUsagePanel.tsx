import { providerName } from './ai-providers.js';
import type { AIUsageAction, AIUsageActionStatus, AIUsageTotals } from './ai-usage-domain';
import type { Locale } from './domain';
import { TARGET_LABELS } from './domain';
import { t, translateMessage } from './i18n';

/** Keep small per-action charges visible instead of rounding them to zero cents. */
export function usageCostLabel(locale: Locale, totals: AIUsageTotals): string {
  if (totals.costStatus === 'unknown') return t(locale, 'Coût inconnu');
  const amount = new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4,
  }).format(totals.knownEstimatedUsd);
  return t(locale, totals.costStatus === 'partial'
    ? 'Au moins {p0} estimés · coût incomplet' : '{p0} estimés', { p0: amount });
}

const STATUS: Record<AIUsageActionStatus, string> = {
  running: 'En cours', completed: 'Terminée', partial: 'Résultat partiel',
  failed: 'Échec', interrupted: 'Interrompue',
};

function actionLabel(locale: Locale, action: AIUsageAction): string {
  return action.target === 'reference' ? t(locale, 'Conception générique')
    : t(locale, 'Adaptation · {p0}', { p0: TARGET_LABELS[action.target] });
}
function incompleteCost(action: AIUsageAction): boolean {
  return action.totals.costStatus !== 'estimated';
}

export function AIUsageLatest({ action, locale, error, onOpen }: {
  action?: AIUsageAction; locale: Locale; error?: string; onOpen: () => void;
}) {
  if (!action && !error) return null;
  return <div className="ai-usage-latest" data-ai-usage-latest role="status">
    <span>{t(locale, 'Dernière action IA')}{action && <> · {actionLabel(locale, action)} · <strong>{usageCostLabel(locale, action.totals)}</strong></>}
      {error && <small>{translateMessage(locale, error)}</small>}</span>
    <button className="text-button" onClick={onOpen}>{t(locale, 'Voir les coûts')}</button>
  </div>;
}

/** Local accounting covers complete actions, including rejected attempts and corrections. */
export function AIUsagePanel({ actions, locale, error, onRefresh, disabled }: {
  actions: AIUsageAction[]; locale: Locale; error?: string;
  onRefresh: () => Promise<void>; disabled?: boolean;
}) {
  const number = (value: number | null) => value === null ? t(locale, 'Inconnu') : value.toLocaleString(locale);
  return <section className="settings-section ai-usage-panel" data-ai-usage>
    <div className="ai-usage-heading"><div><h2>{t(locale, 'Consommation IA')}</h2>
      <p>{t(locale, 'Coût par action, variantes et corrections comprises. Estimations en USD à partir des usages du fournisseur, pas une facture.')}</p></div>
      <button className="secondary" disabled={disabled} onClick={() => void onRefresh()}>{t(locale, 'Actualiser')}</button>
    </div>
    <p className="small-text muted">{t(locale, 'Historique local depuis cette version. Les anciennes générations et les autres applications ne sont pas incluses.')}</p>
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {!actions.length && !error && <p className="info-panel">{t(locale, 'Aucune action IA enregistrée.')}</p>}
    <div className="ai-usage-actions">{actions.map(action => <details key={action.id} className="ai-usage-action" data-usage-action={action.id}>
      <summary><span><strong>{actionLabel(locale, action)}</strong><small>{new Date(action.startedAt).toLocaleString(locale)} · {t(locale, STATUS[action.status])}</small></span>
        <span className="ai-usage-price">{usageCostLabel(locale, action.totals)}<small>{t(locale, '{p0} appels · {p1} recherches web connues', { p0: action.totals.attempts, p1: action.totals.searchCalls })}</small></span></summary>
      {incompleteCost(action) && <p className="info-panel">{t(locale, 'Des usages ou tarifs manquent. Le montant connu ne représente pas le coût total.')}</p>}
      <div className="ai-usage-counts">
        <span>{t(locale, 'Entrée connue')}<strong>{number(action.totals.inputTokens)}</strong></span>
        <span>{t(locale, 'Entrée ordinaire')}<strong>{number(action.totals.ordinaryInputTokens)}</strong></span>
        <span>{t(locale, 'Lecture du cache')}<strong>{number(action.totals.cachedInputTokens)}</strong></span>
        <span>{t(locale, 'Écriture du cache · 30 min')}<strong>{number(action.totals.cacheWrite30mTokens)}</strong></span>
        <span>{t(locale, 'Écriture du cache · 12 h')}<strong>{number(action.totals.cacheWrite12hTokens)}</strong></span>
        <span>{t(locale, 'Sortie connue')}<strong>{number(action.totals.outputTokens)}</strong></span>
        <span>{t(locale, 'Raisonnement inclus dans la sortie')}<strong>{number(action.totals.reasoningTokens)}</strong></span>
        <span>{t(locale, 'Tentatives rejetées')}<strong>{number(action.totals.rejectedAttempts)}</strong></span>
      </div>
      <p className="small-text muted">{t(locale, 'Compteurs en tokens. Les valeurs connues seules sont additionnées. Tarifs : {p0}', { p0: action.pricingVersion })}</p>
      <div className="ai-usage-table"><table><thead><tr>
        <th>{t(locale, 'Modèle')}</th><th>{t(locale, 'Résultat')}</th><th>{t(locale, 'Entrée')}</th><th>{t(locale, 'Sortie')}</th><th>{t(locale, 'Coût estimé')}</th>
      </tr></thead><tbody>{action.attempts.map(attempt => <tr key={attempt.traceId}>
        <td>{attempt.model}<small>{providerName(attempt.provider)}{attempt.variant && <> · {attempt.variant === 'internal' ? t(locale, 'Modèles internes') : attempt.variant === 'nam' ? 'NAM' : t(locale, 'Source')}</>}</small></td>
        <td>{t(locale, attempt.status === 'accepted' ? 'Acceptée' : 'Rejetée')}</td>
        <td>{number(attempt.usage.inputTokens)}</td><td>{number(attempt.usage.outputTokens)}</td>
        <td>{attempt.estimatedUsd === null ? t(locale, 'Coût inconnu') : new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(attempt.estimatedUsd)}</td>
      </tr>)}</tbody></table></div>
    </details>)}</div>
  </section>;
}
