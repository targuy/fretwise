import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadToneModel, importTone, inspectToneAccess, parseToneApi, publicToneModels } from '../electron/tone3000.js';

const input = 'https://www.tone3000.com/tones/soldano-slo100-90311';
const publicUrl = 'https://api.tone3000.com/storage/v1/object/public/models/test-model.nam';
const token = 'test-user-token-not-a-real-credential';
const renewedToken = 'renewed-user-token-not-a-real-credential';
const model = { id: 123, name: 'Clean / lead', model_url: publicUrl, architecture_version: '2' };
const tone = { id: 90311, name: 'Soldano', format: 'nam', license: 'T3K' };
function html(models: unknown[] = [model], overrides: Record<string, unknown> = {}): string {
  const publicTone = { id: 90311, is_public: true, platform: 'nam', models, ...overrides };
  const stream = `1:${JSON.stringify(['$', 'component', null, { tone: publicTone }])}\n`;
  // Split between stream records exactly as the server may split its chunks.
  const split = Math.floor(stream.length / 2);
  return `<meta property="og:url" content="${input}"><meta property="og:title" content="Soldano NAM Profiles by @creator"><script>self.__next_f.push([1,${JSON.stringify(stream.slice(0, split))}])</script><script>self.__next_f.push([1,${JSON.stringify(stream.slice(split))}])</script>`;
}
const page = (body = html()) => new Response(body, { headers: { 'content-type': 'text/html' } });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

test('API metadata preserves official image-array shape and bounded public facts without model URLs', () => {
  const image = 'https://api.tone3000.com/storage/v1/object/public/images/amp.jpg';
  const result = parseToneApi({ ...tone, format: undefined, platform: 'nam', gear: 'amp-cab', images: ['https://evil.test/image.png', image],
    tags: [{ id: 1, name: 'high-gain' }, 'clean', { name: 'clean' }, { model_url: publicUrl }],
    makes: [{ name: 'Marshall JCM800' }], downloads_count: 611, favorites_count: 42, models_count: 3,
    created_at: '2026-10-26T10:00:00Z', published_at: '2026-10-26T10:30:00+00:00', models: [model],
  }, input);
  assert.equal(result.image, image); assert.equal(result.kind, 'nam'); assert.equal(result.metadata.gearType, 'amp-cab');
  assert.deepEqual(result.metadata.publicFacts, { tags: ['high-gain', 'clean'], makes: ['Marshall JCM800'], downloadsCount: 611, favoritesCount: 42,
    modelsCount: 3, createdAt: '2026-10-26T10:00:00Z', publishedAt: '2026-10-26T10:30:00+00:00' });
  assert.equal(JSON.stringify(result.metadata).includes(publicUrl), false);
});

test('API public facts reject unsafe counts, malformed dates and unknown metadata structures', () => {
  const result = parseToneApi({ ...tone, tags: ['bad\nlabel', { name: 'x'.repeat(151) }, { title: 'not a name' }], makes: { name: 'not an array' },
    downloads_count: -1, favorites_count: Infinity, models_count: 1.5, created_at: 'invalid', published_at: '2026-10-26T99:99:00Z',
  }, input);
  assert.deepEqual(result.metadata.publicFacts, { tags: [], makes: [] });
  const many = parseToneApi({ ...tone, tags: Array.from({ length: 50 }, (_, i) => `tag${i}`) }, input);
  assert.equal((many.metadata.publicFacts as { tags: string[] }).tags.length, 40);
});

