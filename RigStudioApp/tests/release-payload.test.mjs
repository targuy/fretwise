import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPackage } from '@electron/asar';
import { hash, inside, provenancePath, verifyPayload, writeBuildProvenance } from '../scripts/release-payload.mjs';

const artifacts = resolve(import.meta.dirname, '../artifacts');
const gitSha = '1234567890123456789012345678901234567890';
const actions = ['reaperStatus', 'reaperLaunch', 'reaperCatalog', 'reaperCreate', 'reaperCreateFromToneRig', 'reaperCommand',
  'reaperSave', 'reaperOpen', 'reaperShowBridge', 'valeton.resource.delete.preview', 'valeton.resource.delete.apply', 'aiUsage'];

async function fixture(t, modify = () => {}) {
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(join(artifacts, 'release-payload-test-'));
  t.after(async () => { inside(artifacts, directory); await rm(directory, { recursive: true, force: true }); });
  const resources = join(directory, 'resources'), app = join(directory, 'app');
  const appFiles = {
    'package.json': JSON.stringify({ version: '0.4.19' }),
    'dist-electron/main.mjs': actions.join('\n'),
    'dist-electron/preload.cjs': actions.join('\n'),
    'dist/assets/app.js': 'PC · REAPER data-reaper-workspace data-view data-ai-usage data-ai-usage-latest',
  };
  const bridge = "if action == 'loadTonePreset' then return {} end", worker = 'fixture worker';
  const sharedCore = { path: 'src/fretwise', tree: 'c'.repeat(40), dirty: false };
  const sourceFiles = { 'pixi.lock': hash('lock'),
    'native/gp150_resource_delete.py': hash('delete source'), 'resources/reaper/bridge.lua': hash(bridge) };
  const provenance = { schema: 'rigstudio.app-build.v1', version: '0.4.19', gitSha, sourceDirty: false,
    sharedCore: { ...sharedCore }, sourceFiles, reaperBridgeSha256: hash(bridge), applicationFiles: Object.fromEntries(Object.entries(appFiles)
      .filter(([name]) => name !== 'package.json').map(([name, bytes]) => [name, hash(bytes)])) };
  const native = { schema: 'rigstudio.native-build.v1', sharedCore: { ...sharedCore, commit: gitSha },
    pixiLockSha256: sourceFiles['pixi.lock'], sourceInputs: { 'native/gp150_resource_delete.py': sourceFiles['native/gp150_resource_delete.py'] },
    files: [{ path: 'headrush-worker.exe', bytes: Buffer.byteLength(worker), sha256: hash(worker) }] };
  const state = { appFiles, provenance, native, bridge, includeProvenance: true };
  modify(state);
  if (state.includeProvenance) appFiles[provenancePath] = JSON.stringify(provenance);
  for (const [name, bytes] of Object.entries(appFiles)) {
    const path = inside(app, name); await mkdir(resolve(path, '..'), { recursive: true }); await writeFile(path, bytes);
  }
  await mkdir(join(resources, 'native'), { recursive: true });
  await mkdir(join(resources, 'reaper'), { recursive: true });
  await writeFile(join(resources, 'native/headrush-worker.exe'), worker);
  await writeFile(join(resources, 'native/build-manifest.json'), JSON.stringify(native));
  await writeFile(join(resources, 'reaper/bridge.lua'), state.bridge);
  await createPackage(app, join(resources, 'app.asar'));
  return resources;
}

test('release payload verifies PC workspace, committed provenance and GP-150 deletion', async t => {
  const resources = await fixture(t);
  const result = await verifyPayload(resources, { expectedVersion: '0.4.19', expectedGitSha: gitSha });
  assert.equal(result.pcWorkspaceIncluded, true);
  assert.equal(result.toneRigTransferIncluded, true);
  assert.equal(result.gp150DeletionIncluded, true);
  assert.equal(result.aiUsageIncluded, true);
  assert.equal(result.gitSha, gitSha);
});

test('release payload rejects a bridge changed after application build', async t => {
  const resources = await fixture(t);
  await writeFile(join(resources, 'reaper/bridge.lua'), '-- different bridge');
  await assert.rejects(verifyPayload(resources), /REAPER bridge differs/);
});

