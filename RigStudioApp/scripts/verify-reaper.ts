/** Opt-in actual host qualification. Creates only a dedicated, silent, app-owned REAPER project. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { ReaperService } from '../electron/reaper.js';

const directory = resolve('artifacts', process.env.RIGSTUDIO_REAPER_TEST_DIR ?? `reaper-live-${Date.now()}`);
await mkdir(directory, { recursive: true });
const service = new ReaperService(directory, { templatePath: resolve('resources/reaper/bridge.lua') });
const evidence: Record<string, unknown> = { directory, startedAt: new Date().toISOString(), audioQualified: false, physicalMidiQualified: false };
try {
  let status = await service.launch();
  console.log(JSON.stringify({ phase: 'startup', directory, connected: status.connected, detail: status.detail }));
  for (let attempt = 0; !status.connected && attempt < 90; attempt++) {
    await new Promise(done => setTimeout(done, 2000));
    status = await service.status();
  }
  evidence.connection = status;
  assert.ok(status.connected, status.detail);
  const catalog = await service.catalog();
  evidence.catalogSize = catalog.length;
  evidence.tonePlugins = catalog.filter(fx => /tone3000/i.test(fx.name));
  let current = await service.create('RigStudio REAPER qualification', true);
  assert.equal(current.monitoring, false);
  assert.ok(current.effects.some(fx => /tone3000/i.test(fx.name)));
  assert.ok(current.effects.some(fx => /reaverbate/i.test(fx.name)));
  evidence.created = current;
  const compressor = catalog.find(fx => /^VST: ReaComp\b/i.test(fx.name));
  assert.ok(compressor, 'Bundled ReaComp must be detected');
  const originalOrder = current.effects.map(fx => fx.guid);
  current = await service.command({ action: 'addFx', payload: { ident: compressor.ident } });
  const added = current.effects.at(-1)!;
  assert.match(added.name, /ReaComp/i);
  current = await service.command({ action: 'moveFx', payload: { guid: added.guid, delta: -1 } });
  assert.equal(current.effects.at(-2)?.guid, added.guid);
  current = await service.command({ action: 'setEnabled', payload: { guid: added.guid, enabled: false } });
  assert.equal(current.effects.find(fx => fx.guid === added.guid)?.enabled, false);
  current = await service.command({ action: 'removeFx', payload: { guid: added.guid } });
  assert.deepEqual(current.effects.map(fx => fx.guid), originalOrder);
  evidence.chainEditing = true;
  const tone = current.effects.find(fx => /tone3000/i.test(fx.name))!;
  const toneBass = tone.parameters.find(param => param.name === 'toneBass');
  assert.ok(toneBass, 'TONE3000 automatable toneBass must be exposed');
  assert.ok(!tone.parameters.some(param => /^MIDI CC |^Program$/.test(param.name)));
  current = await service.command({ action: 'setParam', payload: { guid: tone.guid, ident: toneBass.ident, value: 0.4 } });
  assert.ok(Math.abs(current.effects.find(fx => fx.guid === tone.guid)!.parameters.find(param => param.ident === toneBass.ident)!.value - 0.4) < 0.001);
  const effect = current.effects.find(fx => /readelay/i.test(fx.name))!;
  assert.ok(effect);
  const parameter = effect.parameters.find(param => !param.toggle && param.name.toLowerCase().includes('wet')) ?? effect.parameters.find(param => !param.toggle)!;
  const first = 0.24, second = 0.61;
  current = await service.command({ action: 'setParam', payload: { guid: effect.guid, ident: parameter.ident, value: first } });
  assert.ok(Math.abs(current.effects.find(fx => fx.guid === effect.guid)!.parameters.find(param => param.ident === parameter.ident)!.value - first) < 0.001);
  current = await service.command({ action: 'captureScene', payload: { id: 'clean', name: 'Clean', midi: { type: 'pc', channel: 1, number: 0, device: -1 } } });
  current = await service.command({ action: 'setParam', payload: { guid: tone.guid, ident: toneBass.ident, value: 0.6 } });
  assert.ok(Math.abs(current.effects.find(fx => fx.guid === tone.guid)!.parameters.find(param => param.ident === toneBass.ident)!.value - 0.6) < 0.001);
  current = await service.command({ action: 'setParam', payload: { guid: effect.guid, ident: parameter.ident, value: second } });
  assert.ok(Math.abs(current.effects.find(fx => fx.guid === effect.guid)!.parameters.find(param => param.ident === parameter.ident)!.value - second) < 0.001);
  current = await service.command({ action: 'captureScene', payload: { id: 'lead', name: 'Lead', midi: { type: 'cc', channel: 1, number: 21, device: -1 } } });
  current = await service.command({ action: 'recallScene', payload: { id: 'clean' } });
  assert.equal(current.activeSceneId, 'clean');
  assert.ok(Math.abs(current.effects.find(fx => fx.guid === tone.guid)!.parameters.find(param => param.ident === toneBass.ident)!.value - 0.4) < 0.001);
  assert.ok(Math.abs(current.effects.find(fx => fx.guid === effect.guid)!.parameters.find(param => param.ident === parameter.ident)!.value - first) < 0.001);
  const id = current.projectId;
  const saved = await service.save();
  assert.equal(saved.snapshot?.dirty, false);
  evidence.saved = saved;
  const modified = await service.command({ action: 'setParam', payload: { guid: effect.guid, ident: parameter.ident, value: second } });
  assert.ok(Math.abs(modified.effects.find(fx => fx.guid === effect.guid)!.parameters.find(param => param.ident === parameter.ident)!.value - second) < 0.001);
  // Native open starts a new tab, leaving the previous modified project untouched.
  const reopened = await service.open(id);
  assert.equal(reopened.snapshot?.projectId, id);
  assert.equal(reopened.snapshot?.scenes.length, 2);
  assert.deepEqual(reopened.snapshot?.scenes.map(scene => ({ id: scene.id, midi: scene.midi })), [
    { id: 'clean', midi: { type: 'pc', channel: 1, number: 0, device: -1 } },
    { id: 'lead', midi: { type: 'cc', channel: 1, number: 21, device: -1 } },
  ]);
  assert.ok(Math.abs(reopened.snapshot!.effects.find(fx => fx.guid === effect.guid)!.parameters.find(param => param.ident === parameter.ident)!.value - first) < 0.001);
  assert.equal(reopened.snapshot?.monitoring, false);
  assert.ok(Math.abs(reopened.snapshot!.effects.find(fx => fx.guid === tone.guid)!.parameters.find(param => param.ident === toneBass.ident)!.value - 0.4) < 0.001);
  assert.deepEqual(reopened.snapshot?.effects.map(fx => fx.guid), originalOrder);
  evidence.reopened = reopened;
  evidence.ok = true;
} catch (error) {
  evidence.ok = false; evidence.error = error instanceof Error ? error.stack : String(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(directory, 'qualification.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ ok: evidence.ok, directory, error: evidence.error, catalogSize: evidence.catalogSize }));
}
