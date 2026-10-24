/** Read-only snapshot of original artwork served by the HeadRush Remote Editor. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const host = process.argv[2];
if (!host || !/^[a-zA-Z0-9.-]+(?::\d+)?$/.test(host)) throw new Error('Provide a bare HeadRush host.');
const root = resolve(import.meta.dirname, '..');
const directory = resolve(root, 'src/assets/headrush');
const raw = await readFile(resolve(root, 'electron/headrush-catalog.json'));
const catalog = JSON.parse(raw.toString('utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function get(path) {
  return fetch(`http://${host}${path}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(12000) });
}
const identityResponse = await get('/api/v1/object-properties/Evil/Gui');
if (!identityResponse.ok) throw new Error(`Identity HTTP ${identityResponse.status}`);
const identity = await identityResponse.json();
if (identity.AppVersion !== catalog.appVersion) throw new Error('Device firmware differs from pinned catalogue.');
const requested = new Map();
for (const model of catalog.blocks) {
  const family = model.module.replace(/ 2$/, '');
  requested.set(`block:${family}`, `${family}.webp`);
  for (const p of model.params) {
    const kind = ['Amp', 'ReValver Amp'].includes(family) && p.name === 'Type' ? 'amp'
      : ['Cab', 'ReValver Cab'].includes(family) && p.name === 'CabType' ? 'cab' : undefined;
    if (kind) for (const option of p.options ?? []) requested.set(`${kind}:${option}`, `${kind === 'amp' ? 'Amp' : 'Cab'}/${option}.webp`);
  }
}
await mkdir(directory, { recursive: true });
const assets = {}, missing = [];
const entries = [...requested];
let cursor = 0;
async function worker() {
  while (cursor < entries.length) {
    const [key, name] = entries[cursor++];
    const path = '/files/Evil/Web/Blocks/img/' + name.split('/').map(encodeURIComponent).join('/');
    const response = await get(path);
    if (!response.ok) {
      if (response.status !== 404) throw new Error(`${key}: HTTP ${response.status}`);
      missing.push({key, sourcePath: path, status: response.status});continue;
    }
    const length = Number(response.headers.get('content-length'));
    if (length > 2 * 1024 * 1024) throw new Error(`Oversized image: ${key}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2 * 1024 * 1024 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw new Error(`Invalid WebP: ${key}`);
    const sha256 = hash(bytes), file = `${sha256.slice(0,24)}.webp`;
    await writeFile(resolve(directory, file), bytes);
    assets[key] = { file, sourcePath: path, sha256, bytes: bytes.length };
  }
}
await Promise.all([worker(), worker()]);
const manifest = { schema: 1, author: 'HeadRush', deviceName: identity.DeviceName,
  appVersion: identity.AppVersion, retrievedAt: new Date().toISOString(), catalogSha256: hash(raw),
  processing: 'Original WebP bytes copied unchanged from device; GET only. Image naming follows its Remote Editor.',
  assets: Object.fromEntries(Object.entries(assets).sort(([a],[b])=>a.localeCompare(b))), missing: missing.sort((a,b)=>a.key.localeCompare(b.key)) };
await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest, null, 2)+'\n');
console.log(JSON.stringify({device: identity.DeviceName, requested: entries.length, images: Object.keys(assets).length, missing}));