test('official amp, cabinet and amp-cab gears set explicit acoustic roles without confirming installation', () => {
  for (const [gear, role] of [['amp', 'amp'], ['cab', 'cab'], ['amp-cab', 'amp_cab']] as const) {
    const result = parseToneApi({ ...tone, gear }, input);
    assert.equal(result.role, role); assert.equal(result.metadata.roleSource, 'tone3000-gear');
    assert.equal(result.metadata.installationVerified, false); assert.deepEqual(result.bindings, []);
    assert.notEqual(result.metadata.roleUserConfirmed, true);
  }
  for (const gear of [undefined, 'unknown', 'pedal', 'space', 'experimental']) {
    const result = parseToneApi({ ...tone, name: 'Marshall amplifier and cabinet', gear }, input);
    assert.equal(result.role, 'unknown'); assert.equal(result.metadata.roleSource, undefined);
  }
});

test('public hydration binds only exact public tone and allowlisted model files, without executing scripts', () => {
  assert.equal(publicToneModels(html(), input)[0].id, '123');
  for (const overrides of [{ id: 1 }, { is_public: false }, { is_deleted: true }]) assert.deepEqual(publicToneModels(html([model], overrides), input), []);
  for (const url of ['https://evil.test/file.nam', 'https://api.tone3000.com.evil.test/storage/v1/object/public/models/a.nam', 'https://api.tone3000.com/storage/v1/object/private/models/a.nam', 'http://api.tone3000.com/storage/v1/object/public/models/a.nam', publicUrl + '?token=untrusted']) {
    assert.deepEqual(publicToneModels(html([{ ...model, model_url: url }]), input), []);
  }
});

test('public hydration resolves bounded Flight model references without interpreting code', () => {
  const stream = `1:${JSON.stringify({ id: 90311, is_public: true, platform: 'nam', models: '$2' })}\n2:["$3"]\n3:${JSON.stringify(model)}\n`;
  const source = `<script>self.__next_f.push([1,${JSON.stringify(stream)}])</script>`;
  assert.equal(publicToneModels(source, input)[0].id, '123');
  assert.deepEqual(publicToneModels(source.replace('models\\\":\\\"$2', 'models\\\":\\\"$1'), input), []);
});

test('public hydration reads adjacent compact records and ignores malformed references', () => {
  const stream = `1:${JSON.stringify({ id: 90311, is_public: true, platform: 'nam', models: '$2' })}2:["$3"]3:${JSON.stringify(model)}`;
  const source = `<script>self.__next_f.push([1,${JSON.stringify(stream)}])</script>`;
  assert.equal(publicToneModels(source, input)[0].id, '123');
});

test('disconnected explicit provider never reads legacy credential or sends an authorization header', async () => {
  const calls: string[] = [];
  const result = await inspectToneAccess(input, { accessToken: async () => undefined, fetch: (async (url, options) => {
    calls.push(String(url)); assert.equal(new Headers(options?.headers).get('authorization'), null); return page();
  }) as typeof fetch });
  assert.deepEqual(calls, [input]);
  assert.equal(result.download, 'public-html'); assert.equal(result.authenticated, false);
  assert.equal(result.models[0].url, publicUrl);
});

test('public metadata remains usable when hydration changes and no file is inferred', async () => {
  const result = await inspectToneAccess(input, { accessToken: async () => undefined, fetch: (async () => page(html([]))) as typeof fetch });
  assert.equal(result.resource.name, 'Soldano'); assert.equal(result.download, 'authentication-required');
  assert.deepEqual(result.models, []);
});

test('authenticated NAM listing explicitly requests A2, traverses bounded pagination and hides model URLs', async () => {
  const calls: URL[] = [];
  const result = await inspectToneAccess(input, { accessToken: async () => token, fetch: (async (target, options) => {
    const url = new URL(String(target)); calls.push(url);
    assert.equal(new Headers(options?.headers).get('authorization'), `Bearer ${token}`);
    if (url.pathname.includes('/tones/')) return json(tone);
    assert.equal(url.searchParams.get('architecture'), '2');
    const id = Number(url.searchParams.get('page'));
    return json({ data: [{ ...model, id }], total_pages: 2 });
  }) as typeof fetch });
  assert.equal(calls.length, 3); assert.equal(result.mode, 'api');
  assert.deepEqual(result.models.map(item => item.id), ['1', '2']);
  assert.equal(result.models[0].url, undefined);
});

