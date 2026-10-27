import assert from 'node:assert/strict';
import test from 'node:test';
import { searchTone3000, Tone3000SearchError, type Tone3000SearchInput } from '../electron/tone3000-search.js';

const token = 'fake-access-token-only-for-unit-tests';
const input = { query: 'Marshall JCM800', format: 'nam' as const };
const row = { id: 59301, name: 'Marshall JCM800', user: { username: 'creator' }, gear: 'amp', models_count: 3 };
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const payload = (data: unknown[] = [row]) => ({ data, total: 611, total_pages: 62, page: 1 });
const code = (expected: string) => (error: unknown) => error instanceof Tone3000SearchError && error.code === expected && !error.message.includes(token);

test('official repeated-hyphen slugs do not reject an entire keyword result page', async () => {
  const official = { id: 93697, title: 'DIY Ge Fuzz Face ', url: 'https://www.tone3000.com/tones/diy-ge-fuzz-face--93697' };
  const result = await searchTone3000({ query: 'fuzz', format: 'nam' }, {
    accessToken: async () => token, fetch: (async () => json(payload([row, official]))) as typeof fetch,
  });
  assert.equal(result.results.length, 2);
  assert.equal(result.results[1].name, 'DIY Ge Fuzz Face');
  assert.equal(result.results[1].id, '93697');
  assert.equal(result.results[1].url, official.url);
});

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

test('all graphical sort and gear choices map to exact whitelisted API parameters', async () => {
  const gears = ['amp', 'amp-cab', 'cab'] as const;
  const sorts = ['best-match', 'trending', 'newest', 'oldest', 'downloads-all-time'] as const;
  for (const gear of gears) for (const sort of sorts) {
    const result = await searchTone3000({ ...input, gear, sort }, { accessToken: async () => token, fetch: (async target => {
      const url = new URL(String(target));
      assert.equal(url.searchParams.get('gears'), gear); assert.equal(url.searchParams.get('sort'), sort);
      assert.equal(url.searchParams.get('architecture'), '2');
      return json(payload([{ ...row, gear }]));
    }) as typeof fetch });
    assert.equal(result.results[0].gearType, gear);
  }
});

test('unrecognized sort, injected gear, extra fields and wrong types fail before OAuth', async () => {
  for (const value of [{ ...input, sort: 'downloads' }, { ...input, gear: 'amp-cab&format=ir' }, { ...input, sort: ['newest'] }, { ...input, gear: 1 }, { ...input, secret: 'unexpected' }]) {
    await assert.rejects(searchTone3000(value as unknown as Tone3000SearchInput, { accessToken: async () => { throw Error('must not be called'); } }), code('invalid-input'));
  }
});

test('graphical metadata preserves official image and amp-cab identity while bounding description', async () => {
  const image = 'https://api.tone3000.com/storage/v1/object/public/images/marshall.jpg';
  const result = await searchTone3000({ ...input, gear: 'amp-cab' }, { accessToken: async () => token, fetch: (async () => json(payload([{ ...row, gear: 'amp-cab', image_url: image, description: 'Amp + cab\n' + 'x'.repeat(1800) }]))) as typeof fetch });
  assert.equal(result.results[0].image, image); assert.equal(result.results[0].gearType, 'amp-cab');
  assert.equal(result.results[0].description?.length, 1500); assert.equal(result.results[0].description?.includes('\n'), false);
});

test('search image allowlist rejects remote hosts, credentials, query strings and unsafe schemes', async () => {
  for (const image of ['http://api.tone3000.com/image.jpg', 'https://api.tone3000.com.evil.test/image.jpg', 'https://evil.test/image.jpg', 'https://user@api.tone3000.com/image.jpg', 'https://api.tone3000.com:8443/image.jpg', 'file:///C:/secret.png', 'data:image/png;base64,AAAA', 'https://api.tone3000.com/image.jpg?token=secret', 'https://api.tone3000.com/image.jpg#fragment']) {
    const result = await searchTone3000(input, { accessToken: async () => token, fetch: (async () => json(payload([{ ...row, image_url: image }]))) as typeof fetch });
    assert.equal(result.results[0].image, undefined);
  }
  for (const field of [{ image: 'https://www.tone3000.com/image.png' }, { images: ['https://evil.test/image.png', 'https://api.tone3000.com/storage/v1/object/public/images/a.png'] }]) {
    const result = await searchTone3000(input, { accessToken: async () => token, fetch: (async () => json(payload([{ ...row, ...field }]))) as typeof fetch });
    assert.ok(result.results[0].image?.startsWith('https://'));
  }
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
