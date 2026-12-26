import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import type { Rig } from '../src/domain.js';
import type { ReaperCommand, ReaperSnapshot, ReaperStatus } from '../src/reaper-domain.js';
import type { ReaperService } from '../electron/reaper.js';
import { createToneRigInReaper } from '../electron/tone-reaper.js';
import { decodeTonePresetRig } from '../electron/tone-native.js';
import { ToneSourceVault } from '../electron/tone-source-vault.js';
import { encodeTonePreset, parseTonePreset, getToneProperty, setToneProperty, toneEmbeddedDigests,
  type ToneTree, type TonePresetDocument } from '../electron/tone-preset.js';

type Host = Pick<ReaperService, 'status' | 'create' | 'loadTonePreset'>;
type LoadPayload = Extract<ReaperCommand, { action: 'loadTonePreset' }>['payload'];
const artifacts = resolve(import.meta.dirname, '../artifacts');
function tree(type: string, properties: Record<string, string | number | boolean> = {}, children: ToneTree[] = []): ToneTree {
  const node: ToneTree = { type, properties: [], children };
  for (const [name, value] of Object.entries(properties)) {
    if (typeof value === 'number' && name !== 'schemaVersion') node.properties.push({ name, value: { type: 'double', value } });
    else setToneProperty(node, name, value);
  }
  return node;
}

function sourceFixture(): Buffer {
  const nam = tree('ChainBlock', { id: 'source-nam', type: 'nam', enabled: true, inputGain: 0.437123456789, mix: 0.8 });
  nam.properties.push({ name: 'modelData', value: { type: 'binary', data: Buffer.from('SYNTHETIC NAM LOCAL ONLY') } },
    { name: 'futureCapture', value: { type: 'opaque', marker: 200, data: Buffer.from([99, 11, 255]) } });
  const ir = tree('ChainBlock', { id: 'source-ir', type: 'ir', enabled: false, mix: 0.3 });
  ir.properties.push({ name: 'irData', value: { type: 'binary', data: Buffer.from('SYNTHETIC IR LOCAL ONLY') } });
  return encodeTonePreset({ format: 'T3KH', trailing: Buffer.from('opaque trailing bytes'),
    header: tree('T3KPresetHeader', { name: 'Original', id: '1'.repeat(32) }),
    root: tree('T3KPreset', { schemaVersion: 1, name: 'Original', id: '1'.repeat(32) }, [
      tree('Params', {}, [tree('Param', { id: 'inputLevel', value: 0.532987654321 })]),
      tree('ChainSnapshot', { stereoMode: true, routingExtension: 'opaque routing' }, [
        tree('ChainBlocks', {}, [nam, tree('ChainBlock', { id: 'opaque-insert', type: 'insert', pluginPath: 'retained' })]),
        tree('RightChainBlocks', {}, [ir]),
      ]),
    ]) });
}

function identityFree(bytes: Uint8Array): Buffer {
  const doc = parseTonePreset(bytes);
  for (const node of [doc.root, ...(doc.header ? [doc.header] : [])]) {
    setToneProperty(node, 'name', 'Identity removed'); setToneProperty(node, 'id', '0'.repeat(32));
  }
  return encodeTonePreset(doc);
}
function snapshot(effects: ReaperSnapshot['effects'] = [{ guid: 'tone-guid', name: 'VST3: TONE3000 (TONE3000)',
  ident: 'Tone3000.vst3', enabled: true, offline: false, parameters: [] }]): ReaperSnapshot {
  return { protocol: 1, bridgeVersion: 2, version: 'fixture', projectId: 'project-id', name: 'PC rig', projectPath: '',
    trackGuid: 'track-guid', effects, scenes: [], dirty: true, monitoring: false, input: 0,
    audioInputs: [], midiInputs: [], warnings: [] };
}
function status(connected = true): ReaperStatus {
  return { installed: true, connected, bridgePath: 'fixture-only', detail: '', rigs: [], snapshot: snapshot() };
}
async function fixture(t: TestContext) {
  await mkdir(artifacts, { recursive: true });
  const directory = await mkdtemp(join(artifacts, 'tone-reaper-test-'));
  t.after(async () => {
    const rel = relative(artifacts, directory);
    assert.ok(rel && !rel.startsWith('..'));
    await rm(directory, { recursive: true, force: true });
  });
  const source = sourceFixture(), vault = new ToneSourceVault(join(directory, 'vault'));
  const rig: Rig = { ...decodeTonePresetRig(source), toneNative: await vault.retain(source, 'Original.t3kpreset') };
  return { directory, presetDirectory: join(directory, 'published'), source, vault, rig };
}
async function presets(directory: string): Promise<{ path: string; bytes: Buffer; doc: TonePresetDocument }[]> {
  const result = [];
  for (const name of await readdir(directory)) {
    if (!name.startsWith('RigStudio-') || !name.endsWith('.t3kpreset')) continue;
    const path = join(directory, name), bytes = await readFile(path);
    result.push({ path, bytes, doc: parseTonePreset(bytes) });
  }
  return result;
}