test('authenticated model download accepts observed filename route bound to exact model ID', async () => {
  const route = 'https://www.tone3000.com/api/v1/models/123/download/xm25r2p1qqq.nam';
  const urls: string[] = [];
  const options = { accessToken: async () => token, fetch: (async (target, init) => {
    const url = String(target); urls.push(url);
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
    if (url.includes('/tones/90311?')) return json(tone);
    if (url.includes('/api/v1/models?')) return json({ data: [{ ...model, model_url: route }], total_pages: 1 });
    assert.equal(url, route); return json({ architecture: 'SlimmableContainer', version: '0.7.0' });
  }) as typeof fetch };
  const access = await inspectToneAccess(input, options);
  assert.equal(access.models.length, 1); assert.equal(access.models[0].id, '123');
  assert.equal(access.models[0].url, undefined);
  const downloaded = await downloadToneModel(input, '123', options);
  assert.equal(downloaded.fileName, 'Clean _ lead.nam'); assert.equal(downloaded.modelId, '123');
  assert.equal(urls.filter(url => url === route).length, 1);
});

test('authenticated API permits one observed same-file public redirect without forwarding token', async () => {
  const route = 'https://www.tone3000.com/api/v1/models/123/download/test-model.nam';
  let initial = 0, followed = 0;
  const result = await downloadToneModel(input, '123', { accessToken: async () => token, fetch: (async (target, init) => {
    const url = String(target);
    if (url.includes('/tones/90311?')) return json(tone);
    if (url.includes('/api/v1/models?')) return json({ data: [{ ...model, model_url: route }], total_pages: 1 });
    if (url === route) {
      initial++; assert.equal(init?.redirect, 'manual'); assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
      return new Response(null, { status: 302, headers: { location: publicUrl } });
    }
    assert.equal(url, publicUrl); followed++; assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), null);
    return json({ architecture: 'SlimmableContainer' });
  }) as typeof fetch });
  assert.equal(initial, 1); assert.equal(followed, 1); assert.equal(result.modelId, '123');
});

test('API handoff refuses foreign hosts, private storage, renamed files, query URLs and further redirects', async () => {
  const route = 'https://www.tone3000.com/api/v1/models/123/download/test-model.nam';
  for (const [location, status] of [['https://evil.test/test-model.nam', 200],
    [publicUrl.replace('/public/', '/private/'), 200], [publicUrl.replace('test-model', 'different'), 200],
    [publicUrl + '?token=not-allowed', 200], [publicUrl, 302], [route, 200]] as const) {
    let followed = 0;
    await assert.rejects(downloadToneModel(input, '123', { accessToken: async () => token, fetch: (async (target, init) => {
      const url = String(target);
      if (url.includes('/tones/90311?')) return json(tone);
      if (url.includes('/api/v1/models?')) return json({ data: [{ ...model, model_url: route }], total_pages: 1 });
      if (url === route) return new Response(null, { status: 302, headers: { location } });
      followed++; assert.equal(url, publicUrl); assert.equal(new Headers(init?.headers).get('authorization'), null);
      return new Response(null, { status, headers: { location: publicUrl } });
    }) as typeof fetch }));
    assert.equal(followed, location === publicUrl ? 1 : 0);
  }
});

test('authenticated download paths reject mismatched IDs, arbitrary basenames and query credentials', async () => {
  for (const route of ['https://www.tone3000.com/api/v1/models/999/download/model.nam',
    'https://www.tone3000.com/api/v1/models/123/download/../model.nam',
    'https://www.tone3000.com/api/v1/models/123/download/dir/model.nam',
    'https://www.tone3000.com/api/v1/models/123/download/model.exe',
    'https://www.tone3000.com/api/v1/models/123/download/model.nam?token=not-allowed']) {
    const access = await inspectToneAccess(input, { accessToken: async () => token, fetch: (async target => {
      if (String(target).includes('/tones/90311?')) return json(tone);
      return json({ data: [{ ...model, model_url: route }], total_pages: 1 });
    }) as typeof fetch });
    assert.deepEqual(access.models, []);
  }
});

