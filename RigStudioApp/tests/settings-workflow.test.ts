import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppSettings } from '../src/domain';
import { rebaseSettingsDraft, selectableTargets } from '../src/settings-workflow';

const base: AppSettings = { language: 'fr', revision: 1, ownedDevices: ['valeton', 'headrush', 'tone3000'], ai: { provider: 'manual', openaiModel: 'model-a', anthropicModel: 'model-b', webSearch: false } };
test('immediate language update keeps unsaved AI and device edits and advances their revision', () => {
  const draft: AppSettings = { ...base, ownedDevices: ['valeton'], ai: { ...base.ai, provider: 'anthropic', webSearch: true } };
  const saved: AppSettings = { ...base, language: 'ja', revision: 2 };
  const merged = rebaseSettingsDraft(draft, base, saved);
  assert.equal(merged.language, 'ja'); assert.equal(merged.revision, 2);
  assert.deepEqual(merged.ownedDevices, ['valeton']); assert.equal(merged.ai.provider, 'anthropic'); assert.equal(merged.ai.webSearch, true);
  assert.equal(base.language, 'fr'); assert.equal(base.ai.provider, 'manual');
});
test('clean fields follow newly saved settings while independent draft fields remain', () => {
  const saved: AppSettings = { ...base, language: 'de', revision: 2, ai: { ...base.ai, openaiModel: 'new-model' } };
  const merged = rebaseSettingsDraft({ ...base, ownedDevices: [] }, base, saved);
  assert.deepEqual(merged.ownedDevices, []); assert.equal(merged.ai.openaiModel, 'new-model');
  assert.deepEqual(rebaseSettingsDraft(base, base, saved), saved);
});
test('unowned current device stays inspectable without becoming an owned destination', () => {
  const owned: AppSettings['ownedDevices'] = ['valeton'];
  assert.deepEqual(selectableTargets(owned, 'headrush'), ['headrush', 'valeton']);
  assert.deepEqual(selectableTargets(owned, 'valeton'), ['valeton']);
  assert.deepEqual(selectableTargets([], 'tone3000'), ['tone3000']);
  assert.deepEqual(owned, ['valeton']);
});