test('TONE to REAPER refuses an old running bridge before publishing or creating a project', async t => {
  const f = await fixture(t);
  const host: Host = {
    status: async () => ({ ...status(), snapshot: { ...snapshot(), bridgeVersion: undefined } }),
    create: async () => { throw new Error('Old bridge must not create a project'); },
    loadTonePreset: async () => { throw new Error('Old bridge must not load a program'); },
  };
  await assert.rejects(createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory), /Connecteur REAPER ancien/);
  await assert.rejects(readdir(f.presetDirectory), { code: 'ENOENT' });
});

test('TONE to REAPER publishes unique complete presets before creation and removes only confirmed primer', async t => {
  const f = await fixture(t), calls: string[] = [], requests: LoadPayload[] = [];
  const originalRig = structuredClone(f.rig);
  await mkdir(f.presetDirectory); await writeFile(join(f.presetDirectory, 'Personal.t3kpreset'), 'personal preset');
  const loaded = { ...snapshot(), name: 'Confirmed host state' };
  const host: Host = {
    status: async () => { calls.push('status'); return status(); },
    create: async (name, starter) => {
      calls.push('create'); assert.equal(name, f.rig.name); assert.equal(starter, true);
      assert.ok((await presets(f.presetDirectory)).length >= 2, 'Both complete presets precede plugin instantiation');
      return snapshot();
    },
    loadTonePreset: async payload => {
      calls.push('load'); requests.push(payload);
      assert.equal(payload.guid, 'tone-guid');
      assert.notEqual(payload.presetId, payload.primerId);
      assert.notEqual(payload.presetName, payload.primerName);
      const published = await presets(f.presetDirectory);
      for (const [id, name] of [[payload.presetId, payload.presetName], [payload.primerId, payload.primerName]]) {
        const preset = published.find(item => `user:${getToneProperty(item.doc.root, 'id')}` === id);
        assert.ok(preset); assert.equal(getToneProperty(preset.doc.root, 'name'), name);
        assert.notEqual(getToneProperty(preset.doc.root, 'id'), '1'.repeat(32));
        assert.deepEqual(identityFree(preset.bytes), identityFree(f.source), 'Settings, topology, opaque bytes and exact floats survive');
        assert.deepEqual(toneEmbeddedDigests(preset.doc), toneEmbeddedDigests(parseTonePreset(f.source)));
      }
      return loaded;
    },
  };
  assert.equal(await createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory), loaded);
  assert.deepEqual(calls, ['status', 'create', 'load']);
  assert.equal((await presets(f.presetDirectory)).length, 1);
  const firstId = getToneProperty((await presets(f.presetDirectory))[0].doc.root, 'id');
  assert.equal(`user:${firstId}`, requests[0].presetId);
  await createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory);
  assert.equal((await presets(f.presetDirectory)).length, 2, 'Every target remains available for saved projects');
  assert.notEqual(requests[0].presetId, requests[1].presetId);
  assert.notEqual(requests[0].presetName, requests[1].presetName);
  assert.equal(await readFile(join(f.presetDirectory, 'Personal.t3kpreset'), 'utf8'), 'personal preset');
  assert.deepEqual(await f.vault.read(f.rig.toneNative!), f.source);
  assert.deepEqual(f.rig, originalRig);
});

