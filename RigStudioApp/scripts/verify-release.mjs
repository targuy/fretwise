/** Verify the NSIS release payload against committed sources and compiled artifacts. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extractFile } from '@electron/asar';
import { compareDirectories, files, hash, inside, verifyPayload } from './release-payload.mjs';

const root = resolve(import.meta.dirname, '..');
const packageInfo = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const release = join(root, 'release', packageInfo.version), resources = join(release, 'win-unpacked', 'resources');
const archive = join(resources, 'app.asar');
const gitSha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
const { provenance, ...payload } = await verifyPayload(resources, { expectedVersion: packageInfo.version, expectedGitSha: gitSha });
for (const [name, digest] of Object.entries(provenance.sourceFiles)) assert.equal(hash(await readFile(inside(root, name))), digest, `Source changed after build: ${name}`);
let applicationFiles = 0;
for (const directory of ['dist', 'dist-electron']) for (const name of await files(join(root, directory))) {
  assert.equal(hash(extractFile(archive, join(directory, name))), hash(await readFile(join(root, directory, name))), `Application mismatch: ${name}`);
  applicationFiles++;
}
const nativeFiles = await compareDirectories(join(root, 'native-dist/headrush-worker'), join(resources, 'native'));
const referenceFiles = await compareDirectories(join(root, 'resources/valeton-gp150'), join(resources, 'references/valeton-gp150'));
const reaperFiles = await compareDirectories(join(root, 'resources/reaper'), join(resources, 'reaper'));
const installer = join(release, `RigStudio Setup ${packageInfo.version}.exe`), bytes = await readFile(installer);
assert.equal(bytes.subarray(0, 2).toString(), 'MZ');
assert.ok((await stat(installer)).size > 100_000_000);
const proof = { schema: 'rigstudio.release-proof.v2', ok: true, checkedAt: new Date().toISOString(), ...payload,
  installer, bytes: bytes.length, sha256: hash(bytes), applicationFiles, nativeFiles, referenceFiles, reaperFiles,
  packageMatchesBuild: true, installed: false };
await mkdir(join(root, 'artifacts'), { recursive: true });
await writeFile(join(root, 'artifacts', `release-${packageInfo.version}-proof.json`), `${JSON.stringify(proof, null, 2)}\n`);
console.log(JSON.stringify(proof));
