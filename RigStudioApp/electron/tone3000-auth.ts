/** Main-process TONE3000 OAuth credentials. Public state never contains tokens. */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readPrivateJson, type SecureStorage } from './settings.js';

const API = 'https://www.tone3000.com/api/v1';
const FAILURE = 'Connexion TONE3000 impossible. Réessayez depuis les paramètres.';
const STORAGE_FAILURE = 'Connexion TONE3000 locale illisible. Reconnectez votre compte.';
const ENCRYPTION_FAILURE = 'Chiffrement système indisponible. Connexion TONE3000 non enregistrée.';
const OFFLINE = 'Connexion TONE3000 indisponible. Session conservée ; réessayez.';
const REAUTH = 'Session TONE3000 expirée ou refusée. Reconnectez votre compte.';
const VERIFICATION_TTL = 60000;
interface Credentials { accessToken: string; refreshToken?: string; expiresAt?: number }
interface Document { schema: 1; clientId: string; encrypted?: string }
interface Pending { code: string; userCode: string; verificationUri: string; expiresAt: number; interval: number; nextPoll: number }
export interface Tone3000AuthStatus {
  clientId: string; configured: boolean; encryptionAvailable: boolean; expiresAt?: number;
  state: 'disconnected' | 'checking' | 'connected' | 'offline' | 'reauth-required' | 'storage-error';
  verifiedAt?: number; account?: { username?: string; displayName?: string }; canRefresh?: boolean; error?: string;
  pending?: { userCode: string; verificationUri: string; expiresAt: number; interval: number };
}
export interface Tone3000DeviceGrant { userCode: string; verificationUri: string; expiresAt: number; interval: number }
export interface Tone3000PollResult { state: 'pending' | 'connected'; status: Tone3000AuthStatus }
interface Options { fetch?: typeof fetch; now?: () => number }

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(FAILURE);
  return value as Record<string, unknown>;
}
function token(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{16,8192}$/.test(value.trim()) || /^t3k_(?:cs|pub|pk)_/.test(value.trim()) || value.includes('@')) {
    throw new Error('Jeton utilisateur TONE3000 invalide. Saisissez un jeton OAuth, pas une clé d’application ni une adresse e-mail.');
  }
  return value.trim();
}
function refreshToken(value: unknown): string {
  // Refresh tokens are opaque: the provider does not promise a minimum length.
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(value) || value.startsWith('t3k_cs_')) throw new Error(FAILURE);
  return value;
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{3,255}$/.test(value.trim()) || value.trim().startsWith('t3k_cs_')) {
    throw new Error('Identifiant public TONE3000 invalide.');
  }
  return value.trim();
}
function verificationUri(value: unknown): string {
  if (typeof value !== 'string') throw new Error(FAILURE);
  const url = new URL(value);
  if (url.origin !== 'https://www.tone3000.com' || url.pathname !== '/activate' || url.username || url.password || url.hash) throw new Error(FAILURE);
  return url.href;
}

/** OAuth Device Authorization with user-driven polling and encrypted refresh tokens. */
export class Tone3000Auth {
  private pending?: Pending;
  private generation = 0;
  private polling = false;
  private refreshing?: Promise<string | undefined>;
  private verifying?: Promise<Tone3000AuthStatus>;
  private connectionState: Tone3000AuthStatus['state'] = 'checking';
  private verified?: { at: number; fingerprint: string; account: NonNullable<Tone3000AuthStatus['account']> };
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;

  constructor(readonly path: string, private readonly secure: SecureStorage, options: Options = {}) {
    this.fetcher = options.fetch ?? fetch; this.now = options.now ?? Date.now;
  }

  private document(): Document {
    try {
      const value = readPrivateJson(this.path);
      if (!existsSync(this.path)) return { schema: 1, clientId: '' };
      if (value.schema !== 1 || typeof value.clientId !== 'string' || Object.keys(value).some(key => !['schema', 'clientId', 'encrypted'].includes(key))) throw new Error();
      if (value.clientId) identifier(value.clientId);
      if (value.encrypted !== undefined && (typeof value.encrypted !== 'string' || !value.encrypted || value.encrypted.length > 60000 || Buffer.from(value.encrypted, 'base64').toString('base64') !== value.encrypted)) throw new Error();
      return value as unknown as Document;
    } catch { throw new Error(STORAGE_FAILURE); }
  }

