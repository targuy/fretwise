import assert from 'node:assert/strict';
import test from 'node:test';
import { searchWithToneSession } from '../electron/tone-session-search.js';
import { Tone3000SearchError, type Tone3000SearchInput, type Tone3000SearchReport } from '../electron/tone3000-search.js';
import type { Tone3000AuthStatus } from '../electron/tone3000-auth.js';

type Session = Parameters<typeof searchWithToneSession>[0];
type Search = NonNullable<Parameters<typeof searchWithToneSession>[2]>;
const input: Tone3000SearchInput = Object.freeze({ query: '  Marshall   JCM800 & V30  ', format: 'nam', gear: 'amp-cab', sort: 'newest', page: 2 });
const oldToken = 'synthetic-old-user-access-token';
const freshToken = 'synthetic-renewed-user-access-token';
const connected = (): Tone3000AuthStatus => ({ clientId: 'synthetic-public-client', configured: true, encryptionAvailable: true,
  state: 'connected', verifiedAt: 123456, account: { username: 'synthetic-account' }, canRefresh: true });
const report = (): Tone3000SearchReport => ({ query: input.query.trim(), format: 'nam', source: 'api', results: [], total: 0, page: 2, totalPages: 0 });

test('search verifies actual session before using saved credentials and preserves the exact input object', async () => {
  const calls: string[] = [];
  const auth: Session = {
    status: () => ({ ...connected(), state: 'checking', verifiedAt: undefined }),
    ensureConnected: async options => { calls.push(`verify:${Boolean(options?.force)}`); return connected(); },
    accessToken: async options => { calls.push(`token:${Boolean(options?.forceRefresh)}`); return oldToken; },
  };
  const search: Search = async (value, options) => {
    calls.push('search'); assert.equal(value, input); assert.equal(value.query, '  Marshall   JCM800 & V30  ');
    assert.equal(await options.accessToken?.(), oldToken); return report();
  };
  const result = await searchWithToneSession(auth, input, search);
  assert.equal(result.source, 'api'); assert.deepEqual(calls, ['verify:false', 'search', 'token:false']);
  assert.equal(input.query, '  Marshall   JCM800 & V30  ');
});

test('stored credentials alone cannot authorize search when account verification has not succeeded', async () => {
  let searches = 0;
  const auth: Session = { status: connected, ensureConnected: async () => ({ ...connected(), state: 'checking', verifiedAt: undefined }), accessToken: async () => oldToken };
  await assert.rejects(searchWithToneSession(auth, input, async () => { searches++; return report(); }), error =>
    error instanceof Error && !(error instanceof Tone3000SearchError) && error.message.includes('session enregistrée est conservée'));
  assert.equal(searches, 0);
});

test('offline account verification preserves session and does not request login or attempt search', async () => {
  let searches = 0, tokenCalls = 0;
  const offline = { ...connected(), state: 'offline' as const, error: 'Connexion TONE3000 indisponible. Session conservée ; réessayez.' };
  const auth: Session = { status: () => offline, ensureConnected: async () => offline, accessToken: async () => { tokenCalls++; return oldToken; } };
  await assert.rejects(searchWithToneSession(auth, input, async () => { searches++; return report(); }), error =>
    error instanceof Error && !(error instanceof Tone3000SearchError) && error.message === offline.error);
  assert.equal(searches, 0); assert.equal(tokenCalls, 0);
});

test('an explicit search 401 performs one refresh, verifies it and replays only the unchanged read request', async () => {
  let attempts = 0, refreshes = 0;
  const verifications: boolean[] = [];
  let currentToken = oldToken;
  const auth: Session = {
    status: connected,
    ensureConnected: async options => { verifications.push(Boolean(options?.force)); return connected(); },
    accessToken: async options => { if (options?.forceRefresh) { refreshes++; currentToken = freshToken; } return currentToken; },
  };
  const search: Search = async (value, options) => {
    attempts++; assert.equal(value, input);
    assert.equal(await options.accessToken?.(), attempts === 1 ? oldToken : freshToken);
    if (attempts === 1) throw new Tone3000SearchError('authentication-refused');
    return report();
  };
  await searchWithToneSession(auth, input, search);
  assert.equal(attempts, 2); assert.equal(refreshes, 1); assert.deepEqual(verifications, [false, true]);
});

test('permission and quota failures do not trigger refresh, verification replay or search retry', async () => {
  for (const code of ['permission-denied', 'rate-limited'] as const) {
    let searches = 0, checks = 0, refreshes = 0;
    const expected = new Tone3000SearchError(code);
    const auth: Session = { status: connected, ensureConnected: async () => { checks++; return connected(); }, accessToken: async options => { if (options?.forceRefresh) refreshes++; return oldToken; } };
    await assert.rejects(searchWithToneSession(auth, input, async () => { searches++; throw expected; }), error => error === expected);
    assert.equal(searches, 1); assert.equal(checks, 1); assert.equal(refreshes, 0);
  }
});

test('a second 401 is surfaced without a second refresh or a retry loop', async () => {
  let searches = 0, checks = 0, refreshes = 0;
  const auth: Session = { status: connected, ensureConnected: async () => { checks++; return connected(); }, accessToken: async options => { if (options?.forceRefresh) refreshes++; return freshToken; } };
  await assert.rejects(searchWithToneSession(auth, input, async () => { searches++; throw new Tone3000SearchError('authentication-refused'); }), error =>
    error instanceof Tone3000SearchError && error.code === 'authentication-refused');
  assert.equal(searches, 2); assert.equal(refreshes, 1); assert.equal(checks, 2);
});

test('a refresh that supplies no fresh credentials cannot replay search or claim connection', async () => {
  let searches = 0, checks = 0, refreshes = 0;
  const rejected = { ...connected(), state: 'reauth-required' as const, error: 'Session TONE3000 refusée. Autorisez à nouveau votre compte.' };
  const auth: Session = { status: () => rejected, ensureConnected: async () => { checks++; return connected(); }, accessToken: async options => { if (options?.forceRefresh) refreshes++; return undefined; } };
  await assert.rejects(searchWithToneSession(auth, input, async () => { searches++; throw new Tone3000SearchError('authentication-refused'); }), error =>
    error instanceof Error && error.message === rejected.error && !error.message.includes(oldToken));
  assert.equal(searches, 1); assert.equal(refreshes, 1); assert.equal(checks, 1);
});

test('unverified refreshed credentials stop before replay and disconnected accounts stop before search', async () => {
  let searches = 0, checks = 0;
  const auth: Session = { status: connected, ensureConnected: async () => ++checks === 1 ? connected() : { ...connected(), state: 'offline', error: 'Vérification réseau indisponible.' }, accessToken: async () => freshToken };
  await assert.rejects(searchWithToneSession(auth, input, async () => { searches++; throw new Tone3000SearchError('authentication-refused'); }), /Vérification réseau indisponible/);
  assert.equal(searches, 1); assert.equal(checks, 2);
  const absent: Session = { status: connected, ensureConnected: async () => ({ ...connected(), configured: false, state: 'disconnected' }), accessToken: async () => undefined };
  await assert.rejects(searchWithToneSession(absent, input, async () => { searches++; return report(); }), error =>
    error instanceof Tone3000SearchError && error.code === 'authentication-required');
  assert.equal(searches, 1);
});
