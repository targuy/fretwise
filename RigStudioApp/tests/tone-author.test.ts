import assert from 'node:assert/strict';
import test from 'node:test';
import { readToneAuthor } from '../electron/tone3000.js';

const token = 'qa-opaque-user-access-token-123456';
const url = 'https://www.tone3000.com/tones/amp-123';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('author refresh reads only tone metadata even for a large pack, never requests models or file bytes', async () => {
  const calls: string[] = [];
  const result = await readToneAuthor(url, { accessToken: async () => token, fetch: (async target => {
    calls.push(String(target)); assert.match(String(target), /\/tones\/123\?/);
    return json({ id: 123, title: 'Amp', description: 'All captures calibrated to 18 dBu.', format: 'nam', models_count: 1500 });
  }) as typeof fetch });
  assert.equal(calls.length, 1); assert.equal(result.metadata.publicFacts && (result.metadata.publicFacts as { modelsCount: number }).modelsCount, 1500);
  assert.equal(result.description, 'All captures calibrated to 18 dBu.');
});

test('an expired author read renews once and retries only the same authenticated tone URL', async () => {
  let calls = 0, refreshes = 0;
  await readToneAuthor(url, { accessToken: async () => token, refreshAccessToken: async () => { refreshes++; return `${token}-fresh`; },
    fetch: (async (target, init) => {
      calls++; assert.match(String(target), /\/tones\/123\?/);
      assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}${calls === 1 ? '' : '-fresh'}`);
      return calls === 1 ? json({}, 401) : json({ id: 123, title: 'Amp', description: 'Input gain -4 dB.', format: 'nam' });
    }) as typeof fetch });
  assert.equal(calls, 2); assert.equal(refreshes, 1);
});
