import assert from 'node:assert/strict';
import test from 'node:test';
import { auditHeadRushFiles } from '../electron/resource-audit-headrush.js';

const HOST = '192.168.1.36';
const FILE_META = { properties: null, type: 'object', 'x-methods': { ls: {
  argumentsMeta: [{ type: 'string' }, { type: 'integer' }],
  resultMeta: { items: { type: 'string' }, type: 'array' },
} } };
const SELECTORS = {
  Neural_Amp_Modeler: { key: 'LoadedClone', root: 'Neural Amp Modeler', type: 9 },
  IR: { key: 'IR', root: 'Impulse Responses', type: 2 },
  'C-Verb': { key: 'ReverbFile', root: 'Reverbs', type: 12 },
} as const;
interface Directory { folders: string[]; files: string[] }
interface Call { path: string; method: string; arguments?: [string, number] }

function fixture(options: {
  failModule?: keyof typeof SELECTORS;
  changedModule?: keyof typeof SELECTORS;
  namFolders?: number;
  malformedNam?: boolean;
} = {}) {
  const calls: Call[] = [];
  const tree: Record<string, Directory> = {
    'Neural Amp Modeler': { folders: ['User', 'Tone 3000'], files: [] },
    'Neural Amp Modeler/User': { folders: [], files: ['Été.nam'] },
    'Neural Amp Modeler/Tone 3000': { folders: [], files: ['JCM800.nam'] },
    'Impulse Responses': { folders: ['Factory'], files: [] },
    'Impulse Responses/Factory': { folders: [], files: ['V30.wav'] },
    Reverbs: { folders: ['Spaces'], files: [] },
    'Reverbs/Spaces': { folders: [], files: ['Hall.wav'] },
  };
  if (options.namFolders) {
    tree['Neural Amp Modeler'] = { files: [],
      folders: Array.from({ length: options.namFolders }, (_, index) => `Folder${index}`) };
    for (const folder of tree['Neural Amp Modeler'].folders) {
      tree[`Neural Amp Modeler/${folder}`] = { folders: [], files: ['Direct.nam'] };
    }
  }
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? 'GET';
    const args = init?.body ? (JSON.parse(String(init.body)) as { arguments: [string, number] }).arguments : undefined;
    calls.push({ path: url.pathname, method, ...(args ? { arguments: args } : {}) });
    assert.equal(url.origin, `http://${HOST}`);
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    assert.ok(init?.signal);
    let result: unknown;
    if (url.pathname === '/api/v1/object-meta/Evil/API/FileAccess') {
      assert.equal(method, 'GET'); result = FILE_META;
    } else if (url.pathname.startsWith('/api/v1/object-meta/Evil/Engine/Patch/')) {
      assert.equal(method, 'GET');
      const module = decodeURIComponent(url.pathname.split('/').at(-1)!) as keyof typeof SELECTORS;
      const declaration = SELECTORS[module]; assert.ok(declaration, 'Only observed native selectors');
      if (module === options.failModule) throw new Error('Provider diagnostic containing token=private');
      result = { properties: { [declaration.key]: { type: 'string',
        'x-options': { fileType: declaration.type,
          startPath: module === options.changedModule ? 'Changed root' : declaration.root },
      } } };
    } else {
      assert.equal(url.pathname, '/api/v1/object-method/Evil/API/FileAccess/ls');
      assert.equal(method, 'POST'); assert.ok(args);
      assert.ok([0, 2, 9, 12].includes(args[1]));
      const directory = tree[args[0]]; assert.ok(directory, 'No invented root or path');
      result = { methodReturnValue: args[1] === 0 ? directory.folders
        : options.malformedNam && args[0] === 'Neural Amp Modeler/User' ? ['../outside.nam']
          : directory.files };
    }
    return new Response(JSON.stringify(result));
  };
  return { calls, fetcher };
}

test('HeadRush audit lists every native NAM/cab/reverb collection without bytes or mutations', async () => {
  const mock = fixture(), result = await auditHeadRushFiles(HOST, { fetch: mock.fetcher });
  assert.equal(result.complete, true);
  assert.deepEqual(result.files.map(file => [file.location, file.kind, file.role]), [
    ['Neural Amp Modeler/User/Été.nam', 'nam', undefined],
    ['Neural Amp Modeler/Tone 3000/JCM800.nam', 'nam', undefined],
    ['Impulse Responses/Factory/V30.wav', 'ir', 'cab'],
    ['Reverbs/Spaces/Hall.wav', 'ir', 'reverb'],
  ]);
  assert.ok(result.files.every(file => file.target === 'headrush' && file.verification === 'name-index'
    && Number.isFinite(Date.parse(file.observedAt)) && file.sha256 === undefined && file.resourceId === undefined));
  assert.ok(result.warnings.some(warning => warning.includes('noms observés uniquement')));
  assert.equal(mock.calls.length, 28);
  assert.ok(mock.calls.every(call => call.method === 'GET'
    || call.method === 'POST' && call.path === '/api/v1/object-method/Evil/API/FileAccess/ls'));
  assert.ok(mock.calls.every(call => !/\/files\/|download|upload|loadRig|saveRig|object-properties/.test(call.path)));
});

test('failed collection retains other observations and cannot establish absence for HeadRush', async () => {
  const mock = fixture({ failModule: 'IR' }), result = await auditHeadRushFiles(HOST, { fetch: mock.fetcher });
  assert.equal(result.complete, false);
  assert.equal(result.files.length, 3);
  assert.ok(result.files.some(file => file.role === 'reverb'), 'Continue after a failed cabinet collection');
  assert.ok(!result.files.some(file => file.role === 'cab'));
  assert.ok(result.warnings.some(warning => warning.includes('IR de baffle incomplet')));
  assert.ok(!JSON.stringify(result).includes('private'), 'Never expose provider diagnostic bodies');
});

test('unsafe names and changed selector metadata never become remote file evidence', async () => {
  const malformed = await auditHeadRushFiles(HOST, { fetch: fixture({ malformedNam: true }).fetcher });
  assert.equal(malformed.complete, false);
  assert.ok(!malformed.files.some(file => file.kind === 'nam'), 'Discard incomplete NAM collection');
  const changed = fixture({ changedModule: 'C-Verb' });
  const missingReverb = await auditHeadRushFiles(HOST, { fetch: changed.fetcher });
  assert.equal(missingReverb.complete, false, 'Reverb collection is required for full coverage');
  assert.ok(missingReverb.files.some(file => file.role === 'cab'));
  assert.ok(!changed.calls.some(call => call.arguments?.[0] === 'Changed root'));
});

test('per-collection request budget refuses incomplete inventory without dropping other roots', async () => {
  const mock = fixture({ namFolders: 33 }), result = await auditHeadRushFiles(HOST, { fetch: mock.fetcher });
  assert.equal(result.complete, false);
  assert.ok(!result.files.some(file => file.kind === 'nam'));
  assert.equal(result.files.length, 2);
  assert.equal(mock.calls.length, 128 + 8 + 8);
  assert.ok(mock.calls.length <= 3 * 128);
});

test('invalid hosts fail before network access', async () => {
  const mock = fixture();
  await assert.rejects(auditHeadRushFiles('http://elsewhere/private', { fetch: mock.fetcher }));
  assert.equal(mock.calls.length, 0);
});