test('release payload rejects missing PC navigation even when renderer hash agrees', async t => {
  const resources = await fixture(t, state => {
    state.appFiles['dist/assets/app.js'] = 'data-reaper-workspace data-view data-ai-usage data-ai-usage-latest';
    state.provenance.applicationFiles['dist/assets/app.js'] = hash(state.appFiles['dist/assets/app.js']);
  });
  await assert.rejects(verifyPayload(resources), /Missing PC workspace\/navigation/);
});

test('release payload requires AI cost IPC and visible history even when hashes agree', async t => {
  for (const name of ['dist-electron/main.mjs', 'dist-electron/preload.cjs']) {
    const resources = await fixture(t, state => {
      state.appFiles[name] = actions.filter(action => action !== 'aiUsage').join('\n');
      state.provenance.applicationFiles[name] = hash(state.appFiles[name]);
    });
    await assert.rejects(verifyPayload(resources), /Missing AI cost history (?:handler|IPC)/);
  }
  const missingUi = await fixture(t, state => {
    state.appFiles['dist/assets/app.js'] = 'PC · REAPER data-reaper-workspace data-view data-ai-usage';
    state.provenance.applicationFiles['dist/assets/app.js'] = hash(state.appFiles['dist/assets/app.js']);
  });
  await assert.rejects(verifyPayload(missingUi), /Missing AI cost presentation: data-ai-usage-latest/);
});

test('release payload requires native TONE rig transfer in both main and preload', async t => {
  for (const name of ['dist-electron/main.mjs', 'dist-electron/preload.cjs']) {
    const resources = await fixture(t, state => {
      state.appFiles[name] = actions.filter(action => action !== 'reaperCreateFromToneRig').join('\n');
      state.provenance.applicationFiles[name] = hash(state.appFiles[name]);
    });
    await assert.rejects(verifyPayload(resources), /Missing REAPER (?:handler|IPC): reaperCreateFromToneRig/);
  }
});

test('release payload requires Lua TONE preset loader even when bridge provenance agrees', async t => {
  const resources = await fixture(t, state => {
    state.bridge = '-- previous bridge without native preset loader';
    state.provenance.reaperBridgeSha256 = hash(state.bridge);
    state.provenance.sourceFiles['resources/reaper/bridge.lua'] = hash(state.bridge);
  });
  await assert.rejects(verifyPayload(resources), /Missing Lua TONE3000 preset loader/);
});

test('release payload rejects uncommitted sources and wrong Git identity', async t => {
  const dirty = await fixture(t, state => { state.provenance.sourceDirty = true; });
  await assert.rejects(verifyPayload(dirty), /committed application sources/);
  const clean = await fixture(t);
  await assert.rejects(verifyPayload(clean, { expectedGitSha: '0'.repeat(40) }), /Git SHA mismatch/);
});

test('release payload requires one committed FretWise engine for worker and application', async t => {
  const unidentified = await fixture(t, state => { delete state.native.sharedCore; });
  await assert.rejects(verifyPayload(unidentified), /does not identify its FretWise engine/);
  const dirtyWorker = await fixture(t, state => { state.native.sharedCore.dirty = true; });
  await assert.rejects(verifyPayload(dirtyWorker), /Native worker must be built from the committed FretWise engine/);
  const dirtyApp = await fixture(t, state => { state.provenance.sharedCore.dirty = true; });
  await assert.rejects(verifyPayload(dirtyApp), /Release must be built from the committed FretWise engine/);
  const missingApp = await fixture(t, state => { state.provenance.sharedCore = null; });
  await assert.rejects(verifyPayload(missingApp), /Release must be built from the committed FretWise engine/);
  const different = await fixture(t, state => { state.native.sharedCore.tree = 'd'.repeat(40); });
  await assert.rejects(verifyPayload(different), /different FretWise engines/);
});

test('release payload rejects stale native source and missing deletion module', async t => {
  const stale = await fixture(t, state => { state.native.sourceInputs['native/gp150_resource_delete.py'] = '0'.repeat(64); });
  await assert.rejects(verifyPayload(stale), /Stale native build input/);
  const missing = await fixture(t, state => { delete state.native.sourceInputs['native/gp150_resource_delete.py']; });
  await assert.rejects(verifyPayload(missing), /must include GP-150 deletion/);
});

