import test from 'node:test';
import assert from 'node:assert/strict';
import { tone3000SessionPresentation } from '../src/tone3000-session-workflow.js';
import type { Tone3000AuthStatus } from '../src/tone3000-domain.js';

function status(state: Tone3000AuthStatus['state']): Tone3000AuthStatus {
  return { state, clientId: 'existing-public-application', configured: true,
    encryptionAvailable: true, canRefresh: true, expiresAt: 1 };
}

test('stored expired access token with refresh never offers another login until server requires it', () => {
  for (const state of ['checking', 'connected', 'offline'] as const) {
    const view = tone3000SessionPresentation(status(state));
    assert.equal(view.canConnect, false);
    assert.equal(view.canVerify, true);
    assert.equal(view.connected, state === 'connected');
  }
});

test('only explicit disconnected or reauthorization states offer a new authorization', () => {
  for (const state of ['disconnected', 'reauth-required'] as const) {
    const view = tone3000SessionPresentation(status(state));
    assert.equal(view.canConnect, true);
    assert.equal(view.connected, false);
  }
  assert.equal(tone3000SessionPresentation(status('storage-error')).canConnect, false);
  assert.equal(tone3000SessionPresentation().connected, false);
});
