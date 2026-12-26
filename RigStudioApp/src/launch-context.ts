/** Bounded musical context supplied by FretWise; never an execution request. */
export type LaunchAction = 'create' | 'search' | 'library';

export interface LaunchContext {
  action: LaunchAction;
  artist: string;
  title: string;
  genre: string;
  description: string;
  /** Display-only server origin. Never fetched until a user pairs it in Settings. */
  origin: string;
  /** Opaque score filename from the authenticated FretWise page. */
  filename: string;
  /** Current association revision; protects FretWise from silent overwrites. */
  expectedRevision: number;
}
export type LaunchContextInput = Pick<LaunchContext, 'action'> & Partial<Omit<LaunchContext, 'action'>>;

export const LAUNCH_FIELD_LIMITS = {
  artist: 200,
  title: 200,
  genre: 120,
  description: 2000,
} as const;
export const MAX_LAUNCH_URL_LENGTH = 16000;
const ACTIONS = new Set<string>(['create', 'search', 'library']);
const FIELDS = Object.keys(LAUNCH_FIELD_LIMITS) as (keyof typeof LAUNCH_FIELD_LIMITS)[];
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const SCORE_FILENAME_LIMIT = 255;
const ORIGIN_LIMIT = 512;

function checkedOrigin(value: unknown): string {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > ORIGIN_LIMIT || CONTROL_CHARACTERS.test(value)) {
    throw new Error('Origine FretWise invalide.');
  }
  const parsed = new URL(value);
  if (!['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('Origine FretWise invalide.');
  return parsed.origin;
}

function checkedFilename(value: unknown): string {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > SCORE_FILENAME_LIMIT || CONTROL_CHARACTERS.test(value)
    || value.includes('/') || value.includes('\\') || value === '.' || value === '..') {
    throw new Error('Nom de morceau FretWise invalide.');
  }
  encodeURIComponent(value);
  return value;
}

function checkedContext(value: LaunchContextInput): LaunchContext {
  if (!value || !ACTIONS.has(value.action)) throw new Error('Action RigStudio invalide.');
  const context: LaunchContext = {
    action: value.action, artist: '', title: '', genre: '', description: '', origin: '', filename: '', expectedRevision: 0,
  };
  for (const field of FIELDS) {
    const text = value[field] === undefined ? '' : value[field];
    if (typeof text !== 'string' || text.length > LAUNCH_FIELD_LIMITS[field]
      || CONTROL_CHARACTERS.test(text) || text.includes('\ufffd')) {
      throw new Error('Contexte RigStudio invalide.');
    }
    // URL constructors replace lone UTF-16 surrogates, which would change context.
    encodeURIComponent(text);
    context[field] = text.trim();
  }
  context.origin = checkedOrigin(value.origin);
  context.filename = checkedFilename(value.filename);
  const revision = value.expectedRevision;
  if (revision !== undefined && (!Number.isSafeInteger(revision) || Number(revision) < 0)) {
    throw new Error('Révision FretWise invalide.');
  }
  context.expectedRevision = revision ?? 0;
  return context;
}

/** Build an invocation containing allowlisted text, with no credentials or paths. */
export function buildLaunchUrl(value: LaunchContextInput): string {
  const context = checkedContext(value);
  const url = new URL(`rigstudio://fretwise/${context.action}`);
  for (const field of FIELDS) if (context[field]) url.searchParams.set(field, context[field]);
  if (context.origin) url.searchParams.set('origin', context.origin);
  if (context.filename) url.searchParams.set('filename', context.filename);
  if (context.filename) url.searchParams.set('revision', String(context.expectedRevision));
  if (url.href.length > MAX_LAUNCH_URL_LENGTH) throw new Error('Contexte RigStudio trop long.');
  return url.href;
}

/** Refuse malformed, ambiguous, oversized or executable-shaped external input. */
export function parseLaunchUrl(raw: string): LaunchContext | null {
  if (typeof raw !== 'string' || raw.length > MAX_LAUNCH_URL_LENGTH
    || !/^rigstudio:\/\/fretwise\/(create|search|library)(?:\?[^#]*)?$/.test(raw)
    || /[\u0000-\u0020\u007f]/.test(raw) || /%(?![\da-f]{2})/i.test(raw)) return null;
  try {
    // URLSearchParams replaces malformed UTF-8 instead of rejecting it.
    decodeURIComponent(raw.replace(/\+/g, ' '));
    const url = new URL(raw);
    const action = url.pathname.slice(1) as LaunchAction;
    const context: LaunchContextInput = { action };
    const seen = new Set<string>();
    for (const [key, value] of url.searchParams) {
      if (seen.has(key)) return null;
      seen.add(key);
      if (FIELDS.includes(key as keyof typeof LAUNCH_FIELD_LIMITS)) {
        context[key as keyof typeof LAUNCH_FIELD_LIMITS] = value;
      } else if (key === 'origin') context.origin = value;
      else if (key === 'filename') context.filename = value;
      else if (key === 'revision' && /^(0|[1-9]\d{0,15})$/.test(value)) context.expectedRevision = Number(value);
      else return null;
    }
    return checkedContext(context);
  } catch {
    return null;
  }
}

/** Keep startup and later invocations until the renderer can safely consume them. */
export class LaunchContextQueue {
  private readonly pending: LaunchContext[] = [];

  acceptUrl(raw: string): boolean {
    const context = parseLaunchUrl(raw);
    if (!context || this.pending.length >= 8) return false;
    this.pending.push(context);
    return true;
  }

  acceptArguments(args: readonly string[]): void {
    for (const value of args) this.acceptUrl(value);
  }

  consume(): LaunchContext | null {
    return this.pending.shift() ?? null;
  }
}