test('API denial falls back to public HTML without forwarding rejected credentials', async () => {
  const result = await inspectToneAccess(input, { accessToken: async () => token, fetch: (async (target, options) => {
    if (String(target).includes('/api/v1/')) return new Response('', { status: 401 });
    assert.equal(new Headers(options?.headers).get('authorization'), null); return page();
  }) as typeof fetch });
  assert.equal(result.apiStatus, 401); assert.equal(result.mode, 'public-html');
});

test('API metadata survives denied model listing when public HTML is unavailable', async () => {
  const result = await inspectToneAccess(input, { accessToken: async () => token, fetch: (async target => {
    if (String(target).includes('/tones/90311?')) return json(tone);
    return new Response('', { status: 403 });
  }) as typeof fetch });
  assert.equal(result.resource.name, 'Soldano'); assert.equal(result.mode, 'api');
  assert.equal(result.apiStatus, 403); assert.deepEqual(result.models, []);
  assert.equal(result.download, 'authentication-required');
});

test('token reflection cannot persist credential in imported metadata', async () => {
  const result = await importTone(input, { accessToken: async () => token, fetch: (async (target) => {
    if (String(target).includes('/api/v1/')) return json({ ...tone, description: token });
    return page();
  }) as typeof fetch });
  assert.equal(JSON.stringify(result).includes(token), false);
});

test('public download re-resolves selected ID, never sends rejected token and preserves provenance', async () => {
  let files = 0;
  const result = await downloadToneModel(input, '123', { accessToken: async () => token, fetch: (async (target, options) => {
    if (String(target).includes('/api/v1/')) return new Response('', { status: 401 });
    if (String(target) === input) return page();
    files++; assert.equal(String(target), publicUrl); assert.equal(new Headers(options?.headers).get('authorization'), null);
    assert.equal(options?.redirect, 'error'); return json({ architecture: 'WaveNet', weights: [0] });
  }) as typeof fetch });
  assert.equal(files, 1); assert.equal(result.fileName, 'Clean _ lead.nam');
  assert.equal(result.resource.id, 'tone3000:90311'); assert.equal(result.modelId, '123');
});

test('missing IDs, redirects, oversize headers and invalid NAM stop download', async () => {
  for (const response of [new Response('', { status: 302, headers: { location: 'https://evil.test/secret' } }), new Response('{}', { headers: { 'content-length': String(65 * 1024 * 1024) } }), new Response('[]')]) {
    await assert.rejects(downloadToneModel(input, '123', { accessToken: async () => undefined, fetch: (async target => String(target) === input ? page() : response) as typeof fetch }));
  }
  let calls = 0;
  await assert.rejects(downloadToneModel(input, '999', { accessToken: async () => undefined, fetch: (async () => { calls++; return page(); }) as typeof fetch }));
  assert.equal(calls, 1);
});

test('IR listing does not add NAM architecture filter', async () => {
  const result = await inspectToneAccess(input, { accessToken: async () => token, fetch: (async target => {
    const url = new URL(String(target));
    if (url.pathname.includes('/tones/')) return json({ ...tone, format: 'ir' });
    assert.equal(url.searchParams.has('architecture'), false);
    return json({ data: [{ ...model, model_url: publicUrl.replace('.nam', '.wav'), architecture_version: null }], total_pages: 1 });
  }) as typeof fetch });
  assert.equal(result.models[0].format, 'wav');
});

