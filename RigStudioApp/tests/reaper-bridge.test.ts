import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ReaperBridge, ReaperService, validateReaperSnapshot, validateReaperUserCommand } from '../electron/reaper.js';
import type { ReaperCommand, ReaperSnapshot, ReaperUserCommand } from '../src/reaper-domain.js';

interface RequestEnvelope {
  protocol: number; id: string; expiresAt: number;
  action: ReaperCommand['action']; payload?: unknown;
}

async function withMailbox(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'rigstudio-reaper-test-'));
  try { await run(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function receive(directory: string, afterId?: string): Promise<RequestEnvelope> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8')) as RequestEnvelope;
      if (value.id !== afterId) return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(5);
  }
  throw new Error('The bridge did not publish a complete request.');
}

async function answer(directory: string, request: RequestEnvelope, result: unknown): Promise<void> {
  await publishResponse(directory, { protocol: 1, id: request.id, ok: true, result });
}

async function publishResponse(directory: string, response: unknown): Promise<void> {
  const temporary = join(directory, 'test-response.tmp'), destination = join(directory, 'response.json');
  await writeFile(temporary, JSON.stringify(response));
  const deadline = Date.now() + 1000;
  while (true) {
    try {
      // Match Lua's remove/rename publication. Windows may retain a transient reader handle.
      await rm(destination, { force: true });
      await rename(temporary, destination);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')
          || Date.now() >= deadline) throw error;
      await delay(5);
    }
  }
}

test('REAPER transport publishes a bounded request and requires matching host confirmation', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 2000, pollMs: 5 });
    const started = Date.now();
    const pending = bridge.request({ action: 'setParam', payload: { guid: 'fx-guid', ident: 'gain', value: 0.25 } });
    const request = await receive(directory);
    assert.equal(request.protocol, 1);
    assert.match(request.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.ok(request.expiresAt > started && request.expiresAt <= Date.now() + 2000);
    assert.equal(request.action, 'setParam');
    assert.deepEqual(request.payload, { guid: 'fx-guid', ident: 'gain', value: 0.25 });
    const nativeState = { effects: [{ guid: 'fx-guid', parameters: [{ ident: 'gain', value: 0.25 }] }] };
    await answer(directory, request, nativeState);
    assert.deepEqual(await pending, nativeState);
  });
});

test('REAPER transport ignores a stale response instead of confirming another operation', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 2000, pollMs: 5 });
    let settled = false;
    const pending = bridge.request({ action: 'snapshot' }).finally(() => { settled = true; });
    const request = await receive(directory);
    await publishResponse(directory, { protocol: 1, id: 'old-request', ok: true, result: 'stale' });
    await delay(35);
    assert.equal(settled, false, 'An unrelated response must not confirm the current command.');
    await answer(directory, request, { version: '7.76/x64' });
    assert.deepEqual(await pending, { version: '7.76/x64' });
  });
});

test('REAPER transport serializes concurrent commands without overwriting a pending request', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 2000, pollMs: 5 });
    const first = bridge.request({ action: 'setEnabled', payload: { guid: 'fx', enabled: false } });
    const second = bridge.request({ action: 'setParam', payload: { guid: 'fx', ident: 'mix', value: 0.5 } });
    const firstRequest = await receive(directory);
    assert.equal(firstRequest.action, 'setEnabled');
    await delay(25);
    assert.equal((await receive(directory)).id, firstRequest.id);
    await rm(join(directory, 'request.json'));
    await answer(directory, firstRequest, 'first-confirmed');
    assert.equal(await first, 'first-confirmed');
    const secondRequest = await receive(directory, firstRequest.id);
    assert.equal(secondRequest.action, 'setParam');
    assert.notEqual(secondRequest.id, firstRequest.id);
    await answer(directory, secondRequest, 'second-confirmed');
    assert.equal(await second, 'second-confirmed');
  });
});

