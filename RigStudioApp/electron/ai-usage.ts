/** Durable local usage receipts. No network, credentials, prompts or provider prose. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { GenerationTrace } from './generation-trace.js';
import type { AIUsageAction, AIUsageActionInput, AIUsageAttempt, AIUsageCounts, AIUsageTotals } from '../src/ai-usage-domain.js';

export const AI_USAGE_PRICING_VERSION = 'openai-2026-10-25-v1';
// USD per million tokens. Sources: developers.openai.com/api/docs/models/<model>
// and developers.openai.com/api/docs/{pricing,guides/prompt-caching}, checked 2026-10-25.
const PRICES: Record<string, { input: number; cached: number; output: number }> = {
  'gpt-5.6-terra': { input: 2, cached: .2, output: 12 },
  'gpt-6-luna': { input: .1, cached: .01, output: .5 },
  'gpt-6.1-sol': { input: 2, cached: .1, output: 10 },
  'gpt-6-astra': { input: 10, cached: 1, output: 50 },
};
const COUNT_KEYS = ['inputTokens', 'ordinaryInputTokens', 'cachedInputTokens', 'cacheWriteTokens',
  'cacheWrite30mTokens', 'cacheWrite12hTokens', 'outputTokens', 'reasoningTokens', 'searchCalls'] as const;
const TARGETS = ['reference', 'headrush', 'valeton', 'tone3000'];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_ACTIONS = 10000, MAX_ATTEMPTS = 16, MAX_BYTES = 128 * 1024;
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const round = (value: number): number => Math.round(value * 1e9) / 1e9;
const identifier = (value: unknown): string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value) && !/^sk-/i.test(value) ? value : 'unknown';
const emptyCounts = (): AIUsageCounts => Object.fromEntries(COUNT_KEYS.map(key => [key, null])) as unknown as AIUsageCounts;
const hasPositiveNumber = (value: unknown): boolean => typeof value === 'number' ? value > 0 : Object.values(record(value)).some(hasPositiveNumber);
function persistenceError(message: string, error: unknown): Error {
  const code = record(error).code ?? record(record(error).cause).code;
  // Diagnostics carry only an OS error code; never include paths, provider bodies or prompts.
  return new Error(message, {cause: {code: typeof code === 'string' && /^E[A-Z0-9]{1,30}$/.test(code) ? code : 'UNCLASSIFIED'}});
}

/** Extract only allowlisted numeric usage and fixed diagnostics from an archived attempt. */
export function usageAttemptFromTrace(trace: GenerationTrace): AIUsageAttempt {
  if (!UUID.test(trace.id) || !TARGETS.includes(trace.target)) throw new Error('Identité de reçu IA invalide.');
  let envelope: Record<string, unknown> = {};
  if (!trace.response.redacted && Buffer.byteLength(trace.response.raw) <= 2 * 1024 * 1024) {
    try { envelope = record(JSON.parse(trace.response.raw)); } catch { /* Unknown receipt remains explicit. */ }
  }
  const payload = trace.request.payload, raw = record(envelope.usage), details = record(raw.input_tokens_details);
  const assumptions: string[] = [], unknownReasons: string[] = [];
  const usage = emptyCounts();
  const provider = trace.provider === 'openai' || trace.provider === 'anthropic' ? trace.provider : 'unknown';
  const requestedModel = identifier(trace.model), model = identifier(envelope.model ?? trace.model);
  const serviceTier = identifier(envelope.service_tier ?? payload.service_tier ?? 'default');
  let invalid = false;
  const number = (value: unknown): number | null => {
    const result = count(value); if (value !== undefined && result === null) invalid = true; return result;
  };
  if (Object.keys(raw).length) {
    usage.outputTokens = number(raw.output_tokens);
    if (provider === 'openai') {
      usage.inputTokens = number(raw.input_tokens);
      usage.cachedInputTokens = number(details.cached_tokens);
      usage.cacheWriteTokens = number(details.cache_write_tokens);
      usage.reasoningTokens = number(record(raw.output_tokens_details).reasoning_tokens);
      const writes = record(details.cache_write_tokens_details);
      if (Object.keys(writes).length) {
        usage.cacheWrite30mTokens = number(writes.ttl_30m_tokens);
        usage.cacheWrite12hTokens = number(writes.ttl_12h_tokens);
        if (usage.cacheWrite30mTokens !== null && usage.cacheWrite12hTokens !== null &&
            usage.cacheWriteTokens !== usage.cacheWrite30mTokens + usage.cacheWrite12hTokens) invalid = true;
      } else if (usage.cacheWriteTokens !== null) {
        const options = record(payload.prompt_cache_options), ttl = options.ttl ?? '30m';
        const overrides = Array.isArray(payload.input) && payload.input.some(item => {
          const content = record(item).content;
          return Array.isArray(content) && content.some(block => record(record(block).prompt_cache_breakpoint).ttl !== undefined);
        });
        if (usage.cacheWriteTokens === 0) usage.cacheWrite30mTokens = usage.cacheWrite12hTokens = 0;
        else if (!overrides && (ttl === '30m' || ttl === '12h')) {
          usage.cacheWrite30mTokens = ttl === '30m' ? usage.cacheWriteTokens : 0;
          usage.cacheWrite12hTokens = ttl === '12h' ? usage.cacheWriteTokens : 0;
          assumptions.push(ttl === '30m' ? 'cache_write_30m_from_request_default' : 'cache_write_12h_from_request');
        } else unknownReasons.push('cache_write_lifetime_unreported');
      }
      if (usage.inputTokens !== null && usage.cachedInputTokens !== null && usage.cacheWriteTokens !== null) {
        usage.ordinaryInputTokens = usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens;
        if (usage.ordinaryInputTokens < 0) invalid = true;
      }
      const toolUsage = record(envelope.tool_usage), web = record(toolUsage.web_search);
      usage.searchCalls = number(web.num_requests);
      const requestedSearch = Array.isArray(payload.tools) && payload.tools.some(tool => String(record(tool).type).startsWith('web_search'));
      const observedSearch = Array.isArray(envelope.output) && envelope.output.some(item => record(item).type === 'web_search_call');
      if (usage.searchCalls === null && web.num_requests === undefined && !requestedSearch && !observedSearch) usage.searchCalls = 0;
      if (Object.entries(toolUsage).some(([key, value]) => key !== 'web_search' && hasPositiveNumber(value))) unknownReasons.push('unpriced_tool_usage');
    } else if (provider === 'anthropic') {
      // Anthropic input_tokens excludes separately reported cache reads/writes.
      usage.ordinaryInputTokens = number(raw.input_tokens);
      usage.cachedInputTokens = raw.cache_read_input_tokens === undefined ? 0 : number(raw.cache_read_input_tokens);
      usage.cacheWriteTokens = raw.cache_creation_input_tokens === undefined ? 0 : number(raw.cache_creation_input_tokens);
      if (usage.ordinaryInputTokens !== null && usage.cachedInputTokens !== null && usage.cacheWriteTokens !== null)
        usage.inputTokens = usage.ordinaryInputTokens + usage.cachedInputTokens + usage.cacheWriteTokens;
      usage.searchCalls = number(record(raw.server_tool_use).web_search_requests);
      // Anthropic TTLs have different semantics; never label their writes as OpenAI 30m/12h.
    }
    if (usage.outputTokens !== null && usage.reasoningTokens !== null && usage.reasoningTokens > usage.outputTokens) invalid = true;
  } else unknownReasons.push('usage_unreported');
  if (invalid) { Object.assign(usage, emptyCounts()); unknownReasons.push('usage_invalid'); }
  const usageStatus = usage.inputTokens === null || usage.outputTokens === null ? 'unknown'
    : COUNT_KEYS.some(key => usage[key] === null) ? 'partial' : 'reported';
  let estimatedUsd: number | null = null;
  const price = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  const tiers: Record<string, number> = { default: 1, standard: 1, fast: 2, priority: 2, flex: .5, batch: .5 };
  const tier = Object.hasOwn(tiers, serviceTier) ? tiers[serviceTier] : undefined;
  if (provider !== 'openai') unknownReasons.push('provider_price_unavailable');
  else if (!price) unknownReasons.push('model_price_unavailable');
  else if (tier === undefined) unknownReasons.push('service_tier_price_unavailable');
  const priced = [usage.inputTokens, usage.ordinaryInputTokens, usage.cachedInputTokens,
    usage.cacheWrite30mTokens, usage.cacheWrite12hTokens, usage.outputTokens, usage.searchCalls];
  if (priced.some(value => value === null)) unknownReasons.push('cost_usage_incomplete');
  if (provider === 'openai' && price && tier !== undefined && !unknownReasons.length) {
    const long = usage.inputTokens! > 272000;
    const input = usage.ordinaryInputTokens! * price.input + usage.cachedInputTokens! * price.cached +
      usage.cacheWrite30mTokens! * price.input * 1.25 + usage.cacheWrite12hTokens! * price.input * 2.5;
    estimatedUsd = round((input * (long ? 2 : 1) + usage.outputTokens! * price.output * (long ? 1.5 : 1)) * tier / 1e6 + usage.searchCalls! * .01);
    assumptions.push('public_usd_rates_exclude_tax_and_account_adjustments');
    if (long) assumptions.push('long_context_over_272k');
    if (envelope.service_tier === undefined) assumptions.push('service_tier_from_request_default');
    if (envelope.model === undefined) assumptions.push('model_from_request');
  }
  return {
    traceId: trace.id, responseId: typeof envelope.id === 'string' && /^resp_[a-zA-Z0-9_-]{1,180}$/.test(envelope.id) ? envelope.id : null,
    createdAt: Number.isFinite(Date.parse(trace.createdAt)) ? trace.createdAt : new Date().toISOString(),
    provider, requestedModel, model, serviceTier, target: trace.target, variant: trace.variant ?? null,
    status: trace.status, httpStatus: count(trace.response.httpStatus), usageStatus, usage, estimatedUsd,
    pricingVersion: AI_USAGE_PRICING_VERSION, assumptions, unknownReasons: [...new Set(unknownReasons)],
  };
}

