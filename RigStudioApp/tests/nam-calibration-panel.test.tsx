import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { NamCalibrationFacts, namCalibrationFacts } from '../src/NamCalibrationPanel.js';
import type { ToneResource } from '../src/domain.js';

function resource(): ToneResource {
  return { id: `local:${'a'.repeat(64)}`, url: '', name: 'QA NAM', description: '', kind: 'nam',
    retrievedAt: '2026-10-27T00:00:00Z', bindings: [],
    localFile: { sha256: 'a'.repeat(64), format: 'nam', fileName: 'QA.nam', byteLength: 100 },
    metadata: { namCalibration: { schema: 1, sha256: 'a'.repeat(64), status: 'documented', fingerprint: 'qa',
      values: { inputLevelDbu: 12, inputGainDb: 0.75, outputGainDb: -3 },
      evidence: [{ source: 'nam-metadata', reference: `sha256:${'a'.repeat(64)}`, field: 'inputLevelDbu',
        value: 12, unit: 'dBu', scope: 'file' }], warnings: [] } } };
}

test('calibration facts keep absolute references and gain trims separate without normalizing declared numbers', () => {
  const original = resource(), before = structuredClone(original);
  const facts = namCalibrationFacts(original);
  assert.deepEqual(facts.values, { inputLevelDbu: 12, inputGainDb: 0.75, outputGainDb: -3 });
  const markup = renderToStaticMarkup(<NamCalibrationFacts resource={original} locale="fr"/>);
  assert.match(markup, /12<!-- --> <!-- -->dBu|12 dBu/);
  assert.match(markup, /0,75<!-- --> <!-- -->dB|0,75 dB/);
  assert.match(markup, /Une référence en dBu n’est pas un ajustement de gain en dB/);
  assert.deepEqual(original, before);
});

test('another NAM hash cannot display borrowed calibration values or evidence', () => {
  const original = resource(); original.localFile!.sha256 = 'b'.repeat(64);
  const facts = namCalibrationFacts(original);
  assert.equal(facts.status, 'conflict');
  assert.deepEqual(facts.values, {}); assert.deepEqual(facts.evidence, []);
  assert.equal(facts.warnings.length, 1);
});

test('non-finite levels and inconsistent source units stay out of the displayed facts', () => {
  const original = resource();
  original.metadata.namCalibration = { schema: 1, status: 'incomplete',
    values: { inputLevelDbu: Number.POSITIVE_INFINITY, outputGainDb: Number.NaN, inputGainDb: 0.75 },
    evidence: [{ source: 'tone3000-description', reference: 'https://www.tone3000.com/tones/42',
      field: 'inputGainDb', value: 0.75, unit: 'dBu', scope: 'package' }], warnings: [] };
  const facts = namCalibrationFacts(original);
  assert.deepEqual(facts.values, { inputGainDb: 0.75 }); assert.deepEqual(facts.evidence, []);
});

test('A2 internal variant evidence stays informational beside effective root levels', () => {
  const original = resource();
  const calibration = original.metadata.namCalibration as { values: Record<string, number>; evidence: unknown[] };
  calibration.evidence.push({ source: 'nam-metadata', reference: `sha256:${'a'.repeat(64)}`,
    path: '$.config.submodels[0].model.metadata.input_level_dbu', field: 'inputLevelDbu',
    value: 18, unit: 'dBu', scope: 'file' });
  assert.equal(namCalibrationFacts(original).values.inputLevelDbu, 12);
  const markup = renderToStaticMarkup(<NamCalibrationFacts resource={original} locale="fr"/>);
  assert.equal((markup.match(/Variante interne \(information\)/g) ?? []).length, 1);
  assert.match(markup, /les niveaux effectifs viennent de la racine/);
});
