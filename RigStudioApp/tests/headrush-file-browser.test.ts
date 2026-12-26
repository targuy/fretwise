import assert from 'node:assert/strict';
import test from 'node:test';
import { browseHeadRushFiles, browseHeadRushFilesFlat } from '../electron/headrush-file-browser.js';
import type { Equipment } from '../src/domain.js';

const FILE_META = { properties: null, type: 'object', 'x-methods': { ls: {
  argumentsMeta: [{ type: 'string' }, { type: 'integer' }],
  resultMeta: { items: { type: 'string' }, type: 'array' },
} } };
const equipment: Equipment[] = [{ id: 'headrush:IR', name: 'IR', manufacturer: 'HeadRush', category: 'HeadRush Cab',
  description: 'File loader', parameters: [], targets: ['headrush'],
  fileSelectors: [{ key: 'IR', label: 'IR', root: 'Impulse Responses', fileType: 2 }] }];
const request = { equipmentId: 'headrush:IR', selector: 'IR' };
interface Call { url: string; method: string; arguments?: [string, number] }
type Directory = { folders: string[]; files: string[] };
function fixture(tree: Record<string, Directory> = { 'Impulse Responses': { folders: ['Baffles'], files: ['Direct.wav'] } }) {
  const calls: Call[] = [];
  const fetcher: typeof fetch = async (input, options) => {
    const url = String(input), method = options?.method ?? 'GET';
    const args = options?.body ? (JSON.parse(String(options.body)) as { arguments: [string, number] }).arguments : undefined;
    calls.push({ url, method, ...(args ? { arguments: args } : {}) });
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.credentials, 'omit');
    assert.ok(options?.signal);
    let result: unknown;
    if (url.endsWith('/object-meta/Evil/API/FileAccess')) result = FILE_META;
    else if (url.includes('/object-meta/Evil/Engine/Patch/')) result = { properties: {
      IR: { type: 'string', 'x-options': { fileType: 2, startPath: 'Impulse Responses' } },
    } };
    else {
      assert.equal(url, 'http://192.168.1.36/api/v1/object-method/Evil/API/FileAccess/ls');
      assert.equal(method, 'POST'); assert.ok(args);
      assert.ok([0, 2].includes(args[1]), 'Only qualified folder/file filters');
      const directory = tree[args[0]];
      assert.ok(directory, `Expected test directory ${args[0]}`);
      result = { methodReturnValue: args[1] === 0 ? directory.folders : directory.files };
    }
    return new Response(JSON.stringify(result));
  };
  return { fetcher, calls };
}

test('file browsing reads metadata and names only, with qualified root and filter', async () => {
  const mock = fixture();
  const result = await browseHeadRushFiles('192.168.1.36', request, equipment, mock.fetcher);
  assert.equal(result.host, '192.168.1.36');
  assert.equal(result.root, 'Impulse Responses'); assert.equal(result.parent, undefined);
  assert.ok(Number.isFinite(Date.parse(result.observedAt)));
  assert.deepEqual(result.entries, [
    { name: 'Baffles', path: 'Impulse Responses/Baffles', kind: 'folder' },
    { name: 'Direct.wav', path: 'Impulse Responses/Direct.wav', kind: 'file' },
  ]);
  assert.deepEqual(mock.calls.map(call => call.method), ['GET', 'GET', 'POST', 'POST']);
  assert.deepEqual(mock.calls.slice(2).map(call => call.arguments), [['Impulse Responses', 0], ['Impulse Responses', 2]]);
  assert.ok(mock.calls.every(call => !/files\/|set|load|save/i.test(call.url)), 'No contents, selection, setter or save');
});

test('root confinement rejects traversal and unqualified selectors before network access', async () => {
  for (const path of ['Impulse Responses/../secret', 'Impulse Responses/./test', 'Impulse Responses//test',
    'Impulse Responses\\test', 'Impulse Responses/%2e%2e', 'Impulse Responses/test\0', '/Impulse Responses',
    'Impulse Responses-other/test']) {
    const mock = fixture();
    await assert.rejects(browseHeadRushFiles('192.168.1.36', { ...request, path }, equipment, mock.fetcher));
    assert.equal(mock.calls.length, 0, path);
  }
  for (const invalid of [{ equipmentId: 'headrush:Amp', selector: 'Type' }, { ...request, selector: 'IR2' }]) {
    const mock = fixture();
    await assert.rejects(browseHeadRushFiles('192.168.1.36', invalid, equipment, mock.fetcher));
    assert.equal(mock.calls.length, 0);
  }
  await assert.rejects(browseHeadRushFiles('http://elsewhere/path', request, equipment, fixture().fetcher));
});

