/** Public, credential-free accounting for a complete user action. */
import type { AIProviderId } from './domain';

export type AIUsageTarget = 'reference' | 'headrush' | 'valeton' | 'tone3000';
export type AIUsageActionStatus = 'running' | 'completed' | 'partial' | 'failed' | 'interrupted';
export type AIUsageCostStatus = 'estimated' | 'partial' | 'unknown';
export interface AIUsageCounts {
  inputTokens: number | null;
  ordinaryInputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  cacheWrite30mTokens: number | null;
  cacheWrite12hTokens: number | null;
  outputTokens: number | null;
  /** Already included in outputTokens, never added to the invoice a second time. */
  reasoningTokens: number | null;
  searchCalls: number | null;
}
export interface AIUsageAttempt {
  traceId: string;
  responseId: string | null;
  createdAt: string;
  provider: AIProviderId | 'unknown';
  requestedModel: string;
  model: string;
  serviceTier: string;
  target: AIUsageTarget;
  variant: 'internal' | 'nam' | 'source' | null;
  status: 'accepted' | 'rejected';
  httpStatus: number | null;
  usageStatus: 'reported' | 'partial' | 'unknown';
  usage: AIUsageCounts;
  estimatedUsd: number | null;
  pricingVersion: string;
  /** Fixed diagnostic codes, never provider text, user prompts or credential material. */
  assumptions: string[];
  unknownReasons: string[];
}
export interface AIUsageTotals {
  attempts: number;
  acceptedAttempts: number;
  rejectedAttempts: number;
  knownEstimatedUsd: number;
  unknownCostAttempts: number;
  usageUnknownAttempts: number;
  costStatus: AIUsageCostStatus;
  /** Sums of reported counts only; unknown values are tracked separately above. */
  inputTokens: number;
  ordinaryInputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  cacheWrite30mTokens: number;
  cacheWrite12hTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  searchCalls: number;
}
export interface AIUsageAction {
  schemaVersion: 'rigstudio.ai-usage.v1';
  id: string;
  kind: 'generation' | 'adaptation';
  target: AIUsageTarget;
  label?: string;
  startedAt: string;
  finishedAt: string | null;
  status: AIUsageActionStatus;
  /** Includes crash/receipt failure: known sum must not be shown as a complete total. */
  unrecordedAttemptsPossible: boolean;
  currency: 'USD';
  pricingVersion: string;
  attempts: AIUsageAttempt[];
  totals: AIUsageTotals;
}
export interface AIUsageActionInput {
  kind: 'generation' | 'adaptation';
  target: AIUsageTarget;
  /** Application-authored short caption only; do not pass the generation prompt. */
  label?: string;
}
