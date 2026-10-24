/** Compare an existing installation to a release. Never launch, stop, install or read user data. */
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extractFile } from '@electron/asar';
import { compareDirectories, verifyPayload } from './release-payload.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: {
  'installed-root': { type: 'string' }, 'release-directory': { type: 'string' },
  'expected-git-sha': { type: 'string' }, baseline: { type: 'boolean', default: false },
} });
assert.ok(values['installed-root'], 'Pass --installed-root explicitly');
assert.ok(values['release-directory'], 'Pass --release-directory explicitly (contains win-unpacked)');
const installedRoot = resolve(values['installed-root']), release = resolve(values['release-directory']);
const expectedRoot = join(release, 'win-unpacked');
const expectedPackage = JSON.parse(extractFile(join(expectedRoot, 'resources/app.asar'), 'package.json').toString('utf8'));
const options = { expectedVersion: expectedPackage.version, expectedGitSha: values['expected-git-sha'], requirePc: !values.baseline };
const { provenance: expectedProvenance, ...expected } = await verifyPayload(join(expectedRoot, 'resources'), options);
const { provenance: installedProvenance, ...installed } = await verifyPayload(join(installedRoot, 'resources'), options);
assert.deepEqual(installed, expected, 'Installed payload differs from expected release');
assert.deepEqual(installedProvenance, expectedProvenance, 'Installed build provenance mismatch');
const comparedFiles = await compareDirectories(expectedRoot, installedRoot);
const proof = { schema: 'rigstudio.installed-proof.v1', ok: true, checkedAt: new Date().toISOString(),
  mode: values.baseline ? 'rollback-baseline' : 'pc-release', installedRoot, release,
  ...installed, comparedFiles, installed: true, runningVerified: false, userDataAccessed: false };
await mkdir(join(root, 'artifacts'), { recursive: true });
await writeFile(join(root, 'artifacts', `installed-${installed.version}-${values.baseline ? 'baseline' : 'proof'}.json`), `${JSON.stringify(proof, null, 2)}\n`);
console.log(JSON.stringify(proof));
