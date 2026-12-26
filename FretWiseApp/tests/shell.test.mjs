import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { linkTarget, permissionAllowed, serverEnvironment } from '../electron/policy.mjs';
import { startServer } from '../electron/server.mjs';

const ORIGIN = 'http://127.0.0.1:47821';

test('links lead to FretWise, Rig Studio or the browser, nowhere else', () => {
  assert.equal(linkTarget(`${ORIGIN}/static/hand_viz.html`, ORIGIN), 'app');
  assert.equal(linkTarget('rigstudio://fretwise/create?artist=AC%2FDC&title=T.N.T.', ORIGIN), 'rigstudio');
  assert.equal(linkTarget('rigstudio://fretwise/library', ORIGIN), 'rigstudio');
  assert.equal(linkTarget('https://www.songsterr.com/', ORIGIN), 'web');
  for (const url of ['rigstudio://other/create', 'rigstudio://fretwise/apply', 'http://127.0.0.1:1/', 'http://example.com/',
    'file:///C:/Windows/System32/calc.exe', 'ms-settings:', 'javascript:alert(1)', 'nonsense']) {
    assert.equal(linkTarget(url, ORIGIN), 'blocked', url);
  }
});

test('page gets the microphone and the clipboard, not the camera or location', () => {
  assert.equal(permissionAllowed('media', `${ORIGIN}/`, ORIGIN, { mediaTypes: ['audio'] }), true);
  assert.equal(permissionAllowed('media', ORIGIN, ORIGIN, { mediaType: 'audio' }), true);
  assert.equal(permissionAllowed('clipboard-sanitized-write', ORIGIN, ORIGIN), true);
  assert.equal(permissionAllowed('media', ORIGIN, ORIGIN, { mediaTypes: ['audio', 'video'] }), false);
  assert.equal(permissionAllowed('media', ORIGIN, ORIGIN, { mediaTypes: [] }), false);
  assert.equal(permissionAllowed('geolocation', ORIGIN, ORIGIN), false);
  assert.equal(permissionAllowed('media', 'https://example.com/', ORIGIN, { mediaTypes: ['audio'] }), false);
});

test('development settings do not reach the installed server', () => {
  assert.deepEqual(serverEnvironment({ Path: 'x', FRETWISE_PARTITIONS_DIR: 'y', PYTHONPATH: 'z' }), { Path: 'x' });
});

async function run(script, onExit = () => undefined) {
  const directory = await mkdtemp(join(tmpdir(), 'fretwise-shell-'));
  const log = join(directory, 'logs/server.log');
  try { return { log, server: await startServer({ command: process.execPath, args: ['-e', script], cwd: directory, log, onExit }) }; }
  catch (error) { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); throw error; }
}

test('server announces its port and stops when its input closes', async () => {
  let unexpected = false;
  const { server, log } = await run(`console.error('journal'); console.log('noise');
    console.log(JSON.stringify({event: 'ready', port: 4321}));
    process.stdin.resume(); process.stdin.on('end', () => process.exit(0));`, () => { unexpected = true; });
  assert.equal(server.origin, 'http://127.0.0.1:4321');
  server.stop();
  await new Promise(done => setTimeout(done, 500));
  assert.equal(unexpected, false);
  assert.match(await readFile(log, 'utf8'), /journal/);
});

test('server failure at start is reported with its cause', async () => {
  await assert.rejects(run(`console.log(JSON.stringify({event: 'error', message: 'modèles absents'})); process.stdin.resume();
    process.stdin.on('end', () => process.exit(1));setTimeout(() => process.exit(1), 300)`), /modèles absents/);
  await assert.rejects(run('process.exit(3)'), /code 3/);
});

test('server lost while running is reported', async () => {
  const code = await new Promise((resolve, reject) => {
    run(`console.log(JSON.stringify({event: 'ready', port: 1})); setTimeout(() => process.exit(7), 300);`, resolve).catch(reject);
  });
  assert.equal(code, 7);
});
