/** What the page may open, and which browser permissions it gets. */

/**
 * Where a link leads.
 * @param {string} value Address asked for by the page.
 * @param {string} origin Origin of the FretWise server.
 * @returns {'app' | 'rigstudio' | 'web' | 'blocked'}
 */
export function linkTarget(value, origin) {
  let url;
  try { url = new URL(value); } catch { return 'blocked'; }
  if (url.origin === origin) return 'app';
  if (url.protocol === 'rigstudio:') {
    return url.host === 'fretwise' && ['/create', '/search', '/library'].includes(url.pathname) ? 'rigstudio' : 'blocked';
  }
  return url.protocol === 'https:' ? 'web' : 'blocked';
}

/** The tuner listens to the guitar; scores and song details can be copied. Nothing else. */
const PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);

/**
 * @param {string} permission Electron permission name.
 * @param {string} requester Address of the requesting page.
 * @param {string} origin Origin of the FretWise server.
 * @param {{mediaTypes?: string[], mediaType?: string}} [details]
 */
export function permissionAllowed(permission, requester, origin, details = {}) {
  let from;
  try { from = new URL(requester).origin; } catch { return false; }
  if (from !== origin) return false;
  if (permission === 'media') {
    const kinds = details.mediaTypes ?? [details.mediaType];
    return kinds.length > 0 && kinds.every(kind => kind === 'audio');
  }
  return PERMISSIONS.has(permission);
}

/** Environment of the server: settings of a development checkout must not leak into it. */
export function serverEnvironment(environment) {
  return Object.fromEntries(Object.entries(environment)
    .filter(([name]) => !/^(FRETWISE_|PYTHON)/i.test(name)));
}