test('network download diagnostics never expose transport secrets', async () => {
  await assert.rejects(downloadToneModel(input, '123', { accessToken: async () => undefined, fetch: (async target => {
    if (String(target) === input) return page();
    throw new Error('private-transport-diagnostic');
  }) as typeof fetch }), error => error instanceof Error && error.message === 'Téléchargement TONE3000 impossible ou délai dépassé.');
});

test('a detail API 401 renews the saved token once and uses it for the replay and following listing', async () => {
  let refreshes = 0, details = 0, listings = 0;
  const result = await inspectToneAccess(input, { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return renewedToken; },
    fetch: (async (target, init) => {
      const url = new URL(String(target)); assert.equal(url.origin, 'https://www.tone3000.com'); assert.equal(init?.redirect, 'error');
      if (url.pathname.includes('/tones/')) {
        details++; assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${details === 1 ? token : renewedToken}`);
        return details === 1 ? new Response('', { status: 401 }) : json(tone);
      }
      listings++; assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${renewedToken}`);
      return json({ data: [model], total_pages: 1 });
    }) as typeof fetch });
  assert.equal(result.mode, 'api'); assert.equal(result.apiStatus, 200); assert.equal(result.models.length, 1);
  assert.equal(refreshes, 1); assert.equal(details, 2); assert.equal(listings, 1);
});

test('a listing API 401 renews once and replays the same A2 page before returning models', async () => {
  let refreshes = 0; const listed: Array<{ url: string; header: string | null }> = [];
  const result = await inspectToneAccess(input, { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return renewedToken; },
    fetch: (async (target, init) => {
      const url = String(target); if (url.includes('/tones/90311?')) return json(tone);
      listed.push({ url, header: new Headers(init?.headers).get('Authorization') });
      return listed.length === 1 ? new Response('', { status: 401 }) : json({ data: [model], total_pages: 1 });
    }) as typeof fetch });
  assert.equal(result.mode, 'api'); assert.equal(refreshes, 1); assert.equal(listed.length, 2);
  assert.equal(listed[0].url, listed[1].url); assert.equal(new URL(listed[1].url).searchParams.get('architecture'), '2');
  assert.equal(listed[0].header, `Bearer ${token}`); assert.equal(listed[1].header, `Bearer ${renewedToken}`);
});

