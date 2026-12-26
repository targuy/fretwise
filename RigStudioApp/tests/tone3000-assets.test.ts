import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import { Tone3000AssetVault, type Tone3000AssetReference } from '../electron/tone3000-assets.js';

const imageUrl = 'https://api.tone3000.com/storage/v1/object/public/images/test-image.png';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=', 'base64');
const file = { sha256: 'a'.repeat(64), byteLength: 123, fileName: 'local-capture.nam', format: 'nam' as const };
const resource = (patch: Partial<ToneResource> = {}): ToneResource => ({
  id: 'tone3000:42', url: 'https://www.tone3000.com/tones/test-42', name: 'Original capture', description: 'Capture description', kind: 'nam',
  creator: 'Original Creator', license: 'T3K', image: imageUrl, metadata: { source: 'tone3000-api-v1', toneId: '42', gearType: 'amp', tags: ['clean'], attribution: 'Powered by TONE3000' },
  retrievedAt: '2026-10-26T00:00:00Z', bindings: [], revision: 0, ...patch,
});
const imageResponse = (bytes: Uint8Array = png, contentType = 'image/png') => new Response(Buffer.from(bytes), { headers: { 'Content-Type': contentType } });
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'rigstudio-tone-assets-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'vault'); return { directory, root, vault: new Tone3000AssetVault(root) };
}

test('original image and metadata are content addressed, offline-readable and never send credentials', async t => {
  const { vault, root } = await fixture(t); let calls = 0;
  const result = await vault.retain(resource(), file, { fetch: async (url, init) => {
    calls++; assert.equal(String(url), imageUrl); assert.equal(init?.redirect, 'error'); assert.ok(init?.signal);
    assert.equal(new Headers(init?.headers).get('Authorization'), null); assert.equal(new Headers(init?.headers).get('Cookie'), null);
    return imageResponse();
  } });
  assert.equal(result.metadata.imageStatus, 'retained'); assert.equal(result.warning, undefined); assert.equal(calls, 1);
  assert.equal(result.metadata.image?.sha256, digest(png)); assert.equal(result.metadata.image?.byteLength, png.length);
  const stored = await new Tone3000AssetVault(root).read(result.metadata); assert.deepEqual(stored.image?.bytes, png);
  const sidecar = JSON.parse(Buffer.from(stored.metadataBytes).toString('utf8'));
  assert.equal(sidecar.sourceUrl, resource().url); assert.equal(sidecar.creator, resource().creator); assert.equal(sidecar.license, 'T3K');
  assert.equal(sidecar.description, resource().description); assert.equal(sidecar.imageUrl, imageUrl); assert.deepEqual(sidecar.file, file);
  assert.deepEqual(sidecar.sourceMetadata.tags, ['clean']); assert.equal(digest(stored.metadataBytes), result.metadata.metadataSha256);
  assert.deepEqual(await readFile(join(root, 'images', `${digest(png)}.png`)), png);
});

test('absent image performs no network request and metadata drops tokens, model URLs and local references recursively', async t => {
  const { vault } = await fixture(t);
  const result = await vault.retain(resource({ image: undefined, metadata: {
    source: 'tone3000-api-v1', toneId: '42', access_token: 'synthetic-very-private-token', refreshToken: 'private-refresh',
    nested: { authorization: 'Bearer private-token', safe: 'cabinet', model_url: 'https://api.tone3000.com/private', localAssets: { digest: 'private' },
      values: ['public value', 'Bearer another-private-token', 't3k_cs_private_server_key'] },
  } }), file, { fetch: async () => { throw new Error('unexpected network'); } });
  assert.equal(result.metadata.imageStatus, 'absent'); assert.equal(result.metadata.image, undefined); assert.equal(result.warning, undefined);
  const stored = await vault.read(result.metadata), text = Buffer.from(stored.metadataBytes).toString('utf8');
  assert.ok(!/private|Bearer|model_url|localAssets|access_token|refreshToken/.test(text));
  assert.equal(JSON.parse(text).sourceMetadata.nested.safe, 'cabinet'); assert.deepEqual(JSON.parse(text).sourceMetadata.nested.values, ['public value']);
});

