import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToneResource } from '../src/domain.js';
import type { HeadRushResourceUploader } from '../electron/headrush-resource-upload.js';
import { ResourceTargetTransfers } from '../electron/resource-target-transfer.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(ok => { resolve = ok; });
  return { promise, resolve };
}
function resource(id: string): ToneResource {
  return { id, name: id, kind: 'nam', url: '', description: '', metadata: { user: 'preserve' },
    retrievedAt: '2026-10-26T12:00:00Z', bindings: [{ target: 'valeton', confirmed: true, slot: 1 }], revision: 0,
    localFile: { sha256: 'a'.repeat(64), byteLength: 200, format: 'nam', fileName: `${id}.nam` } };
}
function fixture() {
  const events: string[] = [];
  const resources = new Map([['one', resource('one')], ['two', resource('two')]]);
  const originalRig = { id: 'untouched', blocks: [{ id: 'drive', settings: { Gain: 4 } }], dirty: true };
  const rigBefore = structuredClone(originalRig);
  const state = { hardwareBusy: false, saveFails: false, completeFails: false,
    applyFails: false, recoveryFails: false, previewGate: undefined as Promise<void> | undefined,
    applyGate: undefined as Promise<void> | undefined, pending: false, previewCounter: 0 };
  const linked = (current: ToneResource, target: 'headrush' | 'tone3000') => ({ ...current,
    bindings: [...current.bindings, { target, confirmed: true, fileName: target === 'headrush' ? 'Neural Amp Modeler/Tone 3000/Amp.nam' : 'Imported.t3kpreset' }],
    metadata: { ...current.metadata, imported: target } });
  const headrush = {
    invalidate() { events.push('headrush.invalidate'); },
    async preview(current: ToneResource, name: string) {
      events.push(`headrush.preview:${current.id}:${name}`); await state.previewGate;
      return { previewId: `headrush-${++state.previewCounter}`, expiresAt: '2099-01-01T00:00:00Z', resourceId: current.id,
        fileName: 'Amp.nam', path: 'Neural Amp Modeler/Tone 3000/Amp.nam', deviceName: 'HeadRush Core_3570',
        firmware: '5.2.0.2a405ee', byteLength: 200, sha256: 'a'.repeat(64) };
    },
    async apply(current: ToneResource, input: { previewId: string; confirm: boolean }) {
      events.push(`headrush.apply:${current.id}:${input.previewId}:${input.confirm}`);
      await state.applyGate; state.pending = true;
      if (state.applyFails) throw new Error('native uncertain');
      return { resource: linked(current, 'headrush'), path: 'Neural Amp Modeler/Tone 3000/Amp.nam', verified: true };
    },
    async complete(current: ToneResource) {
      events.push(`headrush.complete:${current.id}`);
      if (state.completeFails) throw new Error('journal locked');
      state.pending = false;
    },
    async recover(current: ToneResource) {
      events.push(`headrush.recover:${current.id}`);
      if (state.recoveryFails) throw new Error('missing from index');
      return { resource: linked(current, 'headrush'), path: 'Neural Amp Modeler/Tone 3000/Amp.nam', verified: true };
    },
  };
  const local = {
    async preview(current: ToneResource, input: { name: string }) {
      events.push(`local.preview:${current.id}:${input.name}`); await state.previewGate;
      return { previewId: `local-${++state.previewCounter}`, expiresAt: '2099-01-01T00:00:00Z', presetName: input.name,
        presetPath: 'C:/TONE3000/Imported.t3kpreset', bundlePath: 'C:/TONE3000/Imported', imageCopied: true };
    },
    async apply(current: ToneResource, input: { previewId: string; confirm: boolean }) {
      events.push(`local.apply:${current.id}:${input.previewId}:${input.confirm}`); await state.applyGate;
      if (state.applyFails) throw new Error('local import failed');
      return { resource: linked(current, 'tone3000'), presetPath: 'C:/TONE3000/Imported.t3kpreset',
        bundlePath: 'C:/TONE3000/Imported', imageCopied: true, message: 'Published local preset' };
    },
  };
  const transfers = new ResourceTargetTransfers({
    resource: id => resources.get(id),
    save: current => { events.push(`save:${current.id}`); if (state.saveFails) throw new Error('catalogue conflict');
      resources.set(current.id, current); return current; },
    headrush: headrush as unknown as HeadRushResourceUploader,
    local, hardwareBusy: () => state.hardwareBusy,
    invalidateRigPreviews: () => { events.push('rigPreviews.invalidate'); },
  });
  return { transfers, resources, events, state, originalRig, rigBefore };
}