test('subdirectories retain Unicode names and a parent confined to the collection', async () => {
  const mock = fixture({ 'Impulse Responses/Baffles': { folders: [], files: ['Été — 4×12.wav'] } });
  const result = await browseHeadRushFiles('192.168.1.36', { ...request, path: 'Impulse Responses/Baffles' }, equipment, mock.fetcher);
  assert.equal(result.parent, 'Impulse Responses');
  assert.equal(result.entries[0].path, 'Impulse Responses/Baffles/Été — 4×12.wav');
});

test('changed method schema or selector metadata fail without attempting a listing', async () => {
  for (const wrongFileMeta of [true, false]) {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls++;
      return new Response(JSON.stringify(wrongFileMeta ? { ...FILE_META, type: 'changed' }
        : calls === 1 ? FILE_META : { properties: { IR: { type: 'string', 'x-options': { fileType: 9, startPath: 'Other' } } } }));
    };
    await assert.rejects(browseHeadRushFiles('192.168.1.36', request, equipment, fetcher), /Contrat|Métadonnées/);
    assert.equal(calls, wrongFileMeta ? 1 : 2);
  }
});

test('HTTP failures, malformed JSON and oversized responses stop without retry or fallback', async () => {
  for (const response of [new Response('offline', { status: 503 }), new Response('{broken'),
    new Response('x', { headers: { 'content-length': String(1024 * 1024 + 1) } }),
    new Response('x'.repeat(1024 * 1024 + 1))]) {
    let calls = 0;
    await assert.rejects(browseHeadRushFiles('192.168.1.36', request, equipment, async () => { calls++; return response; }));
    assert.equal(calls, 1);
  }
});

test('an unanswered HTTP read times out after eight seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const pending = browseHeadRushFiles('192.168.1.36', request, equipment,
    async () => { calls++; return new Promise<Response>(() => undefined); });
  t.mock.timers.tick(8001);
  await assert.rejects(pending, /expirée/);
  assert.equal(calls, 1);
});

test('malformed filenames, duplicates and folder/file collisions are refused', async () => {
  for (const directory of [{ folders: ['..'], files: [] }, { folders: [], files: ['a.wav', 'a.wav'] },
    { folders: ['same'], files: ['same'] }, { folders: [], files: ['nested/a.wav'] },
    { folders: [], files: Array.from({ length: 4097 }, (_, i) => `${i}.wav`) }]) {
    await assert.rejects(browseHeadRushFiles('192.168.1.36', request, equipment,
      fixture({ 'Impulse Responses': directory }).fetcher), /Liste/);
  }
});

test('flat browsing resolves nested folders into a dated list containing files only', async () => {
  const mock = fixture({
    'Impulse Responses': { folders: ['Baffles'], files: ['Direct.wav'] },
    'Impulse Responses/Baffles': { folders: ['Studio'], files: ['Été.wav'] },
    'Impulse Responses/Baffles/Studio': { folders: [], files: ['4x12.wav'] },
  });
  const result = await browseHeadRushFilesFlat('192.168.1.36', request, equipment, mock.fetcher);
  assert.equal(result.parent, undefined); assert.equal(result.path, 'Impulse Responses');
  assert.deepEqual(result.entries.map(entry => entry.path),
    ['Impulse Responses/Direct.wav', 'Impulse Responses/Baffles/Été.wav', 'Impulse Responses/Baffles/Studio/4x12.wav']);
  assert.ok(result.entries.every(entry => entry.kind === 'file'));
  assert.equal(mock.calls.length, 12);
  await assert.rejects(browseHeadRushFilesFlat('192.168.1.36', { ...request, path: 'Impulse Responses/Baffles' }, equipment, mock.fetcher), /racine/);
});

test('flat browsing refuses its request, depth and aggregate file budgets without partial output', async () => {
  const folders = Array.from({ length: 33 }, (_, i) => `Folder${i}`);
  const tree: Record<string, Directory> = { 'Impulse Responses': { folders, files: [] } };
  for (const folder of folders) tree[`Impulse Responses/${folder}`] = { folders: [], files: [] };
  const mock = fixture(tree);
  await assert.rejects(browseHeadRushFilesFlat('192.168.1.36', request, equipment, mock.fetcher), /128 requêtes/);
  assert.equal(mock.calls.length, 128);
  const deep: Record<string, Directory> = {};
  let path = 'Impulse Responses';
  for (let index = 0; index < 6; index++) { deep[path] = { folders: ['Next'], files: [] }; path += '/Next'; }
  await assert.rejects(browseHeadRushFilesFlat('192.168.1.36', request, equipment, fixture(deep).fetcher), /Profondeur/);
  const files = Array.from({ length: 2050 }, (_, i) => `${i}.wav`);
  await assert.rejects(browseHeadRushFilesFlat('192.168.1.36', request, equipment, fixture({
    'Impulse Responses': { folders: ['More'], files }, 'Impulse Responses/More': { folders: [], files },
  }).fetcher), /4096 fichiers/);
});