test('REAPER timeout removes an unconsumed command and never republishes it', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 250, pollMs: 5 });
    const failed = assert.rejects(bridge.request({ action: 'removeFx', payload: { guid: 'original-fx' } }));
    const original = await receive(directory);
    await failed;
    assert.equal((await readdir(directory)).includes('request.json'), false);
    await delay(30);
    assert.equal((await readdir(directory)).includes('request.json'), false, 'Timed-out mutations must not replay.');
    const next = bridge.request({ action: 'snapshot' });
    const request = await receive(directory);
    assert.notEqual(request.id, original.id);
    assert.equal(request.action, 'snapshot');
    await answer(directory, request, 'fresh-state');
    assert.equal(await next, 'fresh-state');
  });
});

test('REAPER timeout after host consumption remains unconfirmed and does not retry', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 200, pollMs: 5 });
    const failed = assert.rejects(bridge.request({ action: 'captureScene', payload: { id: 'scene-1', name: 'Lead' } }));
    await receive(directory);
    await rm(join(directory, 'request.json'));
    await failed;
    assert.deepEqual((await readdir(directory)).filter(name => name.startsWith('request')), []);
  });
});

test('REAPER uncertain mutation blocks another write until a fresh snapshot confirms host state', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 250, pollMs: 5 });
    const expired = assert.rejects(bridge.request({ action: 'setEnabled', payload: { guid: 'fx', enabled: false } }));
    await receive(directory);
    await expired;
    await assert.rejects(bridge.request({ action: 'removeFx', payload: { guid: 'fx' } }), /incertain|actualis/i);
    assert.equal((await readdir(directory)).includes('request.json'), false);
    const refresh = bridge.request({ action: 'snapshot' });
    const refreshRequest = await receive(directory);
    await answer(directory, refreshRequest, { effects: [{ guid: 'fx', enabled: false }] });
    await refresh;
    const write = bridge.request({ action: 'setEnabled', payload: { guid: 'fx', enabled: true } });
    const writeRequest = await receive(directory, refreshRequest.id);
    await answer(directory, writeRequest, 'confirmed');
    assert.equal(await write, 'confirmed');
  });
});

test('REAPER mailbox prevents two clients from dispatching concurrent mutations', async () => {
  await withMailbox(async directory => {
    const firstClient = new ReaperBridge(directory, { timeoutMs: 2000, pollMs: 5 });
    const secondClient = new ReaperBridge(directory, { timeoutMs: 2000, pollMs: 5 });
    const first = firstClient.request({ action: 'setEnabled', payload: { guid: 'fx', enabled: false } });
    const request = await receive(directory);
    await assert.rejects(secondClient.request({ action: 'removeFx', payload: { guid: 'fx' } }), /instance|occup/i);
    assert.equal((await receive(directory)).id, request.id);
    await answer(directory, request, 'original-command');
    assert.equal(await first, 'original-command');
  });
});

test('REAPER host error rejects the command while preserving subsequent queue execution', async () => {
  await withMailbox(async directory => {
    const bridge = new ReaperBridge(directory, { timeoutMs: 2000, pollMs: 5 });
    const failed = assert.rejects(bridge.request({ action: 'addFx', payload: { ident: 'missing-plugin' } }), /plugin unavailable/);
    const request = await receive(directory);
    await rm(join(directory, 'request.json'));
    await publishResponse(directory, { protocol: 1, id: request.id, ok: false, error: 'plugin unavailable' });
    await failed;
    const next = bridge.request({ action: 'snapshot' });
    const nextRequest = await receive(directory, request.id);
    await answer(directory, nextRequest, { effects: [] });
    assert.deepEqual(await next, { effects: [] });
  });
});

test('REAPER malformed or incompatible replies cannot become successful confirmation', async () => {
  for (const kind of ['invalid-json', 'wrong-protocol', 'nonboolean-ok'] as const) {
    await withMailbox(async directory => {
      const bridge = new ReaperBridge(directory, { timeoutMs: 200, pollMs: 5 });
      const rejected = assert.rejects(bridge.request({ action: 'snapshot' }), kind);
      const request = await receive(directory);
      if (kind === 'invalid-json') await writeFile(join(directory, 'response.json'), '{broken json');
      else await publishResponse(directory, {
        protocol: kind === 'wrong-protocol' ? 2 : 1,
        id: request.id, ok: kind === 'nonboolean-ok' ? 'true' : true, result: 'not-confirmed',
      });
      await rejected;
    });
  }
});

