import assert from 'node:assert/strict';
import test from 'node:test';
import { searchTone3000, Tone3000SearchError } from '../electron/tone3000-search.js';

const token = 'fake-access-token-only-for-unit-tests';
const input = { query: 'Marshall JCM800', format: 'nam' as const };
const row = { id: 59301, name: 'Marshall JCM800', user: { username: 'creator' }, gear: 'amp', models_count: 3 };
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const payload = (data: unknown[] = [row]) => ({ data, total: 611, total_pages: 62, page: 1 });
const code = (expected: string) => (error: unknown) => error instanceof Tone3000SearchError && error.code === expected && !error.message.includes(token);

test('keyword search uses fixed authenticated API route, A2 and one bounded page', async () => {
  let calls = 0;
  const result = await searchTone3000({ ...input, query: ' Marshall   JCM800 ' }, { accessToken: async () => token, fetch: (async (target, options) => {
    calls++;
    const url = new URL(String(target));
    assert.equal(url.origin + url.pathname, 'https://www.tone3000.com/api/v1/tones/search');
    assert.equal(url.searchParams.get('query'), input.query); assert.equal(url.searchParams.get('format'), 'nam');
    assert.equal(url.searchParams.get('architecture'), '2'); assert.equal(url.searchParams.get('page_size'), '10');
    assert.equal(url.searchParams.get('sort'), 'best-match'); assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('authorization'), `Bearer ${token}`);
    return json(payload());
  }) as typeof fetch });
  assert.equal(calls, 1); assert.equal(result.total, 611); assert.equal(result.totalPages, 62);
  assert.deepEqual(result.results[0], { id: '59301', name: row.name, url: 'https://www.tone3000.com/tones/59301', creator: 'creator', gearType: 'amp', modelsCount: 3 });
});

test('IR search omits NAM architecture and preserves literal query characters', async () => {
  const query = 'Celestion V30 & SM57';
  const result = await searchTone3000({ query, format: 'ir', page: 2 }, { accessToken: async () => token, fetch: (async target => {
    const url = new URL(String(target));
    assert.equal(url.searchParams.has('architecture'), false); assert.equal(url.searchParams.get('format'), 'ir');
    assert.equal(url.searchParams.get('query'), query); assert.equal(url.searchParams.get('page'), '2');
    return json({ ...payload(), page: 2 });
  }) as typeof fetch });
  assert.equal(result.format, 'ir'); assert.equal(result.page, 2);
});

test('missing explicit OAuth provider never attempts legacy credentials or anonymous API', async () => {
  for (const options of [{}, { accessToken: async () => undefined }, { accessToken: async () => { throw Error(token); } }, { accessToken: async () => 't3k_cs_server_secret' }]) {
    await assert.rejects(searchTone3000(input, { ...options, fetch: (async () => { throw Error('unexpected network'); }) as typeof fetch }), code('authentication-required'));
  }
});

test('invalid queries and pages stop before credentials and network', async () => {
  for (const candidate of [{ ...input, query: '' }, { ...input, query: 'x' }, { ...input, query: 'a'.repeat(201) }, { ...input, query: 'Marshall\nJCM800' }, { ...input, page: 0 }, { ...input, page: 6 }, { ...input, page: 1.5 }]) {
    await assert.rejects(searchTone3000(candidate, { accessToken: async () => { throw Error('should not be reached'); } }), code('invalid-input'));
  }
});

test('auth, access and quota failures stay explicit and do not masquerade as empty matches', async () => {
  for (const [status, expected] of [[401, 'authentication-refused'], [403, 'permission-denied'], [429, 'rate-limited'], [503, 'unavailable'], [302, 'unavailable']] as const) {
    await assert.rejects(searchTone3000(input, { accessToken: async () => token, fetch: (async () => new Response(token, { status })) as typeof fetch }), code(expected));
  }
});

test('malformed, oversized, duplicate, mismatched or reflected API responses are refused', async () => {
  for (const value of [{ ...payload(), data: Array(11).fill(row) }, payload([row, row]), payload([{ ...row, url: 'https://evil.test/tones/59301' }]), payload([{ ...row, url: 'https://www.tone3000.com/tones/123' }]), payload([{ ...row, name: token }]), { ...payload(), total: -1 }, { ...payload(), page: 2 }, { ...payload(), total_pages: 0.5 }, { error: 'not authorized' }]) {
    await assert.rejects(searchTone3000(input, { accessToken: async () => token, fetch: (async () => json(value)) as typeof fetch }), code('invalid-response'));
  }
  await assert.rejects(searchTone3000(input, { accessToken: async () => token, fetch: (async () => new Response('{}', { headers: { 'content-length': String(2 * 1024 * 1024) } })) as typeof fetch }), code('transport'));
});

test('empty valid search is distinct from denied API and transport diagnostics are sanitized', async () => {
  const result = await searchTone3000(input, { accessToken: async () => token, fetch: (async () => json({ data: [], total: 0, total_pages: 0, page: 1 })) as typeof fetch });
  assert.deepEqual(result.results, []); assert.equal(result.total, 0);
  await assert.rejects(searchTone3000(input, { accessToken: async () => token, fetch: (async () => { throw Error(`transport diagnostic ${token}`); }) as typeof fetch }), code('transport'));
});
