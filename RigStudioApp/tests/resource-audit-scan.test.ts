import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { scanResourceFiles } from '../electron/resource-audit-scan.js';
import { encodeTonePreset, type ToneTree } from '../electron/tone-preset.js';
import type { ResourceAuditCandidate } from '../electron/resource-audit-input.js';

const nam = Buffer.from('{"architecture":"WaveNet","config":{},"weights":[0]}');
const otherNam = Buffer.from('{"architecture":"LSTM","config":{},"weights":[1]}');
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
function wav(): Buffer {
  const bytes = Buffer.alloc(46);
  bytes.write('RIFF'); bytes.writeUInt32LE(38, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28); bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(2, 40);
  return bytes;
}
const node = (type: string, values: Record<string, string | number | boolean> = {}, children: ToneTree[] = []): ToneTree => ({
  type, properties: Object.entries(values).map(([name, value]) => ({ name, value: typeof value === 'boolean'
    ? { type: 'boolean', value } : typeof value === 'number' ? { type: 'int32', value } : { type: 'string', value } })), children,
});
function cached(id: number, bytes: Buffer): ToneTree {
  const result = node('CachedModel', { modelId: id }); result.properties.push({ name: 'data', value: { type: 'binary', data: bytes } }); return result;
}
function preset(blocks: ToneTree[]): Buffer {
  const root = node('T3KPreset', { schemaVersion: 1, id: 'a'.repeat(32), name: 'Test native models' }, [
    node('ChainSnapshot', {}, [node('ChainBlocks', {}, blocks), node('RightChainBlocks')]), node('Params'),
  ]);
  return encodeTonePreset({ format: 'T3KB', root, trailing: Buffer.alloc(0) });
}
function block(options: { type?: string; active?: number; caches?: ToneTree[]; models?: unknown[] } = {}): ToneTree {
  return node('ChainBlock', { id: 'native-block', type: options.type ?? 'nam', activeModelId: options.active ?? 1,
    toneJson: JSON.stringify({ title: 'Amp source', description: 'Source information',
      url: 'https://www.tone3000.com/tones/42', user: { username: 'creator' }, license: 't3k',
      accessToken: 'NEVER-COPY', models: options.models ?? [{ id: 1, name: 'Clean' }, { id: 2, name: 'Lead' }] }) },
  [node('ModelCache', {}, options.caches ?? [cached(1, nam), cached(2, otherNam)])]);
}
function crc(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) { value ^= byte; for (let i = 0; i < 8; i++) value = value & 1 ? value >>> 1 ^ 0xedb88320 : value >>> 1; }
  return (value ^ 0xffffffff) >>> 0;
}
interface ZipFile { name: string; bytes: Buffer; method?: 0 | 8; badCrc?: boolean; declaredSize?: number; symlink?: boolean; flags?: number }
function zip(files: ZipFile[]): Buffer {
  const local: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  for (const entry of files) {
    const name = Buffer.from(entry.name), method = entry.method ?? 0, payload = method === 8 ? deflateRawSync(entry.bytes) : entry.bytes;
    const checksum = (crc(entry.bytes) + (entry.badCrc ? 1 : 0)) >>> 0, flags = entry.flags ?? 0x800;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(flags, 6); header.writeUInt16LE(method, 8); header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(payload.length, 18); header.writeUInt32LE(entry.declaredSize ?? entry.bytes.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, payload);
    const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(0x314, 4);
    directory.writeUInt16LE(20, 6); directory.writeUInt16LE(flags, 8); directory.writeUInt16LE(method, 10);
    directory.writeUInt32LE(checksum, 16); directory.writeUInt32LE(payload.length, 20);
    directory.writeUInt32LE(entry.declaredSize ?? entry.bytes.length, 24); directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(entry.symlink ? (0xa1ff << 16) >>> 0 : 0, 38); directory.writeUInt32LE(offset, 42);
    central.push(directory, name); offset += header.length + name.length + payload.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
async function setup(context: { after: (fn: () => Promise<unknown>) => void }): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'rigstudio-resource-scan-'));
  context.after(() => rm(path, { recursive: true, force: true })); return path;
}

test('loose discovery respects explicit WAV roots, nested paths, exclusions, and preserves source bytes', async context => {
  const path = await setup(context); await mkdir(join(path, 'IR')); await mkdir(join(path, 'excluded'));
  await writeFile(join(path, 'Amp.nam'), nam); await writeFile(join(path, 'music.wav'), wav());
  await writeFile(join(path, 'IR', 'cab.wav'), wav()); await writeFile(join(path, 'excluded', 'Hidden.nam'), otherNam);
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'disk' }, { path: join(path, 'IR'), target: 'disk', allowWav: true }], async value => { results.push(value); },
    { exclude: [join(path, 'excluded')] });
  assert.deepEqual(results.map(value => value.fileName).sort(), ['Amp.nam', 'cab.wav']);
  assert.equal(report.scanned, 2); assert.deepEqual(report.warnings, []);
  assert.deepEqual(await readFile(join(path, 'Amp.nam')), nam);
  assert.deepEqual((await readdir(path)).sort(), ['Amp.nam', 'IR', 'excluded', 'music.wav']);
});