test('REAPER renderer command validation accepts explicit normalized and MIDI boundaries', () => {
  const valid: ReaperUserCommand[] = [
    { action: 'setParam', payload: { guid: '{FX}', ident: 'gain', value: 0 } },
    { action: 'setParam', payload: { guid: '{FX}', ident: 'gain', value: 1 } },
    { action: 'setEnabled', payload: { guid: '{FX}', enabled: false } },
    { action: 'moveFx', payload: { guid: '{FX}', delta: -1 } },
    { action: 'captureScene', payload: { id: 'scene-1', name: 'Étincelle', midi: { type: 'pc', channel: 1, number: 0, device: -1 } } },
    { action: 'updateScene', payload: { id: 'scene-1', name: 'Lead', midi: { type: 'cc', channel: 16, number: 127, device: 0 } } },
    { action: 'setMonitoring', payload: { enabled: false, input: 0 } },
  ];
  for (const command of valid) assert.deepEqual(validateReaperUserCommand(command), command);
});

test('REAPER renderer rejects internal operations and arbitrary filesystem commands', () => {
  for (const action of ['saveProject', 'openProject', 'createRig', 'catalog', 'snapshot', 'eval', 'runScript']) {
    assert.throws(() => validateReaperUserCommand({ action, payload: { path: 'C:/private/project.rpp', script: 'anything' } }), action);
  }
  for (const value of [null, undefined, [], {}, 'snapshot', { action: 'setParam' }]) {
    assert.throws(() => validateReaperUserCommand(value));
  }
});

test('REAPER renderer rejects malformed normalized values and invalid action payloads', () => {
  for (const value of [-0.01, 1.01, NaN, Infinity, -Infinity, '0.5', null, undefined]) {
    assert.throws(() => validateReaperUserCommand({ action: 'setParam', payload: { guid: 'fx', ident: 'mix', value } }));
  }
  for (const command of [
    { action: 'setParam', payload: { guid: '', ident: 'mix', value: 0.5 } },
    { action: 'setParam', payload: { guid: 'fx', ident: '', value: 0.5 } },
    { action: 'setEnabled', payload: { guid: 'fx', enabled: 'false' } },
    { action: 'moveFx', payload: { guid: 'fx', delta: 0 } },
    { action: 'moveFx', payload: { guid: 'fx', delta: 2 } },
    { action: 'setMonitoring', payload: { enabled: true, input: -1 } },
    { action: 'setMonitoring', payload: { enabled: true, input: 0.5 } },
    { action: 'captureScene', payload: { id: 'scene', name: '' } },
    { action: 'captureScene', payload: { id: '', name: 'Lead' } },
  ]) assert.throws(() => validateReaperUserCommand(command));
});

test('REAPER renderer rejects MIDI outside wire range and unsupported control types', () => {
  const valid = { type: 'pc', channel: 1, number: 0, device: -1 };
  for (const midi of [
    { ...valid, type: 'note' }, { ...valid, channel: 0 }, { ...valid, channel: 17 },
    { ...valid, channel: 1.5 }, { ...valid, number: -1 }, { ...valid, number: 128 },
    { ...valid, number: 2.5 }, { ...valid, device: -2 }, { ...valid, device: 0.5 },
  ]) assert.throws(() => validateReaperUserCommand({ action: 'captureScene', payload: { id: 'scene', name: 'Lead', midi } }));
});

function nativeSnapshot(overrides: Partial<ReaperSnapshot> = {}): ReaperSnapshot {
  return {
    protocol: 1, version: '7.76/x64', projectId: 'rig-1', name: 'Lead', projectPath: '',
    trackGuid: '{TRACK}', effects: [], scenes: [], dirty: true, monitoring: false, input: 0,
    audioInputs: ['Input 1'], midiInputs: [], warnings: [], ...overrides,
  };
}