test('unsafe image URLs never reach network and retain metadata with an explicit partial warning', async t => {
  const { vault } = await fixture(t);
  for (const image of ['https://evil.test/image.png', 'https://api.tone3000.com.evil.test/storage/v1/object/public/images/a.png',
    'http://api.tone3000.com/storage/v1/object/public/images/a.png', 'https://user:pass@api.tone3000.com/storage/v1/object/public/images/a.png',
    'https://api.tone3000.com:8443/storage/v1/object/public/images/a.png', `${imageUrl}?token=private`, `${imageUrl}#fragment`,
    'https://api.tone3000.com/storage/v1/object/public/models/a.png', 'https://api.tone3000.com/storage/v1/object/public/images/%2e%2e/a.png',
    'file:///C:/private.png', 'data:image/png;base64,aGVsbG8=']) {
    const result = await vault.retain(resource({ image }), file, { fetch: async () => { assert.fail('unsafe URL requested'); } });
    assert.equal(result.metadata.imageStatus, 'failed'); assert.ok(result.warning); assert.equal(result.metadata.image, undefined);
    assert.equal((await vault.read(result.metadata)).image, undefined);
  }
});

test('redirection, MIME spoofing and SVG or HTML bytes cannot become an image asset', async t => {
  const { vault } = await fixture(t);
  const responses = [new Response(null, { status: 302, headers: { Location: 'https://evil.test/image.png' } }),
    imageResponse(png, 'image/jpeg'), imageResponse(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png'),
    imageResponse(Buffer.from('<html>not an image</html>'), 'image/png'), imageResponse(png, 'image/svg+xml')];
  for (const response of responses) {
    const result = await vault.retain(resource(), file, { fetch: async () => response });
    assert.equal(result.metadata.imageStatus, 'failed'); assert.ok(result.warning);
    assert.equal((await vault.read(result.metadata)).image, undefined);
  }
});

test('image byte ceiling applies to announced and streamed size; transport diagnostics remain private', async t => {
  const { vault } = await fixture(t);
  const responses = [new Response(png, { headers: { 'Content-Length': String(8 * 1024 * 1024 + 1) } }),
    new Response(Buffer.alloc(8 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'image/png' } })];
  for (const response of responses) {
    const result = await vault.retain(resource(), file, { fetch: async () => response });
    assert.equal(result.metadata.imageStatus, 'failed'); assert.ok(result.warning);
  }
  const result = await vault.retain(resource(), file, { fetch: async () => { throw new Error('Bearer private-transport-token'); } });
  assert.equal(result.metadata.imageStatus, 'failed'); assert.ok(!result.warning?.includes('private-transport-token'));
});

test('JPEG and WebP signatures determine stored extension independently of remote filename', async t => {
  const { vault } = await fixture(t);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
  const webp = Buffer.alloc(22); webp.write('RIFF', 0); webp.writeUInt32LE(14, 4); webp.write('WEBP', 8); webp.write('VP8L', 12); webp.writeUInt32LE(1, 16); webp[20] = 0x2f;
  for (const [bytes, mime, format] of [[jpeg, 'image/jpeg', 'jpg'], [webp, 'image/webp', 'webp']] as const) {
    const result = await vault.retain(resource(), file, { fetch: async () => imageResponse(bytes, mime) });
    assert.equal(result.metadata.image?.format, format); assert.deepEqual((await vault.read(result.metadata)).image?.bytes, bytes);
  }
});

test('repeated and concurrent retention deduplicates exact assets without overwriting different tone provenance', async t => {
  const { vault, root } = await fixture(t), options = { fetch: async () => imageResponse() };
  const copies = await Promise.all(Array.from({ length: 6 }, () => vault.retain(resource(), file, options)));
  assert.ok(copies.every(copy => copy.metadata.metadataSha256 === copies[0].metadata.metadataSha256));
  assert.equal((await readdir(join(root, 'images'))).length, 1); assert.equal((await readdir(join(root, 'metadata'))).length, 1);
  const other = await vault.retain(resource({ url: 'https://www.tone3000.com/tones/another-43', name: 'Another tone' }), file, options);
  assert.notEqual(other.metadata.metadataSha256, copies[0].metadata.metadataSha256); assert.equal(other.metadata.image?.sha256, copies[0].metadata.image?.sha256);
  assert.equal((await readdir(join(root, 'metadata'))).length, 2);
});

