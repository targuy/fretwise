import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Tone3000Auth } from '../electron/tone3000-auth.js';
import type { SecureStorage } from '../electron/settings.js';

const access = 'synthetic-user-access-token-123456';
const refresh = 'synthetic-user-refresh-token-123456';
const clientId = 't3k_pk_synthetic_public_client';
const secure: SecureStorage = { available: () => true,
  encrypt: value => Buffer.from([...Buffer.from(value)].map(value => value ^ 0x93)),
  decrypt: value => Buffer.from([...value].map(value => value ^ 0x93)).toString() };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const grant = () => ({ device_code: 'synthetic-private-device-code', user_code: 'ABCD-EFGH', verification_uri: 'https://www.tone3000.com/activate', interval: 5, expires_in: 600 });
const credentials = () => ({ access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 120 });
function fixture(t: TestContext, fetcher?: typeof fetch, encryption = secure) {
  const directory = mkdtempSync(join(tmpdir(), 'rigstudio-tone-auth-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  let clock = 100000;
  const path = join(directory, 'tone3000-auth.json');
  const auth = new Tone3000Auth(path, encryption, { fetch: fetcher ?? (async () => { throw new Error('unexpected network'); }), now: () => clock });
  return { auth, path, advance: (milliseconds: number) => { clock += milliseconds; }, now: () => clock };
}
function storedCredentials(value: ReturnType<typeof fixture>, expiresAt: number, refreshToken: string | null = refresh): void {
  const encrypted = Buffer.from(secure.encrypt(JSON.stringify({ accessToken: access, refreshToken: refreshToken ?? undefined, expiresAt }))).toString('base64');
  writeFileSync(value.path, JSON.stringify({ schema: 1, clientId, encrypted }), { mode: 0o600 });
}

test('manual user token is encrypted, restart-readable, never public, and removal retains public client ID', async t => {
  const { auth, path } = fixture(t); auth.saveClientId(clientId); auth.setToken(access);
  assert.equal(await auth.accessToken(), access);
  const disk = readFileSync(path, 'utf8'); assert.ok(!disk.includes(access)); assert.ok(disk.includes(clientId));
  assert.ok(!JSON.stringify(auth.status()).includes(access)); assert.equal(auth.status().configured, true);
  assert.equal(await new Tone3000Auth(path, secure).accessToken(), access);
  assert.equal(auth.clear().configured, false); assert.equal(auth.status().clientId, clientId); assert.equal(await auth.accessToken(), undefined);
});

test('server secret, malformed credentials and unavailable OS encryption cannot enter local credential store', t => {
  const { auth, path } = fixture(t);
  for (const value of ['t3k_cs_server_secret_12345678', 'short', 'unsafe\nsecret-1234567890']) assert.throws(() => auth.setToken(value), /invalide/);
  for (const value of ['', 'https://elsewhere.example', 't3k_cs_server_secret_12345678']) assert.throws(() => auth.saveClientId(value), /invalide/);
  assert.equal(existsSync(path), false);
  const unavailable = new Tone3000Auth(path, { ...secure, available: () => false });
  assert.throws(() => unavailable.setToken(access), /Chiffrement/); assert.equal(existsSync(path), false);
});

test('device authorization enforces polling interval, slows down, stores tokens and exposes only user code', async t => {
  const calls: Array<{ url: string; body: URLSearchParams; init?: RequestInit }> = [];
  const responses = [json(grant()), json({ error: 'slow_down' }, 400), json({ error: 'authorization_pending' }, 400), json(credentials())];
  const fetcher: typeof fetch = async (url, init) => { calls.push({ url: String(url), body: new URLSearchParams(String(init?.body)), init }); return responses.shift()!; };
  const { auth, path, advance } = fixture(t, fetcher); auth.saveClientId(clientId);
  const pending = await auth.start('ja'); assert.equal(pending.userCode, 'ABCD-EFGH');
  assert.ok(!JSON.stringify(auth.status()).includes(grant().device_code));
  assert.equal((await auth.poll()).state, 'pending'); assert.equal(calls.length, 1);
  advance(5000); assert.equal((await auth.poll()).status.pending?.interval, 10);
  advance(5000); await auth.poll(); assert.equal(calls.length, 2);
  advance(5000); assert.equal((await auth.poll()).state, 'pending');
  advance(10000); const result = await auth.poll(); assert.equal(result.state, 'connected'); assert.equal(result.status.configured, true);
  assert.equal(result.status.pending, undefined); assert.equal(await auth.accessToken(), access);
  const disk = readFileSync(path, 'utf8'); assert.ok(!disk.includes(access)); assert.ok(!disk.includes(refresh));
  assert.ok(calls.every(call => call.url.startsWith('https://www.tone3000.com/api/v1/oauth/')));
  assert.ok(calls.every(call => call.init?.redirect === 'error'));
  assert.equal(calls[1].body.get('device_code'), grant().device_code);
});

test('device authorization omits locale and other redirect-only parameters rejected by the real endpoint', async t => {
  let requestCount = 0;
  const { auth } = fixture(t, async (_url, init) => {
    requestCount++;
    const body = new URLSearchParams(String(init?.body));
    const forbidden = ['locale', 'ui_locales', 'prompt', 'redirect_uri', 'code_challenge', 'code_challenge_method'];
    if (forbidden.some(key => body.has(key))) return json({ error: 'invalid_request' }, 400);
    assert.deepEqual([...body.keys()].sort(), ['client_id', 'scope']);
    assert.equal(body.get('client_id'), clientId); assert.equal(body.get('scope'), 'read');
    return json(grant());
  });
  auth.saveClientId(clientId);
  assert.equal((await auth.start('zh')).userCode, grant().user_code);
  assert.equal(requestCount, 1);
});

test('disconnect while authorization response is in flight cannot reconnect or store stale credentials', async t => {
  let finish!: (response: Response) => void; let count = 0;
  const fetcher: typeof fetch = async () => ++count === 1 ? json(grant()) : new Promise(resolve => { finish = resolve; });
  const { auth, advance } = fixture(t, fetcher); auth.saveClientId(clientId); await auth.start(); advance(5000);
  const request = auth.poll(); auth.clear(); finish(json(credentials()));
  await assert.rejects(request, /annulée/); assert.equal(auth.status().configured, false); assert.equal(await auth.accessToken(), undefined);
});

test('changed public client ID clears the previous account and cancels pending device grants', async t => {
  const { auth } = fixture(t, async () => json(grant())); auth.saveClientId(clientId); auth.setToken(access); await auth.start();
  auth.saveClientId('t3k_pk_another_public_client');
  assert.equal(auth.status().configured, false); assert.equal(auth.status().pending, undefined);
  await assert.rejects(auth.poll(), /expirée/);
});

test('expired or denied device grants stop polling; remote errors never leak provider body', async t => {
  let count = 0;
  const { auth, advance } = fixture(t, async () => ++count % 2 === 1 ? json(grant()) : json({ error: 'access_denied', error_description: access }, 400));
  auth.saveClientId(clientId); await auth.start(); advance(5000);
  await assert.rejects(auth.poll(), error => { assert.ok(error instanceof Error); assert.ok(!error.message.includes(access)); return /refusée/.test(error.message); });
  await auth.start(); advance(601000); await assert.rejects(auth.poll(), /expirée/);
});

test('hostile activation URLs and oversized OAuth responses are rejected without disclosure', async t => {
  for (const uri of ['https://evil.example/activate', 'http://www.tone3000.com/activate', 'https://user:password@www.tone3000.com/activate', 'https://www.tone3000.com/activate#secret']) {
    const { auth } = fixture(t, async () => json({ ...grant(), verification_uri: uri })); auth.saveClientId(clientId);
    await assert.rejects(auth.start(), /Connexion TONE3000 impossible/); assert.equal(auth.status().pending, undefined);
  }
  const { auth } = fixture(t, async () => new Response('x'.repeat(65537))); auth.saveClientId(clientId);
  await assert.rejects(auth.start(), /Connexion TONE3000 impossible/);
});

test('refresh is shared by concurrent readers, preserves omitted refresh token and persists rotation', async t => {
  const bodies: URLSearchParams[] = []; let finish!: (response: Response) => void; let count = 0;
  const { auth, advance, path } = fixture(t, async (_url, init) => {
    count++; bodies.push(new URLSearchParams(String(init?.body)));
    if (count === 1) return json(grant()); if (count === 2) return json(credentials());
    if (count === 3) return new Promise(resolve => { finish = resolve; });
    return json({ ...credentials(), access_token: 'synthetic-rotated-access-token-456', refresh_token: 'synthetic-rotated-refresh-token-456' });
  });
  auth.saveClientId(clientId); await auth.start(); advance(5000); await auth.poll(); advance(61000);
  const first = auth.accessToken(), second = auth.accessToken(); finish(json({ access_token: access, token_type: 'bearer', expires_in: 120 }));
  assert.equal(await first, access); assert.equal(await second, access); assert.equal(count, 3);
  advance(61000); assert.equal(await auth.accessToken(), 'synthetic-rotated-access-token-456');
  assert.equal(bodies[3].get('refresh_token'), refresh);
  assert.ok(!readFileSync(path, 'utf8').includes('synthetic-rotated'));
});

test('refresh invalid_grant drops unusable tokens while a disconnect blocks late refresh publication', async t => {
  let count = 0; let finish!: (response: Response) => void;
  const { auth, advance } = fixture(t, async () => {
    count++;
    if (count === 1 || count === 4) return json(grant());
    if (count === 2 || count === 5) return json(credentials());
    if (count === 3) return json({ error: 'invalid_grant', error_description: access }, 400);
    return new Promise(resolve => { finish = resolve; });
  });
  auth.saveClientId(clientId); await auth.start(); advance(5000); await auth.poll(); advance(61000);
  assert.equal(await auth.accessToken(), undefined); assert.equal(auth.status().configured, false);
  await auth.start(); advance(5000); await auth.poll(); advance(61000);
  const late = auth.accessToken(); auth.clear(); finish(json(credentials()));
  assert.equal(await late, undefined); assert.equal(auth.status().configured, false);
});

test('opaque twelve-character refresh tokens survive encrypted storage and are used without alteration', async t => {
  const shortRefresh = 'aB3dE6gH9jK2';
  let count = 0;
  const { auth, advance, path, now } = fixture(t, async (_url, init) => {
    count++;
    if (count === 1) return json(grant());
    if (count === 2) return json({ ...credentials(), refresh_token: shortRefresh });
    assert.equal(new URLSearchParams(String(init?.body)).get('refresh_token'), shortRefresh);
    return json({ access_token: access, token_type: 'bearer', expires_in: 120 });
  });
  auth.saveClientId(clientId); await auth.start(); advance(5000);
  assert.equal((await auth.poll()).state, 'connected');
  assert.equal(new Tone3000Auth(path, secure, { now }).status().configured, true);
  assert.ok(!readFileSync(path, 'utf8').includes(shortRefresh));
  advance(61000); assert.equal(await auth.accessToken(), access); assert.equal(count, 3);
});

test('null refresh token means absent while invalid opaque refresh tokens remain rejected', async t => {
  let count = 0;
  const { auth, advance } = fixture(t, async () => ++count === 1 ? json(grant()) : json({ ...credentials(), refresh_token: null }));
  auth.saveClientId(clientId); await auth.start(); advance(5000);
  assert.equal((await auth.poll()).state, 'connected'); assert.equal(await auth.accessToken(), access);
  advance(121000); assert.equal(await auth.accessToken(), undefined); assert.equal(count, 2);
  for (const invalid of ['', 'line\nbreak', 't3k_cs_server_secret_12345678']) {
    let requests = 0;
    const candidate = fixture(t, async () => ++requests === 1 ? json(grant()) : json({ ...credentials(), refresh_token: invalid }));
    candidate.auth.saveClientId(clientId); await candidate.auth.start(); candidate.advance(5000);
    await assert.rejects(candidate.auth.poll(), /Connexion TONE3000 impossible/); assert.equal(candidate.auth.status().configured, false);
  }
});

test('stored token is not reported connected until the actual account passes API verification', async t => {
  let calls = 0;
  const { auth, now } = fixture(t, async (url, init) => {
    calls++; assert.equal(String(url), 'https://www.tone3000.com/api/v1/user'); assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${access}`);
    return json({ id: 42, username: 'verified-player', display_name: 'Verified Player', email: 'private@example.test', extra: 'not exposed' });
  });
  assert.equal(auth.status().state, 'disconnected'); auth.setToken(access); assert.equal(auth.status().state, 'checking');
  const verified = await auth.ensureConnected(); assert.equal(verified.state, 'connected'); assert.equal(verified.verifiedAt, now());
  assert.deepEqual(verified.account, { username: 'verified-player', displayName: 'Verified Player' });
  assert.equal(verified.canRefresh, false); assert.equal(calls, 1);
  assert.ok(!JSON.stringify(verified).includes('private@example.test')); assert.ok(!JSON.stringify(verified).includes(access));
});

test('account verification is shared, cached for sixty seconds and explicitly forceable', async t => {
  let calls = 0, finish!: (response: Response) => void, signalRequested!: () => void;
  const requested = new Promise<void>(resolve => { signalRequested = resolve; });
  const { auth, advance } = fixture(t, async () => {
    calls++; if (calls === 1) { signalRequested(); return new Promise(resolve => { finish = resolve; }); }
    return json({ id: 42, username: 'verified-player' });
  });
  auth.setToken(access); const first = auth.ensureConnected(), second = auth.ensureConnected();
  await requested; assert.equal(auth.status().state, 'checking'); assert.equal(calls, 1); finish(json({ id: 42, username: 'verified-player' }));
  assert.equal((await first).state, 'connected'); assert.equal((await second).state, 'connected');
  advance(59000); assert.equal((await auth.ensureConnected()).state, 'connected'); assert.equal(calls, 1);
  advance(1000); assert.equal(auth.status().state, 'checking'); await auth.ensureConnected(); assert.equal(calls, 2);
  await auth.ensureConnected({ force: true }); assert.equal(calls, 3);
});

test('restarted OAuth session refreshes expired token and verifies account without another device grant', async t => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const value = fixture(t, async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith('/oauth/token')) {
      const body = new URLSearchParams(String(init?.body)); assert.equal(body.get('grant_type'), 'refresh_token'); assert.equal(body.get('refresh_token'), 'shortRefresh');
      return json({ ...credentials(), access_token: 'synthetic-new-access-token-5678', expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-new-access-token-5678');
    return json({ id: 'user-42', username: 'reconnected-player' });
  });
  storedCredentials(value, value.now() - 1000, 'shortRefresh');
  assert.equal(value.auth.status().state, 'checking'); assert.equal(value.auth.status().canRefresh, true);
  const result = await value.auth.ensureConnected(); assert.equal(result.state, 'connected'); assert.equal(result.account?.username, 'reconnected-player');
  assert.equal(requests.length, 2); assert.ok(requests.every(request => !request.url.includes('device_authorization')));
  assert.ok(!readFileSync(value.path, 'utf8').includes('synthetic-new-access-token'));
});

test('a real API 401 refreshes once then verifies the new token, with no login request', async t => {
  let requests = 0;
  const value = fixture(t, async (url, init) => {
    requests++;
    if (requests === 1) { assert.ok(String(url).endsWith('/user')); return json({ error: 'unauthorized' }, 401); }
    if (requests === 2) {
      assert.ok(String(url).endsWith('/oauth/token')); assert.equal(new URLSearchParams(String(init?.body)).get('grant_type'), 'refresh_token');
      return json({ ...credentials(), access_token: 'synthetic-renewed-access-token-789', expires_in: 3600 });
    }
    assert.ok(String(url).endsWith('/user')); assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-renewed-access-token-789');
    return json({ id: 42, username: 'verified-after-401' });
  });
  storedCredentials(value, value.now() + 3600000);
  assert.equal((await value.auth.ensureConnected()).state, 'connected'); assert.equal(requests, 3);
});

test('transient account verification failure preserves encrypted OAuth session and last verified identity', async t => {
  let fail = false;
  const value = fixture(t, async () => {
    if (fail) throw new Error(`transport diagnostic ${access}`);
    return json({ id: 42, username: 'existing-player' });
  });
  storedCredentials(value, value.now() + 3600000);
  assert.equal((await value.auth.ensureConnected()).state, 'connected'); const before = readFileSync(value.path);
  fail = true; const offline = await value.auth.ensureConnected({ force: true });
  assert.equal(offline.state, 'offline'); assert.equal(offline.configured, true); assert.equal(offline.canRefresh, true);
  assert.equal(offline.account?.username, 'existing-player'); assert.deepEqual(readFileSync(value.path), before);
  assert.ok(!JSON.stringify(offline).includes(access)); assert.ok(!offline.error?.includes('diagnostic'));
  fail = false; assert.equal((await value.auth.ensureConnected()).state, 'connected');
});

test('5xx or transport errors during automatic refresh preserve session for a later successful retry', async t => {
  for (const transport of [false, true]) {
    let failed = true, requests = 0;
    const value = fixture(t, async url => {
      requests++;
      if (String(url).endsWith('/oauth/token')) {
        if (failed) { if (transport) throw new Error('private transport detail'); return json({ error: 'server_error' }, 503); }
        return json({ ...credentials(), expires_in: 3600 });
      }
      return json({ id: 42, username: 'retried-player' });
    });
    storedCredentials(value, value.now() - 1000); const original = readFileSync(value.path);
    const offline = await value.auth.ensureConnected(); assert.equal(offline.state, 'offline'); assert.equal(offline.configured, true);
    assert.deepEqual(readFileSync(value.path), original); assert.equal(requests, 1);
    failed = false; assert.equal((await value.auth.ensureConnected()).state, 'connected'); assert.equal(requests, 3);
  }
});

test('invalid grant requires reauthentication while keeping public client ID and never starting login automatically', async t => {
  let calls = 0;
  const value = fixture(t, async url => {
    calls++; assert.ok(String(url).endsWith('/oauth/token')); return json({ error: 'invalid_grant', error_description: access }, 400);
  });
  storedCredentials(value, value.now() - 1000);
  const status = await value.auth.ensureConnected(); assert.equal(status.state, 'reauth-required'); assert.equal(status.configured, false);
  assert.equal(status.clientId, clientId); assert.equal(status.canRefresh, false); assert.equal(calls, 1);
  assert.equal((await value.auth.ensureConnected()).state, 'reauth-required'); assert.equal(calls, 1);
});

test('a repeated 401 after refresh stops after one retry and never claims an account is connected', async t => {
  let calls = 0;
  const value = fixture(t, async url => {
    calls++; return String(url).endsWith('/oauth/token') ? json({ ...credentials(), expires_in: 3600 }) : json({ error: 'unauthorized' }, 401);
  });
  storedCredentials(value, value.now() + 3600000);
  const status = await value.auth.ensureConnected(); assert.equal(status.state, 'reauth-required'); assert.equal(status.account, undefined); assert.equal(calls, 3);
});

test('expired manual token or a manual token rejected by user API requires reconnect without clearing stored data', async t => {
  let calls = 0;
  const value = fixture(t, async () => { calls++; return json({ error: 'unauthorized' }, 401); });
  value.auth.setToken(access); const original = readFileSync(value.path);
  assert.equal((await value.auth.ensureConnected()).state, 'reauth-required'); assert.equal(calls, 1); assert.deepEqual(readFileSync(value.path), original);
  storedCredentials(value, value.now() - 1000, null);
  assert.equal((await value.auth.ensureConnected({ force: true })).state, 'reauth-required'); assert.equal(calls, 1);
});

test('public keys and email inputs cannot replace a healthy OAuth session, and unchanged client or token retains refresh', async t => {
  const value = fixture(t, async () => json({ id: 42, username: 'healthy-player' }));
  storedCredentials(value, value.now() + 3600000); await value.auth.ensureConnected(); const before = readFileSync(value.path);
  for (const input of ['t3k_pub_public_key_1234567890', 't3k_pk_public_key_1234567890', 't3k_cs_secret_key_1234567890', 'person@example.test']) {
    assert.throws(() => value.auth.setToken(input), /invalide/); assert.deepEqual(readFileSync(value.path), before); assert.equal(value.auth.status().state, 'connected');
  }
  value.auth.saveClientId(clientId); value.auth.setToken(access);
  assert.deepEqual(readFileSync(value.path), before); assert.equal(value.auth.status().canRefresh, true); assert.equal(value.auth.status().state, 'connected');
});

test('decryption failure is a clear storage error and never mutates the encrypted session', async t => {
  const value = fixture(t); storedCredentials(value, value.now() + 3600000); const before = readFileSync(value.path);
  const broken = new Tone3000Auth(value.path, { ...secure, decrypt: () => { throw new Error('private key store detail'); } }, { fetch: async () => { assert.fail('network after storage error'); } });
  const status = broken.status(); assert.equal(status.state, 'storage-error'); assert.equal(status.clientId, clientId); assert.equal(status.configured, false);
  assert.ok(!status.error?.includes('private')); assert.equal((await broken.ensureConnected()).state, 'storage-error'); assert.deepEqual(readFileSync(value.path), before);
});

test('an explicitly supplied valid user token can recover an unreadable stored credential', async t => {
  const value = fixture(t);
  writeFileSync(value.path, JSON.stringify({ schema: 1, clientId, encrypted: Buffer.from('unreadable old bytes').toString('base64') }));
  assert.equal(value.auth.status().state, 'storage-error');
  assert.equal(value.auth.setToken(access).state, 'checking'); assert.equal(await value.auth.accessToken(), access);
  assert.equal(value.auth.status().clientId, clientId); assert.ok(!readFileSync(value.path, 'utf8').includes(access));
});

test('changing credentials during account verification cannot publish the previous account', async t => {
  let finish!: (response: Response) => void, requested!: () => void;
  const started = new Promise<void>(resolve => { requested = resolve; }); let count = 0;
  const value = fixture(t, async () => {
    count++; if (count === 1) { requested(); return new Promise(resolve => { finish = resolve; }); }
    return json({ id: 43, username: 'new-player' });
  });
  value.auth.setToken(access); const old = value.auth.ensureConnected(); await started;
  value.auth.setToken('synthetic-replacement-access-token-987'); const next = value.auth.ensureConnected();
  finish(json({ id: 42, username: 'old-player' })); await old;
  const status = await next; assert.equal(status.state, 'connected'); assert.equal(status.account?.username, 'new-player'); assert.equal(count, 2);
});

test('invalid or credential-reflecting user API responses cannot create a connected state', async t => {
  for (const body of [{}, { id: 42, username: access }, { user: [] }]) {
    const value = fixture(t, async () => json(body)); value.auth.setToken(access);
    const status = await value.auth.ensureConnected(); assert.equal(status.state, 'offline'); assert.equal(status.account, undefined); assert.ok(!JSON.stringify(status).includes(access));
  }
});
