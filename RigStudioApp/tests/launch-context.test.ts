import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import {
  buildLaunchUrl, parseLaunchUrl, LaunchContextQueue,
  LAUNCH_FIELD_LIMITS, MAX_LAUNCH_URL_LENGTH,
} from '../src/launch-context.js';
import type { LaunchContext, LaunchContextInput } from '../src/launch-context.js';

const context = (overrides: Partial<LaunchContext> = {}): LaunchContext => ({
  action: 'create', artist: 'AC/DC', title: 'L’été & le blues ?', genre: 'Rock',
  description: 'Son clair + délai / solo #2', origin: '', filename: '', expectedRevision: 0, ...overrides,
});

interface BrowserLauncher {
  RIG_STUDIO_LIMITS: typeof LAUNCH_FIELD_LIMITS;
  buildRigStudioUrl(action: string, context?: Record<string, unknown>): string;
}

async function browserLauncher(): Promise<BrowserLauncher> {
  const source = await readFile(new URL('../../src/fretwise/web/static/js/rig-studio.js', import.meta.url));
  return import('data:text/javascript;base64,' + source.toString('base64')) as Promise<BrowserLauncher>;
}

test('actual FretWise browser builder and Electron parser share their text contract', async () => {
  const browser = await browserLauncher();
  assert.deepEqual(browser.RIG_STUDIO_LIMITS, LAUNCH_FIELD_LIMITS);
  for (const action of ['create', 'search'] as const) {
    const original = context({ action });
    assert.deepEqual(parseLaunchUrl(browser.buildRigStudioUrl(action, { ...original })), original);
  }
  assert.equal(browser.buildRigStudioUrl('library', { ...context() }), 'rigstudio://fretwise/library');
  assert.throws(() => browser.buildRigStudioUrl('apply', { confirm: true }));
});

test('actual browser URLs with maximal CJK and emoji stay parseable and preserve song identity', async () => {
  const browser = await browserLauncher();
  const identity = { artist: '界'.repeat(200), title: '語'.repeat(200), genre: '音'.repeat(120) };
  for (const description of ['音'.repeat(2000), '🎸'.repeat(1000)]) {
    const url = browser.buildRigStudioUrl('create', { ...identity, description });
    assert.ok(url.length <= MAX_LAUNCH_URL_LENGTH, `URL budget exceeded: ${url.length}`);
    const parsed = parseLaunchUrl(url);
    assert.ok(parsed, 'The real Electron parser must accept the browser-produced URL.');
    assert.deepEqual({ artist: parsed.artist, title: parsed.title, genre: parsed.genre }, identity);
    assert.ok(parsed.description.length > 0 && parsed.description.length < description.length);
    assert.ok(description.startsWith(parsed.description), 'Only optional description may be shortened.');
    assert.doesNotThrow(() => encodeURIComponent(parsed.description));
  }
  const splitPair = parseLaunchUrl(browser.buildRigStudioUrl('search', {
    artist: '🎸'.repeat(200), title: 'x'.repeat(199) + '🎸',
  }));
  assert.ok(splitPair);
  assert.equal(splitPair.artist, '🎸'.repeat(100));
  assert.equal(splitPair.title, 'x'.repeat(199));
});

test('actual browser builder removes dirty Unicode and controls before strict Electron parsing', async () => {
  const browser = await browserLauncher();
  const url = browser.buildRigStudioUrl('search', {
    artist: ' \u0000AC/DC\u007f\ud800\ufffd ', title: 'Song\n\tTitle\udc00',
    genre: 'Roc\ufffdk', description: 'Tone\u0000%20#? & +\ud800',
    token: 'DO-NOT-TRANSFER', path: 'C:/private/file', action: 'apply', confirm: true,
  });
  assert.deepEqual(parseLaunchUrl(url), context({
    action: 'search', artist: 'AC/DC', title: 'Song  Title', genre: 'Rock',
    description: 'Tone %20#? & +',
  }));
  assert.ok(!url.includes('DO-NOT-TRANSFER') && !url.includes('private'));
});

test('FretWise musical context round-trips as text, including URL metacharacters', () => {
  const original = context();
  const url = buildLaunchUrl(original);
  assert.match(url, /^rigstudio:\/\/fretwise\/create\?/);
  assert.ok(!url.includes('#2'));
  assert.deepEqual(parseLaunchUrl(url), original);
  assert.deepEqual(parseLaunchUrl('rigstudio://fretwise/library'), context({
    action: 'library', artist: '', title: '', genre: '', description: '',
  }));
  assert.equal(buildLaunchUrl({ action: 'search' }), 'rigstudio://fretwise/search');
});

test('all supported actions carry context without invoking an operation', () => {
  for (const action of ['create', 'search', 'library'] as const) {
    assert.deepEqual(parseLaunchUrl(buildLaunchUrl(context({ action }))), context({ action }));
  }
});