test('tampered immutable assets fail hash verification and are never overwritten during a duplicate import', async t => {
  const { vault, root } = await fixture(t), options = { fetch: async () => imageResponse() };
  const retained = await vault.retain(resource(), file, options), metadataPath = join(root, 'metadata', `${retained.metadata.metadataSha256}.json`);
  const originalMetadata = await readFile(metadataPath), modified = Buffer.alloc(originalMetadata.length, 32);
  await writeFile(metadataPath, modified); await assert.rejects(vault.read(retained.metadata), /modifi/);
  await assert.rejects(vault.retain(resource(), file, options), /modifi/); assert.deepEqual(await readFile(metadataPath), modified);
  await writeFile(metadataPath, originalMetadata);
  const imagePath = join(root, 'images', `${retained.metadata.image!.sha256}.png`), corruptedImage = Buffer.alloc(png.length, 32);
  await writeFile(imagePath, corruptedImage); await assert.rejects(vault.read(retained.metadata), /modifi/);
  const partial = await vault.retain(resource(), file, options); assert.equal(partial.metadata.imageStatus, 'failed'); assert.ok(partial.warning);
  assert.deepEqual(await readFile(imagePath), corruptedImage);
});

test('asset reference digests and image bindings cannot select arbitrary paths or unrelated retained images', async t => {
  const { vault } = await fixture(t), retained = await vault.retain(resource(), file, { fetch: async () => imageResponse() });
  const bad: unknown[] = [{ ...retained.metadata, metadataSha256: '../outside' }, { ...retained.metadata, image: { ...retained.metadata.image, format: '../png' } },
    { ...retained.metadata, imageStatus: 'absent' }, { ...retained.metadata, path: 'C:/secret' },
    { ...retained.metadata, image: { ...retained.metadata.image, sha256: 'b'.repeat(64) } }];
  for (const ref of bad) await assert.rejects(vault.read(ref as Tone3000AssetReference), /modifi/);
});

test('metadata limits and unsafe local file references stop before network or asset creation', async t => {
  const { vault, root } = await fixture(t); let calls = 0;
  const options = { fetch: async () => { calls++; return imageResponse(); } };
  await assert.rejects(vault.retain(resource({ metadata: { oversized: 'x'.repeat(256 * 1024) } }), file, options), /volumineuses/);
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  await assert.rejects(vault.retain(resource({ metadata: cyclic }), file, options), /volumineuses/);
  for (const patch of [{ sha256: '../outside' }, { fileName: '../outside.nam' }, { fileName: 'C:\\secret.nam' }, { byteLength: 0 }]) {
    await assert.rejects(vault.retain(resource(), { ...file, ...patch }, options), /Référence/);
  }
  assert.equal(calls, 0); await assert.rejects(readdir(root), { code: 'ENOENT' });
});

test('symlinked image or metadata directories cannot redirect writes outside the vault', async t => {
  const { vault, root, directory } = await fixture(t), outside = join(directory, 'outside');
  await mkdir(root); await mkdir(outside); await writeFile(join(outside, 'sentinel.txt'), 'untouched');
  await symlink(outside, join(root, 'images'), 'junction');
  const partial = await vault.retain(resource(), file, { fetch: async () => imageResponse() });
  assert.equal(partial.metadata.imageStatus, 'failed'); assert.deepEqual(await readdir(outside), ['sentinel.txt']);
  await rm(join(root, 'metadata'), { recursive: true }); await symlink(outside, join(root, 'metadata'), 'junction');
  await assert.rejects(vault.retain(resource({ image: undefined }), file), /modifi/); assert.deepEqual(await readdir(outside), ['sentinel.txt']);
});
