/** Bounded musical context supplied by FretWise; never an execution request. */
export type LaunchAction = 'create' | 'search' | 'library';

export interface LaunchContext {
  action: LaunchAction;
  artist: string;
  title: string;
  genre: string;
  description: string;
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

function checkedContext(value: LaunchContextInput): LaunchContext {
  if (!value || !ACTIONS.has(value.action)) throw new Error('Action RigStudio invalide.');
  const context: LaunchContext = { action: value.action, artist: '', title: '', genre: '', description: '' };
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
  return context;
}

/** Build an invocation containing allowlisted text, with no credentials or paths. */
export function buildLaunchUrl(value: LaunchContextInput): string {
  const context = checkedContext(value);
  const url = new URL(`rigstudio://fretwise/${context.action}`);
  for (const field of FIELDS) if (context[field]) url.searchParams.set(field, context[field]);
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
    const context: LaunchContext = { action, artist: '', title: '', genre: '', description: '' };
    const seen = new Set<string>();
    for (const [key, value] of url.searchParams) {
      if (!FIELDS.includes(key as keyof typeof LAUNCH_FIELD_LIMITS) || seen.has(key)) return null;
      seen.add(key);
      context[key as keyof typeof LAUNCH_FIELD_LIMITS] = value;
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