test('REAPER snapshot validation checks plugin, parameter and scene data before renderer use', () => {
  const valid = nativeSnapshot({
    effects: [{ guid: '{FX}', ident: 'vst3:test', name: 'Delay', enabled: true, offline: false,
      parameters: [{ ident: 'mix', index: 0, name: 'Mix', value: 0.25, formatted: '25 %', step: 0.01, toggle: false }] }],
    scenes: [{ id: 'scene-1', name: 'Lead', midi: { type: 'pc', channel: 1, number: 0, device: -1 },
      fx: [{ guid: '{FX}', enabled: true, parameters: [{ ident: 'mix', value: 0.25 }] }] }],
    activeSceneId: 'scene-1', lastMidi: { type: 'pc', channel: 1, number: 0, value: 0, device: 0 },
  });
  assert.deepEqual(validateReaperSnapshot(valid), valid);
  const sparseHighIndex = structuredClone(valid);
  sparseHighIndex.effects[0].parameters[0].index = 2127;
  assert.deepEqual(validateReaperSnapshot(sparseHighIndex), sparseHighIndex);
  const invalid: unknown[] = [
    { ...valid, effects: [null] },
    { ...valid, effects: [valid.effects[0], valid.effects[0]] },
    { ...valid, effects: [{ ...valid.effects[0], enabled: 'true' }] },
    { ...valid, effects: [{ ...valid.effects[0], parameters: null }] },
    { ...valid, effects: [{ ...valid.effects[0], parameters: [valid.effects[0].parameters[0], valid.effects[0].parameters[0]] }] },
    { ...valid, effects: [{ ...valid.effects[0], parameters: [{ ...valid.effects[0].parameters[0], value: NaN }] }] },
    { ...valid, effects: [{ ...valid.effects[0], parameters: [{ ...valid.effects[0].parameters[0], index: -1 }] }] },
    { ...valid, effects: [{ ...valid.effects[0], parameters: [{ ...valid.effects[0].parameters[0], index: 4096 }] }] },
    { ...valid, effects: [{ ...valid.effects[0], parameters: [{ ...valid.effects[0].parameters[0], toggle: 1 }] }] },
    { ...valid, scenes: [null] },
    { ...valid, scenes: [valid.scenes[0], valid.scenes[0]] },
    { ...valid, scenes: [{ ...valid.scenes[0], fx: null }] },
    { ...valid, scenes: [{ ...valid.scenes[0], fx: [{ guid: '{FX}', enabled: true, parameters: [{ ident: 'mix', value: 1.1 }] }] }] },
    { ...valid, scenes: [{ ...valid.scenes[0], midi: { type: 'note', channel: 1, number: 0, device: -1 } }] },
    { ...valid, midiInputs: [{ id: -1, name: 'Footswitch' }] },
    { ...valid, lastMidi: { ...valid.lastMidi, value: 128 } },
    { ...valid, warnings: [null] },
    { ...valid, audioInputs: [null] },
  ];
  for (const corrupted of invalid) assert.throws(() => validateReaperSnapshot(corrupted));
});

class FakeHost extends ReaperBridge {
  readonly commands: ReaperCommand[] = [];
  constructor(directory: string, readonly handle: (command: ReaperCommand) => Promise<unknown>) {
    super(directory);
  }
  override async request(command: ReaperCommand): Promise<unknown> {
    this.commands.push(command);
    return this.handle(command);
  }
}

async function serviceFixture(directory: string, host: FakeHost): Promise<ReaperService> {
  const templatePath = join(directory, 'template.lua');
  await writeFile(templatePath, 'local directory = __RIGSTUDIO_BRIDGE_DIR__\n');
  const service = new ReaperService(directory, { templatePath, executable: 'test-reaper.exe', bridge: host });
  await service.prepare();
  await writeFile(join(directory, 'heartbeat.json'), '{}');
  return service;
}

