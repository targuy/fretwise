import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AIUsageLatest, AIUsagePanel, usageCostLabel } from '../src/AIUsagePanel.js';
import type { AIUsageAction, AIUsageAttempt, AIUsageTotals } from '../src/ai-usage-domain.js';

function totals(overrides: Partial<AIUsageTotals> = {}): AIUsageTotals {
  return { attempts: 2, acceptedAttempts: 2, rejectedAttempts: 0, knownEstimatedUsd: .00462,
    unknownCostAttempts: 0, usageUnknownAttempts: 0, costStatus: 'estimated', inputTokens: 24000,
    ordinaryInputTokens: 6000, cachedInputTokens: 2000, cacheWriteTokens: 16000,
    cacheWrite30mTokens: 16000, cacheWrite12hTokens: 0, outputTokens: 4000,
    reasoningTokens: 3000, searchCalls: 0, ...overrides };
}
function action(summary: AIUsageTotals, attempts: AIUsageAttempt[] = []): AIUsageAction {
  return { schemaVersion: 'rigstudio.ai-usage.v1', id: '00000000-0000-4000-8000-000000000001',
    kind: 'adaptation', target: 'headrush', startedAt: '2026-10-25T10:00:00.000Z',
    finishedAt: '2026-10-25T10:00:02.000Z', status: 'completed', unrecordedAttemptsPossible: false,
    currency: 'USD', pricingVersion: 'openai-2026-10-25-v1', attempts, totals: summary };
}

test('unknown action cost stays unknown in label and latest banner even when known subtotal is zero', () => {
  const summary = totals({ costStatus: 'unknown', knownEstimatedUsd: 0, unknownCostAttempts: 2 });
  assert.equal(usageCostLabel('fr', summary), 'Coût inconnu');
  const markup = renderToStaticMarkup(createElement(AIUsageLatest, {
    locale: 'fr', action: action(summary), onOpen: () => {},
  }));
  assert.match(markup, /data-ai-usage-latest/);
  assert.match(markup, /Coût inconnu/);
  assert.doesNotMatch(markup, /0[.,]0000|\$|gratuit/i);
});

test('partial action cost is a lower bound with an explicit incomplete warning', () => {
  const summary = totals({ costStatus: 'partial', unknownCostAttempts: 1 });
  const label = usageCostLabel('fr', summary);
  assert.match(label, /^Au moins /);
  assert.match(label, /0,0046/);
  assert.match(label, /coût incomplet/);
  const markup = renderToStaticMarkup(createElement(AIUsagePanel, {
    locale: 'fr', actions: [action(summary)], onRefresh: async () => {},
  }));
  assert.match(markup, /Le montant connu ne représente pas le coût total/);
});

test('small known costs retain four decimal places and their USD currency', () => {
  const label = usageCostLabel('en', totals());
  assert.match(label, /\$0\.0046/);
  assert.doesNotMatch(label, /\$0\.00(?:\D|$)/);
  const markup = renderToStaticMarkup(createElement(AIUsageLatest, {
    locale: 'en', action: action(totals()), onOpen: () => {},
  }));
  assert.match(markup, /\$0\.0046/);
  assert.match(markup, /estimated/i);
});

test('unknown attempt tokens and cost render explicitly; aggregate counts are identified as known only', () => {
  const attempt: AIUsageAttempt = { traceId: '00000000-0000-4000-8000-000000000002', responseId: null,
    createdAt: '2026-10-25T10:00:01.000Z', provider: 'openai', requestedModel: 'gpt-6-luna',
    model: 'gpt-6-luna', serviceTier: 'default', target: 'headrush', variant: 'nam',
    status: 'rejected', httpStatus: 503, usageStatus: 'unknown',
    usage: { inputTokens: null, ordinaryInputTokens: null, cachedInputTokens: null, cacheWriteTokens: null,
      cacheWrite30mTokens: null, cacheWrite12hTokens: null, outputTokens: null, reasoningTokens: null, searchCalls: null },
    estimatedUsd: null, pricingVersion: 'openai-2026-10-25-v1', assumptions: [], unknownReasons: ['usage_unreported'] };
  const summary = totals({ costStatus: 'unknown', knownEstimatedUsd: 0, unknownCostAttempts: 1,
    attempts: 1, acceptedAttempts: 0, rejectedAttempts: 1, usageUnknownAttempts: 1 });
  const markup = renderToStaticMarkup(createElement(AIUsagePanel, {
    locale: 'fr', actions: [action(summary, [attempt])], onRefresh: async () => {},
  }));
  const table = markup.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
  assert.ok(table);
  assert.equal((table.match(/<td>Inconnu<\/td>/g) ?? []).length, 2);
  assert.match(table, /<td>Coût inconnu<\/td>/);
  assert.match(table, /Rejetée/);
  assert.doesNotMatch(table, /0[.,]0000|\$/);
  assert.match(markup, /0 recherches web connues/);
});