test('stored and deflated ZIP NAM members stream exact bytes and provenance without disk extraction', async context => {
  const path = await setup(context), archive = join(path, 'models.zip');
  const bytes = zip([{ name: 'amp/Clean.nam', bytes: nam }, { name: 'amp/Lead.nam', bytes: otherNam, method: 8 },
    { name: 'song.wav', bytes: wav(), method: 8 }]); await writeFile(archive, bytes);
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'disk' }], async value => { results.push(value); });
  assert.equal(report.scanned, 1); assert.deepEqual(report.warnings, []); assert.equal(results.length, 2);
  assert.deepEqual(results[0].bytes, nam); assert.deepEqual(results[1].bytes, otherNam);
  assert.equal(results[1].metadata?.archiveEntry, 'amp/Lead.nam'); assert.equal(results[1].metadata?.sourceSha256, sha(otherNam));
  assert.match(results[0].location, /models\.zip!\/amp\/Clean\.nam$/);
  assert.deepEqual(await readFile(archive), bytes); assert.deepEqual(await readdir(path), ['models.zip']);
});

test('ZIP traversal, duplicate names, bad CRC, declared over-limit members, and excess entry counts cannot produce models', async context => {
  const path = await setup(context);
  const cases = [zip([{ name: '../outside.nam', bytes: nam }]), zip([{ name: '/outside.nam', bytes: nam }]),
    zip([{ name: 'A.nam', bytes: nam }, { name: 'A.nam', bytes: nam }]), zip([{ name: 'A.nam', bytes: nam, badCrc: true }]),
    zip([{ name: 'A.nam', bytes: nam, declaredSize: 64 * 1024 * 1024 + 1 }]),
    zip(Array.from({ length: 4097 }, (_, index) => ({ name: `${index}.nam`, bytes: nam })))];
  for (let i = 0; i < cases.length; i++) await writeFile(join(path, `${i}.zip`), cases[i]);
  let count = 0;
  const report = await scanResourceFiles([{ path, target: 'disk' }], async () => { count++; });
  assert.equal(count, 0); assert.equal(report.scanned, cases.length); assert.equal(report.warnings.length, cases.length);
});

test('ZIP symlink and encrypted models are skipped while a valid ordinary member remains readable', async context => {
  const path = await setup(context);
  await writeFile(join(path, 'pack.zip'), zip([{ name: 'linked.nam', bytes: nam, symlink: true },
    { name: 'encrypted.nam', bytes: nam, flags: 0x801 }, { name: 'good.nam', bytes: otherNam }]));
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'disk' }], async value => { results.push(value); });
  assert.deepEqual(results.map(value => value.fileName), ['good.nam']); assert.equal(report.warnings.length, 2);
});

test('ZIP AppleDouble forks are ignored and invalid model format does not hide a later valid model', async context => {
  const path = await setup(context);
  const appleDouble = Buffer.from([0, 5, 22, 7, 0, 2, 0, 0]);
  await writeFile(join(path, 'mixed.zip'), zip([{ name: '__MACOSX/NAM FILES/._Amp.nam', bytes: appleDouble },
    { name: 'NAM FILES/._Another.nam', bytes: appleDouble }, { name: 'bad.nam', bytes: Buffer.from('{broken') },
    { name: 'NAM FILES/Good.nam', bytes: nam, method: 8 }]));
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'disk' }], async value => { results.push(value); });
  assert.deepEqual(results.map(value => value.fileName), ['Good.nam']); assert.deepEqual(results[0].bytes, nam);
  assert.equal(report.warnings.length, 1); assert.match(report.warnings[0], /bad\.nam.*format de modèle invalide/);
});

test('ZIP CRC corruption still aborts the archive before any later valid member', async context => {
  const path = await setup(context);
  await writeFile(join(path, 'corrupt.zip'), zip([{ name: 'corrupt.nam', bytes: nam, badCrc: true }, { name: 'Good.nam', bytes: otherNam }]));
  let count = 0;
  const report = await scanResourceFiles([{ path, target: 'disk' }], async () => { count++; });
  assert.equal(count, 0); assert.equal(report.warnings.length, 1); assert.match(report.warnings[0], /CRC/);
});