test('external URLs cannot select commands, paths, origins, credentials or extra fields', () => {
  const invalid = [
    '', 'https://fretwise/create', 'rigstudio://other/create',
    'rigstudio://fretwise/apply', 'rigstudio://fretwise/generate',
    'rigstudio://fretwise/create/', 'rigstudio://fretwise/%63reate',
    'rigstudio://fretwise/search/../create', 'rigstudio://fretwise\\create',
    'rigstudio://user:password@fretwise/create', 'rigstudio://fretwise:123/create',
    'rigstudio://fretwise/create#fragment',
    'rigstudio://fretwise/create?title=A&title=B',
    'rigstudio://fretwise/create?title=A&%74itle=B',
    'rigstudio://fretwise/create?url=https%3A%2F%2Flocalhost',
    'rigstudio://fretwise/create?apiKey=SECRET',
    'rigstudio://fretwise/create?__proto__=x',
    'rigstudio://fretwise/create?confirm=true',
    'rigstudio://fretwise/create?title=unencoded space',
    'rigstudio://fretwise/create?title=%00', 'rigstudio://fretwise/create?title=%7f',
    'rigstudio://fretwise/create?title=%0A', 'rigstudio://fretwise/create?title=%',
    'rigstudio://fretwise/create?title=%ZZ', 'rigstudio://fretwise/create?title=%C0%AF',
    'rigstudio://fretwise/create?title=%ED%A0%80',
    'rigstudio://fretwise/create?title=bad\ntext',
  ];
  for (const raw of invalid) {
    assert.equal(parseLaunchUrl(raw), null, raw);
  }
});

test('per-field and URL budgets reject input before retaining it', () => {
  for (const [field, maximum] of Object.entries(LAUNCH_FIELD_LIMITS)) {
    const good = context({ [field]: 'x'.repeat(maximum) });
    assert.deepEqual(parseLaunchUrl(buildLaunchUrl(good)), good);
    assert.throws(() => buildLaunchUrl(context({ [field]: 'x'.repeat(maximum + 1) })));
    assert.equal(parseLaunchUrl(`rigstudio://fretwise/create?${field}=${'x'.repeat(maximum + 1)}`), null);
  }
  assert.equal(parseLaunchUrl('x'.repeat(MAX_LAUNCH_URL_LENGTH + 1)), null);
  assert.throws(() => buildLaunchUrl(context({ description: '界'.repeat(2000) })));
  assert.throws(() => buildLaunchUrl({ action: 'generate' } as unknown as LaunchContextInput));
  assert.throws(() => buildLaunchUrl({ action: 'create', title: '\ud800' }));
  assert.throws(() => buildLaunchUrl({ action: 'create', title: 'hidden\u0000text' }));
  assert.throws(() => buildLaunchUrl({ action: 'create', title: null } as unknown as LaunchContextInput));
});

test('queue retains cold-start and later-instance URLs FIFO until UI readiness', () => {
  const queue = new LaunchContextQueue();
  assert.equal(queue.consume(), null);
  queue.acceptArguments(['RigStudio.exe', '--unused', buildLaunchUrl(context())]);
  assert.equal(queue.acceptUrl('rigstudio://fretwise/apply?confirm=true'), false);
  queue.acceptArguments(['RigStudio.exe', buildLaunchUrl(context({ action: 'search', title: 'Second' }))]);
  assert.deepEqual(queue.consume(), context());
  assert.deepEqual(queue.consume(), context({ action: 'search', title: 'Second' }));
  assert.equal(queue.consume(), null);
});

test('queue is bounded without replacing pending requests', () => {
  const queue = new LaunchContextQueue();
  for (let index = 0; index < 8; index++) {
    assert.equal(queue.acceptUrl(buildLaunchUrl(context({ title: String(index) }))), true);
  }
  assert.equal(queue.acceptUrl(buildLaunchUrl(context({ title: 'overflow' }))), false);
  for (let index = 0; index < 8; index++) assert.equal(queue.consume()?.title, String(index));
  assert.equal(queue.consume(), null);
});

test('real bundled preload exposes only a read-only launch-context consume command', async () => {
  const output = await build({ entryPoints: ['electron/preload.ts'], bundle: true,
    platform: 'node', format: 'cjs', external: ['electron'], write: false });
  let exposed: { call(action: string): Promise<unknown> } | undefined;
  const calls: string[] = [];
  runInNewContext(output.outputFiles[0].text, { require: (name: string) => {
    assert.equal(name, 'electron');
    return { contextBridge: { exposeInMainWorld: (_name: string, api: typeof exposed) => { exposed = api; } },
      ipcRenderer: { invoke: (_channel: string, action: string) => {
        calls.push(action); return Promise.resolve(context());
      } } };
  } });
  assert.ok(exposed);
  assert.deepEqual(await exposed.call('consumeLaunchContext'), context());
  await assert.rejects(exposed.call('acceptLaunchUrl'), /Action inconnue/);
  assert.deepEqual(calls, ['consumeLaunchContext']);
});