test('target previews expose bounded receipts without changing resources or rigs', async () => {
  const f = fixture();
  const h = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Stage' });
  const l = await f.transfers.preview({ target: 'tone3000', resourceId: 'one', name: 'Studio' });
  assert.equal(h.target, 'headrush'); assert.equal(h.deviceName, 'HeadRush Core_3570');
  assert.equal(l.path, 'C:/TONE3000/Imported.t3kpreset'); assert.equal(l.target, 'tone3000');
  assert.deepEqual(f.resources.get('one'), resource('one')); assert.deepEqual(f.originalRig, f.rigBefore);
  assert.equal(f.events.some(value => value.startsWith('save:')), false);
  assert.equal(f.transfers.isBusy(), false); assert.equal(f.transfers.isWriting(), false);
});

test('target and resource identity cannot be substituted between preview and apply', async () => {
  for (const mismatch of ['target', 'resource'] as const) {
    const f = fixture(), preview = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
    await assert.rejects(f.transfers.apply({ target: mismatch === 'target' ? 'tone3000' : 'headrush',
      resourceId: mismatch === 'resource' ? 'two' : 'one', previewId: preview.id, confirm: true }), /incompatible/);
    await assert.rejects(f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true }), /absent/);
    assert.equal(f.events.some(value => value.includes('.apply:')), false);
  }
});

test('invalid destinations, missing resources, IRs and missing names fail before a target call', async () => {
  const f = fixture(); f.resources.set('ir', { ...resource('ir'), kind: 'ir', localFile: { ...resource('ir').localFile!, format: 'wav' } });
  for (const input of [{ target: 'other', resourceId: 'one', name: 'x' },
    { target: 'headrush', resourceId: 'absent', name: 'x' }, { target: 'headrush', resourceId: 'ir', name: 'x' },
    { target: 'headrush', resourceId: 'one', name: undefined }]) await assert.rejects(f.transfers.preview(input));
  assert.deepEqual(f.events, []);
});

test('confirmation is mandatory and a successful preview can only be applied once', async () => {
  const f = fixture(), preview = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
  await assert.rejects(f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: false }), /Confirmation/);
  const result = await f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true });
  assert.equal(result.path, preview.path);
  assert.deepEqual(f.events.slice(1), ['rigPreviews.invalidate', `headrush.apply:one:${preview.id}:true`, 'save:one', 'headrush.complete:one']);
  await assert.rejects(f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true }), /absent/);
  assert.deepEqual(f.originalRig, f.rigBefore); assert.equal(f.state.pending, false);
});

test('the shared lock covers preview, native apply, save and journal completion across targets', async () => {
  const f = fixture(), preview = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
  const gate = deferred(); f.state.applyGate = gate.promise;
  const operation = f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true });
  assert.equal(f.transfers.isBusy(), true); assert.equal(f.transfers.isWriting(), true);
  await assert.rejects(f.transfers.preview({ target: 'tone3000', resourceId: 'two', name: 'Other' }), /déjà en cours/);
  await assert.rejects(f.transfers.recover({ target: 'headrush', resourceId: 'one' }), /déjà en cours/);
  gate.resolve(); await operation;
  assert.equal(f.transfers.isBusy(), false); assert.equal(f.transfers.isWriting(), false);
});

test('an existing hardware operation blocks both local and physical resource transfers', async () => {
  const f = fixture(); f.state.hardwareBusy = true;
  for (const target of ['headrush', 'tone3000']) await assert.rejects(f.transfers.preview({ target, resourceId: 'one', name: 'Amp' }), /déjà en cours/);
  assert.deepEqual(f.events, []); assert.equal(f.transfers.isWriting(), false);
});

test('preview-only work has a busy lock but never claims to be writing', async () => {
  const f = fixture(), gate = deferred(); f.state.previewGate = gate.promise;
  const operation = f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
  assert.equal(f.transfers.isBusy(), true); assert.equal(f.transfers.isWriting(), false);
  gate.resolve(); await operation;
  assert.equal(f.transfers.isBusy(), false);
});

