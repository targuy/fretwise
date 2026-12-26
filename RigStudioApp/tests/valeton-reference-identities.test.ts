import assert from 'node:assert/strict';
import test from 'node:test';
import valeton from '../electron/valeton-catalog.json';
import { valetonReferenceIdentity } from '../src/valeton-reference-identities.js';

const sourceModel = (name: string, module: number) => {
  const model = valeton.models.find(item => item.module === module && item.name === name);
  assert.ok(model, `${module}: ${name}`);
  return model;
};

test('every amp has an actual manufacturer and a physical model, independent of native labels', () => {
  const models = valeton.models.filter(item => item.module === 4 && item.kind !== 'None');
  assert.equal(models.length, 58);
  const names = new Set<string>();
  for (const model of models) {
    const resolved = valetonReferenceIdentity(model);
    assert.equal(resolved.physical, true, model.name);
    assert.notEqual(resolved.manufacturer, 'Valeton', model.name);
    assert.doesNotMatch(resolved.name, /\s·\s/);
    assert.ok(!names.has(`${resolved.manufacturer} ${resolved.name}`), `Distinct variant: ${model.name}`);
    names.add(`${resolved.manufacturer} ${resolved.name}`);
  }
  assert.deepEqual(
    ['Solo100 CL', 'Solo100 OD', 'Solo100 LD'].map(name => valetonReferenceIdentity(sourceModel(name, 4)).name),
    ['SLO-100 (Clean)', 'SLO-100 (Crunch)', 'SLO-100 (Overdrive)'],
  );
  assert.equal(valetonReferenceIdentity(sourceModel('Bog BlueV', 4)).manufacturer, 'Bogner');
  assert.equal(valetonReferenceIdentity(sourceModel('Foxy 30TB', 4)).name, 'AC30HW (Top Boost)');
});

test('cabinet references resolve the documented maker without assigning acoustic bodies a false brand', () => {
  const models = valeton.models.filter(item => item.module === 6 && item.kind !== 'None' && !item.name.startsWith('User IR'));
  assert.equal(models.length, 35);
  for (const model of models.slice(0, 30)) {
    const resolved = valetonReferenceIdentity(model);
    assert.equal(resolved.physical, true, model.name);
    assert.notEqual(resolved.manufacturer, 'Valeton', model.name);
  }
  for (const model of models.slice(30)) {
    assert.equal(valetonReferenceIdentity(model).physical, false, model.name);
  }
  assert.equal(valetonReferenceIdentity(sourceModel('UK 30 4x12', 6)).name, '1960A 4×12');
});

test('multi-word makers and spelling aliases are parsed without losing parts of the brand', () => {
  for (const [origin, manufacturer, name] of [
    ['TC Electronic Flashback', 'TC Electronic', 'Flashback'],
    ['Trace Elliot 4x10', 'Trace Elliot', '4x10'],
    ['B. K. Butler Tube Driver', 'B. K. Butler', 'Tube Driver'],
    ['Badcat Hot Cat', 'Bad Cat', 'Hot Cat'],
    ['Mesa Boogie 5-band EQ', 'Mesa/Boogie', '5-band EQ'],
    ['ProCo The Rat (LM308 Ver. )', 'Pro Co', 'The Rat (LM308 Ver. )'],
    ['Boss BD-2\nExtra source metadata', 'BOSS', 'BD-2'],
  ]) {
    const actual = valetonReferenceIdentity({ module: 2, name: 'Native alias', origin });
    assert.equal(actual.manufacturer, manufacturer);
    assert.equal(actual.name, name);
  }
});

test('unknown origins and original algorithms never invent an external physical equipment identity', () => {
  for (const origin of ['', '/', 'Original', 'Original: TS-style overdrive', '过载 Drive']) {
    const actual = valetonReferenceIdentity({ module: 2, name: 'Original effect', origin });
    assert.equal(actual.physical, false);
    assert.equal(actual.manufacturer, 'Valeton');
    assert.equal(actual.name, 'Original effect');
  }
});
