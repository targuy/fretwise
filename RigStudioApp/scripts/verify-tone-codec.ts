/** Read-only factory qualification; writes only new candidates in ignored artifacts. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import { MAX_TONE_PRESET_BYTES, createTonePresetCandidate, encodeTonePreset, getToneProperty, parseTonePreset, toneEmbeddedDigests } from '../electron/tone-preset.js';

const sourceDirectory = process.argv[2] ?? 'C:/ProgramData/TONE3000/Presets/Factory';
const outputDirectory = resolve('artifacts/tone-native-qa', randomUUID());
await mkdir(outputDirectory, { recursive: true });
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const evidence: object[] = [];
for (const filename of await readdir(sourceDirectory)) {
  if (!filename.endsWith('.t3kpreset')) continue;
  const sourcePath = join(sourceDirectory, filename), size = (await stat(sourcePath)).size;
  if (size > MAX_TONE_PRESET_BYTES) throw new Error(`Oversized factory preset: ${filename}`);
  const source = await readFile(sourcePath), document = parseTonePreset(source);
  assert.deepEqual(encodeTonePreset(document), source, `${filename}: byte-exact source roundtrip`);
  const candidate = createTonePresetCandidate(source, { name: `RigStudio QA ${getToneProperty(document.root, 'name')}` });
  const parsed = parseTonePreset(candidate), digests = toneEmbeddedDigests(document);
  assert.deepEqual(toneEmbeddedDigests(parsed), digests, `${filename}: embedded bytes unchanged`);
  assert.deepEqual(parsed.root.children, document.root.children, `${filename}: entire chain unchanged`);
  assert.equal(hash(await readFile(sourcePath)), hash(source), `${filename}: source untouched`);
  const outputPath = join(outputDirectory, `RigStudio QA ${basename(filename)}`);
  await writeFile(outputPath, candidate, { flag: 'wx' });
  evidence.push({ sourcePath, sourceSha256: hash(source), sourceByteLength: source.length,
    outputPath, candidateSha256: hash(candidate), candidateByteLength: candidate.length,
    sourceId: getToneProperty(document.root, 'id'), candidateId: getToneProperty(parsed.root, 'id'),
    sourceName: getToneProperty(document.root, 'name'), candidateName: getToneProperty(parsed.root, 'name'),
    byteExactRoundtrip: true, sourceUnchanged: true, childrenUnchanged: true, embeddedDigestsUnchanged: true, embeddedDigests: digests });
}
await writeFile(join(outputDirectory, 'evidence.json'), JSON.stringify({ createdAt: new Date().toISOString(), checks: evidence }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ outputDirectory, files: evidence.length }));
