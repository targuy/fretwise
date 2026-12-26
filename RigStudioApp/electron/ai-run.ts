/**
 * Context of one generation. A copy-paste exchange and a provider generation may be
 * open at the same time, so nothing about « the current run » lives in a module global.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { AIProgress, AIProgressStage, AdaptationVariant, DesignTarget } from '../src/domain.js';
import type { ManualTransport } from './ai.js';

export interface AIRun { transport?: ManualTransport; progress?: ProgressTracker; signal?: AbortSignal }
export const aiRun = new AsyncLocalStorage<AIRun>();

export const cancelledError = (): Error => new Error('Conception annulée. Rien n’a été modifié.');
/** Between two costly steps: stop here when the user has asked to. */
export function assertNotCancelled(): void {
  if (aiRun.getStore()?.signal?.aborted) throw cancelledError();
}

type State = Omit<AIProgress, 'now'>;
export class ProgressTracker {
  private state: State;
  constructor(input: Pick<AIProgress, 'provider' | 'model' | 'target' | 'parts' | 'webSearch' | 'local'>, private readonly clock: () => number = Date.now) {
    const now = clock();
    this.state = { ...input, id: randomUUID(), startedAt: now, stageStartedAt: now, stage: 'prepare', part: 1,
      fixes: 0, received: 0, thinking: false, problems: [], cancelling: false };
  }
  stage(stage: AIProgressStage, patch: Partial<Pick<State, 'webSearch'>> = {}): void {
    this.state = { ...this.state, ...patch, stage, stageStartedAt: this.state.stage === stage ? this.state.stageStartedAt : this.clock(),
      ...(stage === 'ask' ? { received: 0, thinking: false } : {}) };
  }
  part(part: number, variant: AdaptationVariant): void {
    this.state = { ...this.state, part, variant, fixes: 0, problems: [], received: 0, thinking: false, stage: 'prepare', stageStartedAt: this.clock() };
  }
  fix(problems: string[]): void {
    this.stage('fix');
    this.state = { ...this.state, fixes: this.state.fixes + 1, problems: problems.slice(0, 6).map(problem => problem.slice(0, 300)) };
  }
  receive(received: number, thinking: boolean): void { this.state = { ...this.state, received, thinking }; }
  cancelling(): void { this.state = { ...this.state, cancelling: true }; }
  snapshot(): AIProgress { return { ...this.state, problems: [...this.state.problems], target: this.state.target as DesignTarget, now: this.clock() }; }
}

/** The provider generation in progress, if any: one at a time, observable and cancellable. */
export class AIRuns {
  private current?: { progress: ProgressTracker; abort: AbortController };
  async start<T>(input: ConstructorParameters<typeof ProgressTracker>[0], action: () => Promise<T>): Promise<T> {
    if (this.current) throw new Error('Une génération IA est déjà en cours.');
    const run = { progress: new ProgressTracker(input), abort: new AbortController() };
    this.current = run;
    try { return await aiRun.run({ progress: run.progress, signal: run.abort.signal }, action); }
    finally { this.current = undefined; }
  }
  snapshot(): AIProgress | null { return this.current?.progress.snapshot() ?? null; }
  cancel(): boolean {
    if (!this.current) return false;
    this.current.progress.cancelling();
    this.current.abort.abort();
    return true;
  }
}