test('REAPER library records a save only after native clean state and project file exist', async () => {
  await withMailbox(async directory => {
    let current = nativeSnapshot();
    const host = new FakeHost(directory, async command => {
      if (command.action === 'snapshot') return current;
      assert.equal(command.action, 'saveProject');
      if (command.action !== 'saveProject') throw new Error('Unexpected host command.');
      assert.equal(command.payload.path, join(directory, 'projects', 'rig-1.rpp'));
      await writeFile(command.payload.path, '<REAPER_PROJECT 0.1 7.76\n  <EXTSTATE RigStudio\n  >\n>\n');
      current = nativeSnapshot({ dirty: false, projectPath: command.payload.path });
      return current;
    });
    const service = await serviceFixture(directory, host);
    const status = await service.save();
    assert.equal(status.connected, true);
    assert.equal(status.snapshot?.dirty, false);
    assert.equal(status.rigs.length, 1);
    assert.equal(status.rigs[0].id, 'rig-1');
    assert.equal(status.rigs[0].path, current.projectPath);
    assert.deepEqual(host.commands.map(command => command.action), ['snapshot', 'saveProject', 'snapshot']);
    const receipt = JSON.parse(await readFile(join(directory, 'projects', 'rig-1.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(receipt.id, 'rig-1');
    assert.equal(receipt.name, 'Lead');
    assert.ok(typeof receipt.savedAt === 'string' && Number.isFinite(Date.parse(receipt.savedAt)));
    const freshService = await serviceFixture(directory, host);
    assert.deepEqual(await freshService.list(), status.rigs, 'A fresh app service must recover the saved project receipt.');
  });
});

test('REAPER save rejects native success without durable identity, correct path and clean file', async () => {
  for (const failure of ['missing-file', 'empty-file', 'dirty', 'wrong-id', 'wrong-path'] as const) {
    await withMailbox(async directory => {
      const host = new FakeHost(directory, async command => {
        if (command.action === 'snapshot') return nativeSnapshot();
        assert.equal(command.action, 'saveProject');
        if (command.action !== 'saveProject') throw new Error('Unexpected host command.');
        if (failure !== 'missing-file') await writeFile(command.payload.path, failure === 'empty-file' ? '' : '<REAPER_PROJECT fixture persisted correctly>');
        return nativeSnapshot({
          dirty: failure === 'dirty', projectId: failure === 'wrong-id' ? 'rig-2' : 'rig-1',
          projectPath: failure === 'wrong-path' ? join(directory, 'different.rpp') : command.payload.path,
        });
      });
      const service = await serviceFixture(directory, host);
      await assert.rejects(service.save(), /non confirm/);
      assert.deepEqual(await service.list(), [], `${failure}: no successful save receipt may be advertised.`);
      assert.equal((await readdir(join(directory, 'projects'))).includes('rig-1.json'), false);
    });
  }
});

test('REAPER library refuses path traversal and only opens recorded app-owned projects', async () => {
  await withMailbox(async directory => {
    const host = new FakeHost(directory, async () => { throw new Error('No host command expected.'); });
    const service = await serviceFixture(directory, host);
    for (const id of ['../foreign', 'C:/foreign.rpp', 'missing-rig']) await assert.rejects(service.open(id));
    await writeFile(join(directory, 'projects', 'rig-1.json'), JSON.stringify({
      id: 'rig-2', name: 'Forged identity', savedAt: new Date().toISOString(),
    }));
    await writeFile(join(directory, 'projects', 'rig-2.rpp'), '<REAPER_PROJECT fixture persisted correctly>');
    assert.deepEqual(await service.list(), []);
    assert.deepEqual(host.commands, []);
  });
});

test('REAPER stale heartbeat reports disconnection without sending queued commands', async () => {
  await withMailbox(async directory => {
    const host = new FakeHost(directory, async () => { throw new Error('No host command expected.'); });
    const service = await serviceFixture(directory, host);
    const past = new Date(Date.now() - 15_000);
    await utimes(join(directory, 'heartbeat.json'), past, past);
    const stale = await service.status();
    assert.equal(stale.connected, false);
    assert.deepEqual(host.commands, []);
    await rm(join(directory, 'heartbeat.json'));
    assert.equal((await service.status()).connected, false);
    assert.deepEqual(host.commands, []);
  });
});

test('REAPER launch reuses a verified host instead of spawning a duplicate audio process', async () => {
  await withMailbox(async directory => {
    const host = new FakeHost(directory, async command => {
      assert.equal(command.action, 'snapshot'); return nativeSnapshot();
    });
    const templatePath = join(directory, 'template.lua');
    await writeFile(templatePath, 'local directory = __RIGSTUDIO_BRIDGE_DIR__\n');
    let launches = 0;
    const service = new ReaperService(directory, { templatePath, bridge: host,
      executable: 'test-reaper.exe', launchProcess: async () => { launches++; },
    });
    await writeFile(join(directory, 'heartbeat.json'), '{}');
    assert.equal((await service.launch()).connected, true);
    assert.equal(launches, 0);
  });
});

test('REAPER bootstrap passes an isolated configuration and Lua script as distinct arguments', async () => {
  await withMailbox(async directory => {
    const host = new FakeHost(directory, async command => {
      assert.equal(command.action, 'snapshot'); return nativeSnapshot();
    });
    const templatePath = join(directory, 'template.lua');
    await writeFile(templatePath, 'local directory = __RIGSTUDIO_BRIDGE_DIR__\n');
    let launches = 0;
    const service = new ReaperService(directory, {
      templatePath, bridge: host, executable: 'C:/Program Files/REAPER (x64)/reaper.exe',
      launchProcess: async (executable, args) => {
        launches++;
        assert.equal(executable, 'C:/Program Files/REAPER (x64)/reaper.exe');
        assert.ok(args.includes('-newinst'));
        assert.equal(args.includes('-nonewinst'), false);
        const config = args[args.indexOf('-cfgfile') + 1];
        assert.equal(config, join(directory, 'reaper.ini'));
        assert.match(await readFile(config, 'utf8'), /\[REAPER\]/i);
        assert.equal(args.at(-1), join(directory, 'RigStudio.lua'));
        const script = await readFile(args.at(-1)!, 'utf8');
        assert.equal(script.includes('__RIGSTUDIO_BRIDGE_DIR__'), false);
        assert.ok(script.includes(directory.replaceAll('\\', '/')));
        await writeFile(join(directory, 'heartbeat.json'), '{}');
      },
    });
    const status = await service.launch();
    assert.equal(launches, 1);
    assert.equal(status.connected, true, 'Launching a process alone is insufficient; host must return a valid snapshot.');
    assert.equal(host.commands.length, 1);
  });
});

test('REAPER concurrent launch requests share one host startup and confirmed result', async () => {
  await withMailbox(async directory => {
    const host = new FakeHost(directory, async command => {
      assert.equal(command.action, 'snapshot'); return nativeSnapshot();
    });
    const templatePath = join(directory, 'template.lua');
    await writeFile(templatePath, 'local directory = __RIGSTUDIO_BRIDGE_DIR__\n');
    let launches = 0;
    const service = new ReaperService(directory, {
      templatePath, bridge: host, executable: 'test-reaper.exe',
      launchProcess: async () => {
        launches++;
        await delay(20);
        await writeFile(join(directory, 'heartbeat.json'), '{}');
      },
    });
    const first = service.launch(), second = service.launch();
    assert.equal(first, second, 'Concurrent IPC calls must await the same startup.');
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(launches, 1);
    assert.equal(firstResult.connected, true);
    assert.deepEqual(secondResult, firstResult);
    const later = service.launch();
    assert.notEqual(later, first, 'A completed launch must not cache future connection status.');
    assert.equal((await later).connected, true);
    assert.equal(launches, 1, 'A later launch reuses the live host.');
  });
});