/** Report known subtotals separately from missing receipts and unfinished operations. */
export function summarizeAIUsage(attempts: AIUsageAttempt[], incomplete = false): AIUsageTotals {
  const counts = Object.fromEntries(COUNT_KEYS.map(key => [key, attempts.reduce((sum, item) => sum + (item.usage[key] ?? 0), 0)]));
  const unknownCostAttempts = attempts.filter(item => item.estimatedUsd === null).length + (incomplete ? 1 : 0);
  const known = attempts.filter(item => item.estimatedUsd !== null);
  return {
    ...counts, attempts: attempts.length, acceptedAttempts: attempts.filter(item => item.status === 'accepted').length,
    rejectedAttempts: attempts.filter(item => item.status === 'rejected').length,
    knownEstimatedUsd: round(known.reduce((sum, item) => sum + item.estimatedUsd!, 0)), unknownCostAttempts,
    usageUnknownAttempts: attempts.filter(item => item.usageStatus !== 'reported').length + (incomplete ? 1 : 0),
    costStatus: unknownCostAttempts ? known.length ? 'partial' : 'unknown' : 'estimated',
  } as AIUsageTotals;
}

function safeParents(path: string): void {
  let current = resolve(path);
  while (true) {
    try { const info = lstatSync(current); if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Dossier du journal IA non sûr.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const parent = dirname(current); if (parent === current) return; current = parent;
  }
}
function safeFile(path: string): void {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_BYTES) throw new Error('Fichier du journal IA non sûr.');
}
function assertKeys(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error('Champs du journal IA invalides.');
}
function validateAction(value: unknown): AIUsageAction {
  const action = record(value);
  assertKeys(action, ['schemaVersion','id','kind','target','label','startedAt','finishedAt','status','unrecordedAttemptsPossible','currency','pricingVersion','attempts','totals']);
  if (action.schemaVersion !== 'rigstudio.ai-usage.v1' || !UUID.test(String(action.id)) ||
      !['generation','adaptation'].includes(String(action.kind)) || !TARGETS.includes(String(action.target)) ||
      !['running','completed','partial','failed','interrupted'].includes(String(action.status)) ||
      typeof action.unrecordedAttemptsPossible !== 'boolean' || action.currency !== 'USD' ||
      !Number.isFinite(Date.parse(String(action.startedAt))) || (action.finishedAt !== null && !Number.isFinite(Date.parse(String(action.finishedAt)))) ||
      identifier(action.pricingVersion) !== action.pricingVersion || !Array.isArray(action.attempts) || action.attempts.length > MAX_ATTEMPTS ||
      (action.label !== undefined && (typeof action.label !== 'string' || action.label.length > 100 || /sk-|[\r\n]/i.test(action.label))))
    throw new Error('Journal IA invalide.');
  for (const raw of action.attempts) {
    const attempt = record(raw), usage = record(attempt.usage);
    assertKeys(attempt, ['traceId','responseId','createdAt','provider','requestedModel','model','serviceTier','target','variant','status','httpStatus','usageStatus','usage','estimatedUsd','pricingVersion','assumptions','unknownReasons']);
    assertKeys(usage, [...COUNT_KEYS]);
    if (!UUID.test(String(attempt.traceId)) || !Number.isFinite(Date.parse(String(attempt.createdAt))) ||
        !['openai','anthropic','unknown'].includes(String(attempt.provider)) || !TARGETS.includes(String(attempt.target)) ||
        !['internal','nam','source',null].includes(attempt.variant as string | null) ||
        !['accepted','rejected'].includes(String(attempt.status)) || !['reported','partial','unknown'].includes(String(attempt.usageStatus)) ||
        ['requestedModel','model','serviceTier','pricingVersion'].some(key => identifier(attempt[key]) !== attempt[key]) ||
        (attempt.responseId !== null && (typeof attempt.responseId !== 'string' || !/^resp_[a-zA-Z0-9_-]{1,180}$/.test(attempt.responseId))) ||
        (attempt.httpStatus !== null && count(attempt.httpStatus) === null) ||
        COUNT_KEYS.some(key => usage[key] !== null && count(usage[key]) === null) ||
        (attempt.estimatedUsd !== null && (typeof attempt.estimatedUsd !== 'number' || !Number.isFinite(attempt.estimatedUsd) || attempt.estimatedUsd < 0)) ||
        ['assumptions','unknownReasons'].some(key => !Array.isArray(attempt[key]) || (attempt[key] as unknown[]).length > 16 ||
          (attempt[key] as unknown[]).some(item => typeof item !== 'string' || !/^[a-z0-9_]{1,100}$/.test(item))))
      throw new Error('Tentative du journal IA invalide.');
  }
  // Never trust persisted totals; reconstruct from validated receipts and action state.
  action.totals = summarizeAIUsage(action.attempts as AIUsageAttempt[], action.unrecordedAttemptsPossible || action.status === 'running');
  return action as unknown as AIUsageAction;
}

