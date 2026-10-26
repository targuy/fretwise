import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  advance(61000); assert.equal(await auth.accessToken(), undefined); assert.equal(count, 2);
  for (const invalid of ['', 'line\nbreak', 't3k_cs_server_secret_12345678']) {
    let requests = 0;
    const candidate = fixture(t, async () => ++requests === 1 ? json(grant()) : json({ ...credentials(), refresh_token: invalid }));
    candidate.auth.saveClientId(clientId); await candidate.auth.start(); candidate.advance(5000);
    await assert.rejects(candidate.auth.poll(), /Connexion TONE3000 impossible/); assert.equal(candidate.auth.status().configured, false);
  }
});