test('HeadRush save conflict preserves pending state and recovery persists without a second upload', async () => {
  const f = fixture(), preview = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
  f.state.saveFails = true;
  await assert.rejects(f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true }), /catalogue conflict/);
  assert.equal(f.state.pending, true); assert.equal(f.events.some(value => value.startsWith('headrush.complete:')), false);
  assert.equal(f.transfers.isBusy(), false); assert.equal(f.transfers.isWriting(), false);
  f.state.saveFails = false;
  const recovered = await f.transfers.recover({ target: 'headrush', resourceId: 'one' });
  assert.equal(recovered.path, preview.path); assert.equal(f.state.pending, false);
  assert.equal(f.events.filter(value => value.startsWith('headrush.apply:')).length, 1);
  assert.equal(f.events.filter(value => value.startsWith('headrush.recover:')).length, 1);
  assert.deepEqual(f.originalRig, f.rigBefore);
});

test('journal cleanup failure returns a warning after successful catalogue persistence', async () => {
  const f = fixture(), preview = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
  f.state.completeFails = true;
  const result = await f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true });
  assert.match(result.warnings!.join(' '), /journal attend/); assert.equal(f.resources.get('one')!.metadata.imported, 'headrush');
  assert.equal(f.state.pending, true); assert.equal(f.transfers.isWriting(), false);
});

test('local preset publication followed by save failure reports success and cannot replay its preview', async () => {
  const f = fixture(), preview = await f.transfers.preview({ target: 'tone3000', resourceId: 'one', name: 'Amp' });
  f.state.saveFails = true;
  const result = await f.transfers.apply({ target: 'tone3000', resourceId: 'one', previewId: preview.id, confirm: true });
  assert.equal(result.message, 'Published local preset'); assert.match(result.warnings!.join(' '), /liaison locale/);
  await assert.rejects(f.transfers.apply({ target: 'tone3000', resourceId: 'one', previewId: preview.id, confirm: true }), /absent/);
  assert.equal(f.events.filter(value => value.startsWith('local.apply:')).length, 1);
  assert.deepEqual(f.resources.get('one'), resource('one')); assert.deepEqual(f.originalRig, f.rigBefore);
});

test('native errors consume preview, do not save a binding and always release the shared lock', async () => {
  const f = fixture(), preview = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' });
  f.state.applyFails = true;
  await assert.rejects(f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true }), /native uncertain/);
  assert.equal(f.events.some(value => value.startsWith('save:')), false);
  assert.equal(f.transfers.isBusy(), false); assert.equal(f.transfers.isWriting(), false);
  await assert.rejects(f.transfers.apply({ target: 'headrush', resourceId: 'one', previewId: preview.id, confirm: true }), /absent/);
  assert.equal(f.events.filter(value => value.startsWith('headrush.apply:')).length, 1);
});

test('recovery refuses the local target and missing remote files without saving or changing any rig', async () => {
  const f = fixture();
  await assert.rejects(f.transfers.recover({ target: 'tone3000', resourceId: 'one' }), /concerne un envoi HeadRush/);
  f.state.recoveryFails = true;
  await assert.rejects(f.transfers.recover({ target: 'headrush', resourceId: 'one' }), /missing from index/);
  assert.equal(f.events.some(value => value.startsWith('save:')), false);
  assert.deepEqual(f.originalRig, f.rigBefore); assert.equal(f.transfers.isBusy(), false);
});

test('connection invalidation clears service capabilities for both destinations', async () => {
  const f = fixture(), h = await f.transfers.preview({ target: 'headrush', resourceId: 'one', name: 'Amp' }),
    l = await f.transfers.preview({ target: 'tone3000', resourceId: 'two', name: 'Other' });
  f.transfers.invalidate();
  for (const [target, resourceId, previewId] of [['headrush', 'one', h.id], ['tone3000', 'two', l.id]]) {
    await assert.rejects(f.transfers.apply({ target, resourceId, previewId, confirm: true }), /absent/);
  }
  assert.equal(f.events.filter(value => value === 'headrush.invalidate').length, 1);
  assert.equal(f.events.some(value => value.includes('.apply:')), false);
});