/** Single-process ledger; Electron owns one instance. Every action starts on disk before work. */
export class AIUsageLedger {
  private readonly context = new AsyncLocalStorage<AIUsageAction>();
  private readonly actions = new Map<string, AIUsageAction>();
  private loaded = false;
  constructor(private readonly directory: string) {}

  private publish(action: AIUsageAction, fresh = false): void {
    action.totals = summarizeAIUsage(action.attempts, action.unrecordedAttemptsPossible || action.status === 'running');
    validateAction(action);
    const serialized = JSON.stringify(action);
    if (Buffer.byteLength(serialized) > MAX_BYTES) throw new Error('Journal IA trop volumineux.');
    safeParents(this.directory); mkdirSync(this.directory, {recursive: true}); safeParents(this.directory);
    const destination = join(this.directory, `${action.id}.json`), temporary = join(this.directory, `.${action.id}.${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
      if (!fresh) safeFile(destination);
      fd = openSync(temporary, 'wx', 0o600); writeFileSync(fd, serialized); fsyncSync(fd); closeSync(fd); fd = undefined;
      safeParents(this.directory);
      if (fresh) linkSync(temporary, destination);
      else { safeFile(destination); renameSync(temporary, destination); }
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  }
  private load(): void {
    if (this.loaded) return;
    safeParents(this.directory); mkdirSync(this.directory, {recursive: true}); safeParents(this.directory);
    const names = readdirSync(this.directory);
    if (names.length > MAX_ACTIONS * 2) throw new Error('Journal IA trop volumineux.');
    const files = names.filter(name => name.endsWith('.json'));
    if (files.length > MAX_ACTIONS) throw new Error('Journal IA trop volumineux.');
    const loaded: AIUsageAction[] = [];
    for (const name of files) {
      if (!UUID.test(name.slice(0, -5))) throw new Error('Nom de reçu IA invalide.');
      const file = join(this.directory, name); safeFile(file);
      const before = lstatSync(file), fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      let action: AIUsageAction;
      try {
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.nlink !== 1 || opened.size > MAX_BYTES || before.ino !== opened.ino || before.dev !== opened.dev) throw new Error('Lecture du journal IA non sûre.');
        const bytes = readFileSync(fd); if (bytes.length > MAX_BYTES) throw new Error('Journal IA trop volumineux.');
        action = validateAction(JSON.parse(bytes.toString('utf8')));
      } finally { closeSync(fd); }
      if (`${action.id}.json` !== name) throw new Error('Identité du journal IA incohérente.');
      if (action.status === 'running') {
        action.status = 'interrupted'; action.finishedAt = new Date().toISOString(); action.unrecordedAttemptsPossible = true;
        this.publish(action);
      }
      loaded.push(action);
    }
    loaded.forEach(action => this.actions.set(action.id, action)); this.loaded = true;
  }

  async list(): Promise<AIUsageAction[]> {
    this.load();
    // A failed disk write can change uncertainty after publication computed totals.
    // Derive every public view from current receipts/state, never a stale subtotal.
    return structuredClone([...this.actions.values()].map(action => ({...action,
      totals: summarizeAIUsage(action.attempts, action.unrecordedAttemptsPossible || action.status === 'running'),
    })).sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
  }

  /** Mark an unarchived or uncertain paid attempt without persisting its error text. */
  markIncomplete(): void {
    const action = this.context.getStore();
    if (!action) throw new Error('Action du journal IA absente.');
    action.unrecordedAttemptsPossible = true;
    this.publish(action);
  }

  async recordTrace(trace: GenerationTrace): Promise<void> {
    const action = this.context.getStore();
    if (!action || action.status !== 'running') throw new Error('Action du journal IA absente ou terminée.');
    const attempt = usageAttemptFromTrace(trace);
    const duplicate = [...this.actions.values()].flatMap(item => item.attempts).find(item =>
      item.traceId === attempt.traceId || attempt.responseId !== null && item.responseId === attempt.responseId);
    if (duplicate) return;
    if (action.attempts.length >= MAX_ATTEMPTS) {
      action.unrecordedAttemptsPossible = true; this.publish(action); throw new Error('Trop de tentatives dans cette action IA.');
    }
    action.attempts.push(attempt);
    try { this.publish(action); }
    catch (error) { action.unrecordedAttemptsPossible = true; throw persistenceError('Consommation IA reçue mais journal non enregistré. Le coût reste à vérifier.', error); }
  }

  async runAction<T>(input: AIUsageActionInput, work: () => Promise<T>, classify?: (result: T) => 'completed' | 'partial' | 'failed'): Promise<T> {
    this.load();
    if (this.context.getStore()) throw new Error('Action IA imbriquée interdite.');
    if (this.actions.size >= MAX_ACTIONS) throw new Error('Journal IA plein. Aucune nouvelle action lancée.');
    const action: AIUsageAction = {
      schemaVersion: 'rigstudio.ai-usage.v1', id: randomUUID(), kind: input.kind, target: input.target,
      ...(input.label ? {label: input.label} : {}), startedAt: new Date().toISOString(), finishedAt: null,
      status: 'running', unrecordedAttemptsPossible: false, currency: 'USD', pricingVersion: AI_USAGE_PRICING_VERSION,
      attempts: [], totals: summarizeAIUsage([], true),
    };
    this.publish(action, true); this.actions.set(action.id, action);
    return this.context.run(action, async () => {
      let result: T;
      try { result = await work(); }
      catch (error) {
        action.status = 'failed'; action.finishedAt = new Date().toISOString();
        // Without a receipt, even an apparent preflight failure cannot prove zero billed usage.
        if (!action.attempts.length) action.unrecordedAttemptsPossible = true;
        try { this.publish(action); }
        catch (persistence) { throw persistenceError('Action IA échouée et journal non enregistré. Une dépense peut manquer ; vérifier les traces.', persistence); }
        throw error;
      }
      action.status = classify ? classify(result) : 'completed'; action.finishedAt = new Date().toISOString();
      if (!action.attempts.length) action.unrecordedAttemptsPossible = true;
      try { this.publish(action); }
      catch (error) {
        action.unrecordedAttemptsPossible = true;
        action.totals = summarizeAIUsage(action.attempts, true);
        throw persistenceError('Action IA terminée mais journal non enregistré. Ne pas relancer automatiquement.', error);
      }
      return result;
    });
  }
}