test('TONE to REAPER preserves edited native settings in target and primer', async t => {
  const f = await fixture(t);
  f.rig.blocks[0].settings.inputLevel = -3;
  f.rig.blocks[1].settings.mix = 61;
  f.rig.blocks[2].enabled = true;
  const host: Host = { status: async () => status(), create: async () => snapshot(), loadTonePreset: async () => {
    for (const preset of await presets(f.presetDirectory)) {
      const decoded = decodeTonePresetRig(preset.bytes);
      assert.equal(decoded.blocks[0].settings.inputLevel, -3);
      assert.equal(decoded.blocks[1].settings.mix, 61);
      assert.equal(decoded.blocks[2].enabled, true);
      assert.deepEqual(toneEmbeddedDigests(preset.doc), toneEmbeddedDigests(parseTonePreset(f.source)));
    }
    return snapshot();
  } };
  await createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory);
  assert.deepEqual(await f.vault.read(f.rig.toneNative!), f.source);
});

test('TONE to REAPER offline status publishes no files and creates no project', async t => {
  const f = await fixture(t);
  const host: Host = { status: async () => status(false), create: async () => assert.fail('Offline create'),
    loadTonePreset: async () => assert.fail('Offline load') };
  await assert.rejects(createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory), /connectez/);
  await assert.rejects(readdir(f.presetDirectory), { code: 'ENOENT' });
  assert.deepEqual(await f.vault.read(f.rig.toneNative!), f.source);
});

test('TONE to REAPER host confirmation failure propagates and keeps both presets for recovery', async t => {
  const f = await fixture(t), failure = new Error('Loaded preset ID mismatch');
  const host: Host = { status: async () => status(), create: async () => snapshot(),
    loadTonePreset: async () => { throw failure; } };
  await assert.rejects(createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory), error => error === failure);
  assert.equal((await presets(f.presetDirectory)).length, 2, 'Unconfirmed selection must not remove the primer');
  assert.deepEqual(await f.vault.read(f.rig.toneNative!), f.source);
});

test('TONE to REAPER project failure or missing VST3 never proceeds to load', async t => {
  for (const mode of ['create-failure', 'missing-plugin'] as const) {
    const f = await fixture(t);
    const host: Host = { status: async () => status(), create: async () => {
      if (mode === 'create-failure') throw new Error('Host project failed');
      return snapshot([]);
    }, loadTonePreset: async () => assert.fail('No valid TONE3000 instance') };
    await assert.rejects(createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory),
      mode === 'create-failure' ? /Host project failed/ : /plugin TONE3000 VST3 manque/);
    assert.equal((await presets(f.presetDirectory)).length, 2);
  }
});

test('TONE to REAPER rejects generic rigs and changed vault sources before host access', async t => {
  const f = await fixture(t);
  const host: Host = { status: async () => assert.fail('Invalid source host access'),
    create: async () => assert.fail('Invalid source create'), loadTonePreset: async () => assert.fail('Invalid source load') };
  const generic = structuredClone(f.rig); delete generic.toneNative;
  await assert.rejects(createToneRigInReaper(host, f.vault, generic, f.presetDirectory), /preset natif TONE3000/);
  await writeFile(join(f.vault.directory, `${f.rig.toneNative!.sha256}.t3kpreset`), Buffer.alloc(f.source.length));
  await assert.rejects(createToneRigInReaper(host, f.vault, f.rig, f.presetDirectory), /Empreinte/);
  await assert.rejects(readdir(f.presetDirectory), { code: 'ENOENT' });
});