test('release payload rejects corrupted native files', async t => {
  const resources = await fixture(t);
  await writeFile(join(resources, 'native/headrush-worker.exe'), 'changed worker');
  await assert.rejects(verifyPayload(resources), /Native (?:size|hash) mismatch/);
});

test('release payload rejects private data accidentally packaged', async t => {
  for (const name of ['settings.json', 'ai-usage/history.json', 'ai-usage.json']) {
    const resources = await fixture(t, state => { state.appFiles[name] = '{}'; });
    await assert.rejects(verifyPayload(resources), /Personal data/);
  }
});

test('rollback baseline permits legacy provenance absence without certifying PC release', async t => {
  const resources = await fixture(t, state => {
    state.includeProvenance = false;
    for (const name of ['dist-electron/main.mjs', 'dist-electron/preload.cjs']) state.appFiles[name] = actions.filter(action => !action.startsWith('reaper')).join('\n');
  });
  const result = await verifyPayload(resources, { requirePc: false });
  assert.equal(result.pcWorkspaceIncluded, false);
  assert.equal(result.toneRigTransferIncluded, false);
  assert.equal(result.aiUsageIncluded, false);
  assert.equal(result.gitSha, null);
  await assert.rejects(verifyPayload(resources), /Missing REAPER handler/);
});

test('native manifest cannot cause reads outside native payload', async t => {
  const resources = await fixture(t, state => { state.native.files[0].path = '../outside.exe'; });
  await assert.rejects(verifyPayload(resources), /Unsafe payload path/);
});

test('build provenance records actual Git identity, relative source hashes and dirty state', async t => {
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(join(artifacts, 'release-payload-git-test-'));
  t.after(async () => { inside(artifacts, directory); await rm(directory, { recursive: true, force: true }); });
  const git = args => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const sourceFiles = { 'package.json': '{"version":"0.4.19"}', '.gitignore': 'dist/\ndist-electron/\n',
    'resources/reaper/bridge.lua': '-- original bridge' };
  for (const [name, bytes] of Object.entries(sourceFiles)) {
    const path = inside(directory, name); await mkdir(resolve(path, '..'), { recursive: true }); await writeFile(path, bytes);
  }
  await mkdir(join(directory, 'dist'), { recursive: true });
  await mkdir(join(directory, 'dist-electron'), { recursive: true });
  await writeFile(join(directory, 'dist/index.html'), '<html></html>');
  await writeFile(join(directory, 'dist-electron/main.mjs'), '// bundle');
  git(['init', '--quiet']); git(['add', '.']);
  git(['-c', 'user.name=Release fixture', '-c', 'user.email=release-fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture']);
  const clean = await writeBuildProvenance(directory);
  assert.equal(clean.gitSha, git(['rev-parse', 'HEAD']));
  assert.equal(clean.sourceDirty, false);
  assert.equal(clean.sourceFiles['resources/reaper/bridge.lua'], hash(sourceFiles['resources/reaper/bridge.lua']));
  assert.equal(clean.applicationFiles['dist-electron/main.mjs'], hash('// bundle'));
  assert.equal(clean.applicationFiles[provenancePath], undefined);
  assert.equal(clean.sharedCore, null); // this fixture repository carries no FretWise engine
  await mkdir(join(directory, 'src/fretwise'), { recursive: true });
  await writeFile(join(directory, 'src/fretwise/__init__.py'), '');
  git(['add', '.']);
  git(['-c', 'user.name=Release fixture', '-c', 'user.email=release-fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'engine']);
  const engine = (await writeBuildProvenance(directory)).sharedCore;
  assert.deepEqual(engine, { path: 'src/fretwise', tree: git(['rev-parse', 'HEAD:src/fretwise']), dirty: false });
  await writeFile(join(directory, 'src/fretwise/__init__.py'), '# edited');
  assert.equal((await writeBuildProvenance(directory)).sharedCore.dirty, true);
  await writeFile(join(directory, 'src/fretwise/__init__.py'), '');
  await writeFile(join(directory, 'resources/reaper/bridge.lua'), '-- edited bridge');
  assert.equal((await writeBuildProvenance(directory)).sourceDirty, true);
});