test('an authenticated file 401 is replayed once with the renewed token and no detail or listing replay', async () => {
  const route = 'https://www.tone3000.com/api/v1/models/123/download/test-model.nam';
  let refreshes = 0, details = 0, listings = 0, files = 0;
  const result = await downloadToneModel(input, '123', { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return renewedToken; },
    fetch: (async (target, init) => {
      const url = String(target);
      if (url.includes('/tones/90311?')) { details++; return json(tone); }
      if (url.includes('/api/v1/models?')) { listings++; return json({ data: [{ ...model, model_url: route }], total_pages: 1 }); }
      assert.equal(url, route); files++; assert.equal(init?.redirect, 'manual');
      assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${files === 1 ? token : renewedToken}`);
      return files === 1 ? new Response('', { status: 401 }) : json({ architecture: 'SlimmableContainer', weights: [0] });
    }) as typeof fetch });
  assert.equal(result.modelId, '123'); assert.equal(refreshes, 1); assert.equal(details, 1); assert.equal(listings, 1); assert.equal(files, 2);
});

test('API permission or quota denial never refreshes, and public HTML or CDN 401 never starts OAuth recovery', async () => {
  for (const status of [403, 429]) {
    let refreshes = 0;
    const result = await inspectToneAccess(input, { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return renewedToken; },
      fetch: (async target => String(target).includes('/api/v1/') ? new Response('', { status }) : page()) as typeof fetch });
    assert.equal(result.mode, 'public-html'); assert.equal(result.apiStatus, status); assert.equal(refreshes, 0);
  }
  for (const denied of ['html', 'cdn']) {
    let refreshes = 0;
    await assert.rejects(downloadToneModel(input, '123', { accessToken: async () => undefined, refreshAccessToken: async () => { refreshes++; return renewedToken; },
      fetch: (async (target, init) => {
        assert.equal(new Headers(init?.headers).get('Authorization'), null);
        return String(target) === input && denied === 'cdn' ? page() : new Response('', { status: 401 });
      }) as typeof fetch }));
    assert.equal(refreshes, 0);
  }
});

test('a repeated detail 401 stops after one recovery and keeps the public fallback credential-free', async () => {
  let refreshes = 0, details = 0, pages = 0;
  const result = await inspectToneAccess(input, { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return renewedToken; },
    fetch: (async (target, init) => {
      if (String(target).includes('/api/v1/')) { details++; return new Response('', { status: 401 }); }
      pages++; assert.equal(String(target), input); assert.equal(new Headers(init?.headers).get('Authorization'), null); return page();
    }) as typeof fetch });
  assert.equal(refreshes, 1); assert.equal(details, 2); assert.equal(pages, 1); assert.equal(result.mode, 'public-html'); assert.equal(result.apiStatus, 401);
});

test('detail and file reads share a single recovery budget rather than refreshing once per endpoint', async () => {
  const route = 'https://www.tone3000.com/api/v1/models/123/download/test-model.nam';
  let refreshes = 0, details = 0, files = 0;
  await assert.rejects(downloadToneModel(input, '123', { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return renewedToken; },
    fetch: (async target => {
      const url = String(target);
      if (url.includes('/tones/90311?')) return ++details === 1 ? new Response('', { status: 401 }) : json(tone);
      if (url.includes('/api/v1/models?')) return json({ data: [{ ...model, model_url: route }], total_pages: 1 });
      assert.equal(url, route); files++; return new Response('', { status: 401 });
    }) as typeof fetch }), /Téléchargement TONE3000 indisponible/);
  assert.equal(refreshes, 1); assert.equal(details, 2); assert.equal(files, 1);
});

test('failed renewal does not retry the API or expose callback diagnostics before public fallback', async () => {
  for (const fail of [false, true]) {
    let details = 0, refreshes = 0;
    const result = await inspectToneAccess(input, { accessToken: async () => token, refreshAccessToken: async () => {
      refreshes++; if (fail) throw new Error(`private refresh diagnostic ${token}`); return undefined;
    }, fetch: (async target => String(target).includes('/api/v1/') ? (details++, new Response('', { status: 401 })) : page()) as typeof fetch });
    assert.equal(result.mode, 'public-html'); assert.equal(details, 1); assert.equal(refreshes, 1);
    assert.ok(!JSON.stringify(result).includes(token)); assert.ok(!JSON.stringify(result).includes('private refresh diagnostic'));
  }
});

test('renewed credentials are protected against reflection in both API metadata and downloaded files', async () => {
  let details = 0;
  const imported = await importTone(input, { accessToken: async () => token, refreshAccessToken: async () => renewedToken,
    fetch: (async target => {
      if (String(target).includes('/api/v1/')) return ++details === 1 ? new Response('', { status: 401 }) : json({ ...tone, description: renewedToken });
      return page();
    }) as typeof fetch });
  assert.ok(!JSON.stringify(imported).includes(renewedToken));
  const route = 'https://www.tone3000.com/api/v1/models/123/download/test-model.nam'; let files = 0;
  await assert.rejects(downloadToneModel(input, '123', { accessToken: async () => token, refreshAccessToken: async () => renewedToken,
    fetch: (async target => {
      const url = String(target);
      if (url.includes('/tones/90311?')) return json(tone);
      if (url.includes('/api/v1/models?')) return json({ data: [{ ...model, model_url: route }], total_pages: 1 });
      files++; return files === 1 ? new Response('', { status: 401 }) : json({ architecture: 'WaveNet', reflected: renewedToken });
    }) as typeof fetch }), /Fichier TONE3000 invalide/);
  assert.equal(files, 2);
});
