/** Read-only payload checks shared by release and installed-application verification. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { extractFile, listPackage } from '@electron/asar';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const provenancePath = 'dist-electron/build-provenance.json';
const reaperActions = ['reaperStatus', 'reaperLaunch', 'reaperCatalog', 'reaperCreate',
  'reaperCreateFromToneRig', 'reaperCommand', 'reaperSave', 'reaperOpen', 'reaperShowBridge'];
const deleteActions = ['valeton.resource.delete.preview', 'valeton.resource.delete.apply'];

export function inside(directory, name) {
  assert.equal(typeof name, 'string');
  const path = resolve(directory, name), rel = relative(resolve(directory), path);
  assert.ok(rel && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\') && !isAbsolute(rel), `Unsafe payload path: ${name}`);
  return path;
}

export async function files(directory, prefix = '') {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await files(join(directory, entry.name), name));
    else if (entry.isFile()) result.push(name);
    else throw new Error(`Unexpected payload entry: ${name}`);
  }
  return result.sort();
}

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true }).trimEnd();
}

/**
 * Identity of the FretWise engine the native worker imports from the repository's
 * single source tree. Null when the application is not inside that repository.
 */
export function sharedCoreIdentity(root) {
  const path = 'src/fretwise';
  try {
    const top = git(root, ['rev-parse', '--show-toplevel']);
    const tree = execFileSync('git', ['-C', top, 'rev-parse', '--verify', '--quiet', `HEAD:${path}`],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const status = git(top, ['status', '--porcelain=v1', '--untracked-files=normal', '--', path]);
    return { path, tree, dirty: status.length > 0 };
  } catch { return null; }
}

export async function writeBuildProvenance(root) {
  const packageInfo = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const sourceNames = new Set([
    ...git(root, ['ls-files', '-z', '--', '.']).split('\0'),
    ...git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.']).split('\0'),
  ].filter(Boolean));
  const sourceFiles = {}, applicationFiles = {};
  for (const name of [...sourceNames].sort()) sourceFiles[name] = hash(await readFile(inside(root, name)));
  for (const directory of ['dist', 'dist-electron']) {
    for (const name of await files(join(root, directory))) {
      const path = `${directory}/${name}`;
      if (path !== provenancePath) applicationFiles[path] = hash(await readFile(join(root, path)));
    }
  }
  const sourceStatus = git(root, ['status', '--porcelain=v1', '--untracked-files=normal', '--', '.']);
  const record = { schema: 'rigstudio.app-build.v1', version: packageInfo.version,
    builtAt: new Date().toISOString(), gitSha: git(root, ['rev-parse', 'HEAD']),
    sourceDirty: sourceStatus.length > 0, sharedCore: sharedCoreIdentity(root), sourceFiles, applicationFiles,
    reaperBridgeSha256: hash(await readFile(join(root, 'resources/reaper/bridge.lua'))) };
  await writeFile(join(root, provenancePath), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export async function compareDirectories(expected, actual) {
  const names = await files(expected);
  for (const name of names) assert.equal(hash(await readFile(inside(actual, name))),
    hash(await readFile(inside(expected, name))), `Installed/release mismatch: ${name}`);
  return names.length;
}

export async function verifyPayload(resources, { expectedVersion, expectedGitSha, requirePc = true, requireAiUsage = requirePc } = {}) {
  const archive = join(resources, 'app.asar');
  const names = listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
  const readArchive = name => extractFile(archive, join(...name.split('/')));
  const packaged = JSON.parse(readArchive('package.json').toString('utf8'));
  if (expectedVersion) assert.equal(packaged.version, expectedVersion, 'Packaged version mismatch');
  assert.ok(!names.some(name => /(?:^|\/)(?:library\.sqlite(?:-wal|-shm)?|settings\.json|ai-credentials\.json|ai-usage(?:\.json)?|artifacts)(?:\/|$)/.test(name)), 'Personal data must not be packaged');
  const main = readArchive('dist-electron/main.mjs').toString('utf8');
  const preload = readArchive('dist-electron/preload.cjs').toString('utf8');
  const renderer = names.filter(name => name.startsWith('dist/') && name.endsWith('.js'))
    .map(name => readArchive(name).toString('utf8')).join('\n');
  for (const action of deleteActions) {
    assert.ok(main.includes(action), `Missing GP-150 deletion handler: ${action}`);
    assert.ok(preload.includes(action), `Missing GP-150 deletion IPC: ${action}`);
  }
  if (requireAiUsage) {
    assert.ok(main.includes('aiUsage'), 'Missing AI cost history handler: aiUsage');
    assert.ok(preload.includes('aiUsage'), 'Missing AI cost history IPC: aiUsage');
    for (const marker of ['data-ai-usage', 'data-ai-usage-latest']) {
      assert.ok(renderer.includes(marker), `Missing AI cost presentation: ${marker}`);
    }
  }
  const nativeManifestBytes = await readFile(join(resources, 'native/build-manifest.json'));
  const nativeManifest = JSON.parse(nativeManifestBytes.toString('utf8'));
  assert.equal(nativeManifest.schema, 'rigstudio.native-build.v1');
  assert.match(nativeManifest.sourceInputs?.['native/gp150_resource_delete.py'] ?? '', /^[a-f0-9]{64}$/, 'Native worker must include GP-150 deletion source');
  assert.ok(Array.isArray(nativeManifest.files) && nativeManifest.files.length > 0, 'Missing native file inventory');
  const nativeNames = new Set();
  for (const item of nativeManifest.files) {
    assert.ok(!nativeNames.has(item.path), `Duplicate native file: ${item.path}`);
    nativeNames.add(item.path);
    const bytes = await readFile(inside(join(resources, 'native'), item.path));
    assert.equal(bytes.length, item.bytes, `Native size mismatch: ${item.path}`);
    assert.equal(hash(bytes), item.sha256, `Native hash mismatch: ${item.path}`);
  }
  assert.deepEqual(await files(join(resources, 'native')), [...nativeNames, 'build-manifest.json'].sort(), 'Unexpected native payload files');
  const provenance = names.includes(provenancePath) ? JSON.parse(readArchive(provenancePath).toString('utf8')) : null;
  if (requirePc) {
    for (const action of reaperActions) {
      assert.ok(main.includes(action), `Missing REAPER handler: ${action}`);
      assert.ok(preload.includes(action), `Missing REAPER IPC: ${action}`);
    }
    for (const marker of ['PC · REAPER', 'data-reaper-workspace', 'data-view']) assert.ok(renderer.includes(marker), `Missing PC workspace/navigation: ${marker}`);
    assert.ok(provenance, 'Missing application build provenance');
  }
  let reaperBridgeSha256 = null;
  if (provenance) {
    assert.equal(provenance.schema, 'rigstudio.app-build.v1');
    assert.equal(provenance.version, packaged.version);
    assert.match(provenance.gitSha, /^[a-f0-9]{40}$/);
    assert.equal(provenance.sourceDirty, false, 'Release must be built from committed application sources');
    if (expectedGitSha) assert.equal(provenance.gitSha, expectedGitSha, 'Build Git SHA mismatch');
    const appNames = names.filter(name => /^(?:dist|dist-electron)\//.test(name) && name !== provenancePath && !names.some(other => other.startsWith(`${name}/`)));
    assert.deepEqual(Object.keys(provenance.applicationFiles).sort(), appNames.sort(), 'Application file inventory mismatch');
    for (const [name, digest] of Object.entries(provenance.applicationFiles)) assert.equal(hash(readArchive(name)), digest, `Application provenance mismatch: ${name}`);
    // The worker imports the FretWise engine from the repository: both halves of a
    // release must come from the same committed tree of src/fretwise.
    assert.match(nativeManifest.sharedCore?.tree ?? '', /^[a-f0-9]{40,64}$/, 'Native worker does not identify its FretWise engine');
    assert.equal(nativeManifest.sharedCore.dirty, false, 'Native worker must be built from the committed FretWise engine');
    assert.equal(provenance.sharedCore?.dirty, false, 'Release must be built from the committed FretWise engine');
    assert.equal(nativeManifest.sharedCore.tree, provenance.sharedCore.tree, 'Native worker and application were built from different FretWise engines');
    assert.equal(nativeManifest.pixiLockSha256, provenance.sourceFiles['pixi.lock']);
    for (const [name, digest] of Object.entries(nativeManifest.sourceInputs)) assert.equal(digest, provenance.sourceFiles[name], `Stale native build input: ${name}`);
    const reaperBridge = await readFile(join(resources, 'reaper/bridge.lua'));
    reaperBridgeSha256 = hash(reaperBridge);
    assert.equal(reaperBridgeSha256, provenance.reaperBridgeSha256, 'REAPER bridge differs from application build');
    assert.equal(reaperBridgeSha256, provenance.sourceFiles['resources/reaper/bridge.lua']);
    if (requirePc) assert.match(reaperBridge.toString('utf8'), /\baction\s*==\s*['"]loadTonePreset['"]/, 'Missing Lua TONE3000 preset loader');
  } else assert.ok(!expectedGitSha, 'Cannot verify Git SHA without build provenance');
  return { version: packaged.version, gitSha: provenance?.gitSha ?? null,
    sourceDirty: provenance?.sourceDirty ?? null, archiveSha256: hash(await readFile(archive)),
    reaperBridgeSha256, pcWorkspaceIncluded: requirePc, toneRigTransferIncluded: requirePc,
    gp150DeletionIncluded: true, aiUsageIncluded: requireAiUsage, nativeFiles: nativeNames.size,
    nativeManifestSha256: hash(nativeManifestBytes), personalDataIncluded: false, provenance };
}