test('native presets expose active and inactive exact NAM/IR cache bytes with sanitized author information', async context => {
  const path = await setup(context);
  await writeFile(join(path, 'native.t3kpreset'), preset([block(), block({ type: 'ir', active: 3, caches: [cached(3, wav())], models: [{ id: 3, name: 'Cabinet' }] })]));
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'tone3000' }], async value => { results.push(value); });
  assert.deepEqual(report.warnings, []); assert.equal(results.length, 3);
  assert.deepEqual(results.map(value => value.metadata?.active), [true, false, true]);
  assert.equal(results[2].format, 'wav'); assert.deepEqual(results[2].bytes, wav());
  assert.equal(results[0].metadata?.creator, 'creator'); assert.equal(results[0].metadata?.sourceToneUrl, 'https://www.tone3000.com/tones/42');
  assert.doesNotMatch(JSON.stringify(results.map(value => value.metadata)), /NEVER-COPY|accessToken/);
  assert.equal(results[1].metadata?.sourceSha256, sha(otherNam));
});

test('ambiguous cached IDs refuse the block and external files outside explicit roots are never read', async context => {
  const path = await setup(context), outside = await setup(context);
  await writeFile(join(outside, 'outside.nam'), nam);
  const { pathToFileURL } = await import('node:url');
  await writeFile(join(path, 'bad.t3kpreset'), preset([block({ caches: [cached(1, nam), cached(1, otherNam)] }),
    block({ caches: [], models: [{ id: 1, name: 'External', model_url: pathToFileURL(join(outside, 'outside.nam')).href }] })]));
  let count = 0;
  const report = await scanResourceFiles([{ path, target: 'tone3000' }], async () => { count++; });
  assert.equal(count, 0); assert.ok(report.warnings.some(value => /dupliqués/.test(value)));
  assert.ok(report.warnings.some(value => /hors périmètre/.test(value)));
});

test('file references inside explicit roots can recover a missing embedded NAM while directory symlinks stay excluded', async context => {
  const path = await setup(context), library = join(path, 'library'); await mkdir(library);
  const { pathToFileURL } = await import('node:url'); const modelPath = join(library, 'existing.nam'); await writeFile(modelPath, nam);
  await writeFile(join(path, 'external.t3kpreset'), preset([block({ caches: [], models: [{ id: 1, name: 'External', model_url: pathToFileURL(modelPath).href }] })]));
  const alias = join(path, 'alias'); await symlink(library, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path: join(path, 'external.t3kpreset'), target: 'tone3000' }, { path: library, target: 'disk' },
    { path: alias, target: 'disk' }], async value => { results.push(value); });
  assert.equal(results.length, 2); assert.equal(results[0].metadata?.source, 'tone3000-local-reference');
  assert.equal(results[0].metadata?.externalPath, modelPath); assert.ok(report.warnings.some(value => /lien symbolique/.test(value)));
});

test('saved REAPER TONE3000 VST3 state yields exact cache models without treating ordinary WAV references as IR', async context => {
  const path = await setup(context), encoded = preset([block({ caches: [cached(1, nam)] })]);
  const tag = Buffer.from('T3KBT3KPreset\0'); assert.ok(encoded.subarray(0, tag.length).equals(tag));
  const component = Buffer.concat([Buffer.from('T3KBTONE3000State\0'), encoded.subarray(tag.length)]);
  const envelope = Buffer.alloc(8); envelope.writeUInt32LE(component.length); envelope.writeUInt32LE(1, 4);
  const state = Buffer.concat([envelope, component]).toString('base64');
  const project = `<REAPER_PROJECT\n <TRACK\n <VST "VST3: TONE3000 (TONE3000)"\n ${state}\n >\n FILE "song.wav"\n >\n>\n`;
  await writeFile(join(path, 'rig.rpp'), project); await writeFile(join(path, 'song.wav'), wav());
  const results: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'reaper' }], async value => { results.push(value); });
  assert.deepEqual(report.warnings, []); assert.equal(results.length, 1); assert.deepEqual(results[0].bytes, nam);
  assert.equal(results[0].target, 'reaper'); assert.match(results[0].location, /tone-instance=1/);
  assert.equal(results[0].metadata?.containerPath, join(path, 'rig.rpp'));
});

test('visitor persistence errors propagate instead of becoming a successful incomplete audit', async context => {
  const path = await setup(context); await writeFile(join(path, 'Amp.nam'), nam);
  const failure = new Error('storage unavailable');
  await assert.rejects(scanResourceFiles([{ path, target: 'disk' }], async () => { throw failure; }), error => error === failure);
});

test('nested technical directories are pruned but an explicit technical root remains inspectable', async context => {
  const path = await setup(context);
  for (const name of ['.git', '.pixi', 'node_modules', '.venv', '__pycache__']) {
    await mkdir(join(path, name)); await writeFile(join(path, name, `${name.replaceAll('.', '')}.nam`), nam);
  }
  await writeFile(join(path, 'Guitar.nam'), otherNam);
  const found: ResourceAuditCandidate[] = [];
  const report = await scanResourceFiles([{ path, target: 'disk' }, { path: join(path, '.pixi'), target: 'disk' }],
    async candidate => { found.push(candidate); });
  assert.deepEqual(found.map(candidate => candidate.fileName).sort(), ['Guitar.nam', 'pixi.nam']);
  assert.equal(report.scanned, 2); assert.deepEqual(report.warnings, []);
});