  private publish(value: Document): void {
    readPrivateJson(this.path); mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomUUID()}.tmp`; let descriptor: number | undefined;
    try {
      descriptor = openSync(temporary, 'wx', 0o600); writeFileSync(descriptor, JSON.stringify(value)); fsyncSync(descriptor);
      closeSync(descriptor); descriptor = undefined; renameSync(temporary, this.path);
    } finally { if (descriptor !== undefined) closeSync(descriptor); if (existsSync(temporary)) unlinkSync(temporary); }
  }

  private credentials(document = this.document()): Credentials | undefined {
    if (!document.encrypted) return undefined;
    if (!this.secure.available()) throw new Error(ENCRYPTION_FAILURE);
    try {
      const row = object(JSON.parse(this.secure.decrypt(Buffer.from(document.encrypted, 'base64'))));
      if (Object.keys(row).some(key => !['accessToken', 'refreshToken', 'expiresAt'].includes(key)) || row.expiresAt !== undefined && (typeof row.expiresAt !== 'number' || !Number.isFinite(row.expiresAt) || row.expiresAt < 0)) throw new Error();
      return { accessToken: token(row.accessToken), ...(row.refreshToken !== undefined ? { refreshToken: refreshToken(row.refreshToken) } : {}), ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt as number } : {}) };
    } catch { throw new Error(STORAGE_FAILURE); }
  }

  private retain(credentials: Credentials): void {
    if (!this.secure.available()) throw new Error(ENCRYPTION_FAILURE);
    let encrypted: Uint8Array;
    try { encrypted = this.secure.encrypt(JSON.stringify(credentials)); } catch { throw new Error(ENCRYPTION_FAILURE); }
    if (!encrypted.length || encrypted.length > 45000) throw new Error(ENCRYPTION_FAILURE);
    this.publish({ ...this.document(), encrypted: Buffer.from(encrypted).toString('base64') });
  }

  status(): Tone3000AuthStatus {
    let document: Document | undefined, credentials: Credentials | undefined;
    try { document = this.document(); credentials = this.credentials(document); }
    catch {
      return { clientId: document?.clientId ?? '', configured: false, encryptionAvailable: this.secure.available(), state: 'storage-error', canRefresh: false, error: STORAGE_FAILURE };
    }
    if (this.pending && this.pending.expiresAt <= this.now()) this.pending = undefined;
    const verified = credentials && this.verified?.fingerprint === this.fingerprint(credentials.accessToken) ? this.verified : undefined;
    let state: Tone3000AuthStatus['state'];
    if (!credentials) state = this.connectionState === 'reauth-required' ? 'reauth-required' : 'disconnected';
    else if (this.verifying) state = 'checking';
    else if (this.connectionState === 'offline' || this.connectionState === 'reauth-required') state = this.connectionState;
    else if (credentials.expiresAt !== undefined && credentials.expiresAt <= this.now() && !credentials.refreshToken) state = 'reauth-required';
    else state = verified && verified.at + VERIFICATION_TTL > this.now() && (credentials.expiresAt === undefined || credentials.expiresAt > this.now()) ? 'connected' : 'checking';
    return { clientId: document.clientId, configured: Boolean(credentials), encryptionAvailable: this.secure.available(),
      state, canRefresh: Boolean(credentials?.refreshToken && document.clientId),
      ...(verified ? { verifiedAt: verified.at, account: { ...verified.account } } : {}),
      ...(state === 'offline' ? { error: OFFLINE } : state === 'reauth-required' ? { error: REAUTH } : {}),
      ...(credentials?.expiresAt !== undefined ? { expiresAt: credentials.expiresAt } : {}),
      ...(this.pending ? { pending: this.grant(this.pending) } : {}) };
  }

  private fingerprint(value: string): string { return createHash('sha256').update(value).digest('hex'); }
  private resetVerification(state: Tone3000AuthStatus['state'] = 'checking'): void { this.verified = undefined; this.connectionState = state; }

  saveClientId(value: unknown): Tone3000AuthStatus {
    const clientId = identifier(value), current = this.document();
    if (clientId !== current.clientId) { this.cancel(); this.publish({ schema: 1, clientId }); this.resetVerification('disconnected'); }
    return this.status();
  }

  setToken(value: unknown): Tone3000AuthStatus {
    const accessToken = token(value);
    let existing: Credentials | undefined;
    try { existing = this.credentials(); } catch { /* An explicit valid replacement can recover unreadable credentials. */ }
    if (existing?.accessToken === accessToken) return this.status();
    this.cancel(); this.retain({ accessToken }); this.resetVerification(); return this.status();
  }

  clear(): Tone3000AuthStatus {
    this.cancel(); this.publish({ schema: 1, clientId: this.document().clientId }); this.resetVerification('disconnected'); return this.status();
  }

  cancel(): Tone3000AuthStatus {
    this.generation++; this.pending = undefined; this.verifying = undefined; this.refreshing = undefined; return this.status();
  }

  private grant(value: Pending): Tone3000DeviceGrant {
    return { userCode: value.userCode, verificationUri: value.verificationUri, expiresAt: value.expiresAt, interval: value.interval };
  }

  private async post(path: '/oauth/device_authorization' | '/oauth/token', body: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
    try {
      const response = await this.fetcher(`${API}${path}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(body) });
      if (!response.body) throw new Error();
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
      try {
        while (true) {
          const part = await reader.read(); if (part.done) break;
          length += part.value.length; if (length > 65536) throw new Error(); chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      return { status: response.status, body: object(JSON.parse(Buffer.concat(chunks).toString('utf8'))) };
    } catch { throw new Error(FAILURE); }
  }

  async start(_locale = 'fr'): Promise<Tone3000DeviceGrant> {
    if (!this.secure.available()) throw new Error(ENCRYPTION_FAILURE);
    const clientId = this.document().clientId; if (!clientId) throw new Error('Renseignez l’identifiant public TONE3000 dans les paramètres.');
    this.cancel(); const generation = this.generation;
    // Device Authorization is prompt-less: locale belongs to the redirect-based OAuth flow.
    const response = await this.post('/oauth/device_authorization', { client_id: clientId, scope: 'read' });
    if (generation !== this.generation) throw new Error('Connexion TONE3000 annulée.');
    try {
      const row = response.body;
      if (response.status !== 200 || typeof row.device_code !== 'string' || !/^[\x21-\x7e]{8,8192}$/.test(row.device_code) ||
          typeof row.user_code !== 'string' || !/^[A-Za-z0-9 -]{3,40}$/.test(row.user_code) ||
          typeof row.expires_in !== 'number' || !Number.isFinite(row.expires_in) || row.expires_in < 1 || row.expires_in > 3600 ||
          row.interval !== undefined && (typeof row.interval !== 'number' || !Number.isFinite(row.interval) || row.interval < 1 || row.interval > 60)) throw new Error();
      const interval = typeof row.interval === 'number' ? row.interval : 5;
      this.pending = { code: row.device_code, userCode: row.user_code, verificationUri: verificationUri(row.verification_uri),
        expiresAt: this.now() + row.expires_in * 1000, interval, nextPoll: this.now() + interval * 1000 };
      return this.grant(this.pending);
    } catch { throw new Error(FAILURE); }
  }

  private fromResponse(row: Record<string, unknown>, previous?: Credentials): Credentials {
    if (typeof row.expires_in !== 'number' || !Number.isFinite(row.expires_in) || row.expires_in <= 0 || row.expires_in > 31536000 || row.token_type !== undefined && String(row.token_type).toLowerCase() !== 'bearer') throw new Error(FAILURE);
    try { return { accessToken: token(row.access_token), refreshToken: row.refresh_token == null ? previous?.refreshToken : refreshToken(row.refresh_token), expiresAt: this.now() + row.expires_in * 1000 }; }
    catch { throw new Error(FAILURE); }
  }

  async poll(): Promise<Tone3000PollResult> {
    const pending = this.pending;
    if (!pending || pending.expiresAt <= this.now()) { this.pending = undefined; throw new Error('Connexion TONE3000 expirée. Recommencez.'); }
    if (this.polling || pending.nextPoll > this.now()) return { state: 'pending', status: this.status() };
    this.polling = true; const generation = this.generation; pending.nextPoll = this.now() + pending.interval * 1000;
    try {
      const response = await this.post('/oauth/token', { client_id: this.document().clientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: pending.code });
      if (generation !== this.generation || this.pending !== pending) throw new Error('Connexion TONE3000 annulée.');
      if (pending.expiresAt <= this.now()) { this.pending = undefined; throw new Error('Connexion TONE3000 expirée. Recommencez.'); }
      if (response.status === 200) { this.retain(this.fromResponse(response.body)); this.pending = undefined; this.resetVerification(); return { state: 'connected', status: this.status() }; }
      if (response.status === 400 && ['authorization_pending', 'slow_down'].includes(String(response.body.error))) {
        if (response.body.error === 'slow_down') pending.interval = Math.min(120, pending.interval + 5);
        pending.nextPoll = this.now() + pending.interval * 1000;
        return { state: 'pending', status: this.status() };
      }
      this.pending = undefined; throw new Error('Connexion TONE3000 refusée ou expirée. Recommencez.');
    } finally { this.polling = false; }
  }

  async accessToken(options: { forceRefresh?: boolean } = {}): Promise<string | undefined> {
    let current: Credentials | undefined;
    try { current = this.credentials(); } catch { this.connectionState = 'storage-error'; return undefined; }
    if (!current) return undefined;
    if (!options.forceRefresh && (current.expiresAt === undefined || current.expiresAt > this.now() + 60000)) return current.accessToken;
    if (!current.refreshToken || !this.document().clientId) {
      if (!options.forceRefresh && (current.expiresAt === undefined || current.expiresAt > this.now())) return current.accessToken;
      this.connectionState = 'reauth-required'; return undefined;
    }
    if (this.refreshing) return this.refreshing;
    const generation = this.generation;
    const operation = (async () => {
      try {
        const response = await this.post('/oauth/token', { client_id: this.document().clientId, grant_type: 'refresh_token', refresh_token: current.refreshToken! });
        if (generation !== this.generation) return undefined;
        if (response.status !== 200) {
          if (response.status === 400 && response.body.error === 'invalid_grant') { this.clear(); this.connectionState = 'reauth-required'; }
          else this.connectionState = [400, 401, 403].includes(response.status) ? 'reauth-required' : 'offline';
          return undefined;
        }
        const refreshed = this.fromResponse(response.body, current); this.retain(refreshed); this.resetVerification(); return refreshed.accessToken;
      } catch {
        if (generation === this.generation) this.connectionState = 'offline';
        return undefined;
      }
    })();
    this.refreshing = operation;
    try { return await operation; } finally { if (this.refreshing === operation) this.refreshing = undefined; }
  }

  private async user(accessToken: string): Promise<{ status: number; account?: NonNullable<Tone3000AuthStatus['account']> }> {
    try {
      const response = await this.fetcher(`${API}/user`, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` } });
      if (response.status !== 200) { await response.body?.cancel(); return { status: response.status }; }
      if (!response.body || Number(response.headers.get('content-length')) > 65536) { await response.body?.cancel(); throw new Error(); }
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
      try {
        while (true) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > 65536) throw new Error(); chunks.push(part.value); }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      const raw = Buffer.concat(chunks).toString('utf8'); if (raw.includes(accessToken)) throw new Error();
      const body = object(JSON.parse(raw)), row = body.user && typeof body.user === 'object' ? object(body.user) : body;
      if (!(typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 256 && !/[\x00-\x1f]/.test(row.id)) && !(typeof row.id === 'number' && Number.isSafeInteger(row.id) && row.id >= 0)) throw new Error();
      const safeName = (value: unknown): string | undefined => typeof value === 'string' && value.trim() && value.length <= 120 && !/[\x00-\x1f]/.test(value) && !/(?:Bearer\s|t3k_(?:cs|pub|pk)_)/i.test(value) ? value.trim() : undefined;
      const username = safeName(row.username), displayName = safeName(row.display_name ?? row.displayName);
      return { status: 200, account: { ...(username ? { username } : {}), ...(displayName ? { displayName } : {}) } };
    } catch { throw new Error(OFFLINE); }
  }

  /** Verify the real account, refreshing persisted OAuth credentials without another login. */
  async ensureConnected(options: { force?: boolean } = {}): Promise<Tone3000AuthStatus> {
    if (this.verifying) return this.verifying;
    const previous = this.status();
    if (!options.force && previous.state === 'connected') return previous;
    if (previous.state === 'storage-error' || !previous.configured) return previous;
    const generation = this.generation;
    const operation = (async () => {
      try {
        let accessToken = await this.accessToken();
        if (generation !== this.generation || !accessToken) return;
        let user = await this.user(accessToken);
        if (generation !== this.generation) return;
        if (user.status === 401) {
          accessToken = await this.accessToken({ forceRefresh: true });
          if (generation !== this.generation || !accessToken) return;
          user = await this.user(accessToken);
          if (generation !== this.generation) return;
        }
        if (user.status === 200 && user.account !== undefined && this.credentials()?.accessToken === accessToken) {
          this.verified = { at: this.now(), fingerprint: this.fingerprint(accessToken), account: user.account }; this.connectionState = 'connected';
        } else this.connectionState = [401, 403].includes(user.status) ? 'reauth-required' : 'offline';
      } catch { if (generation === this.generation) this.connectionState = this.status().state === 'storage-error' ? 'storage-error' : 'offline'; }
    })();
    const shared = operation.then(() => {
      if (this.verifying === shared) this.verifying = undefined;
      return this.status();
    }, () => {
      if (this.verifying === shared) this.verifying = undefined;
      return this.status();
    });
    this.verifying = shared; return shared;
  }
}
