"""Browser-to-desktop handoff stays context-only and replaces legacy authoring."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[1]


def test_rig_studio_links_context_changes_and_no_automatic_generation() -> None:
    """Exercise real browser module, including stale-context and fallback behavior."""
    node = shutil.which("node")
    if not node:
        # Rig Studio's locked Pixi environment owns Node on this workstation.
        candidates = list((ROOT / "RigStudioApp/.pixi/envs/default").glob("node.exe"))
        node = str(candidates[0]) if candidates else None
    if not node:
        pytest.skip("Node is required for the browser handoff contract")
    script = r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const source = fs.readFileSync(process.argv[1]).toString('base64');
  const {buildRigStudioUrl, initRigStudio} = await import('data:text/javascript;base64,' + source);
  const malicious = {artist: 'AC/DC & Friends', title: 'Été #1 + β', genre: 'Rock',
    description: 'Solo\nclair', token: 'private', host: 'evil.invalid', path: 'C:/private'};
  const url = new URL(buildRigStudioUrl('create', malicious));
  assert.equal(url.protocol, 'rigstudio:');
  assert.equal(url.host, 'fretwise');
  assert.equal(url.pathname, '/create');
  assert.deepEqual([...url.searchParams.keys()], ['artist', 'title', 'genre', 'description']);
  assert.equal(url.searchParams.get('artist'), malicious.artist);
  assert.equal(url.searchParams.get('title'), malicious.title);
  assert.equal(url.searchParams.get('description'), 'Solo clair');
  assert.equal(buildRigStudioUrl('library', malicious), 'rigstudio://fretwise/library');
  assert.throws(() => buildRigStudioUrl('apply', malicious));
  const bounded = new URL(buildRigStudioUrl('search', {artist: '😀'.repeat(300),
    title: '\ud800bad\udc00', description: 'x'.repeat(3000)}));
  assert.equal(bounded.searchParams.get('artist').length, 200);
  assert.equal(bounded.searchParams.get('title'), 'bad');
  assert.equal(bounded.searchParams.get('description').length, 2000);
  class Element {
    constructor(action) {
      this.dataset = {rigstudioAction: action}; this.value = ''; this.handlers = {};
    }
    addEventListener(name, fn) {this.handlers[name] = fn;}
    setAttribute(name, value) {this[name] = value;}
    getAttribute(name) {return this[name] ?? null;}
    removeAttribute(name) {delete this[name];}
  }
  const links = ['create', 'search', 'library'].map(action => new Element(action));
  const fields = Object.fromEntries(['rigstudio-song', 'rigstudio-description',
    'rigstudio-status', 'rigstudio-copy'].map(id => [id, new Element()]));
  let copied;
  globalThis.location = {origin: 'https://fretwise.test'};
  globalThis.window = {setInterval() {}};
  globalThis.document = {hidden: false, addEventListener() {}};
  globalThis.fetch = async () => ({ok: true, json: async () => ({devices: []})});
  const controller = initRigStudio({root: {
    querySelectorAll: () => links, getElementById: id => fields[id],
  }, clipboard: {writeText: async value => {copied = value;}}});
  controller.setContext({artist: 'Artist A', title: 'Song A'});
  assert.equal(fields['rigstudio-song'].textContent, 'Artist A — Song A');
  fields['rigstudio-description'].value = 'Warm solo';
  fields['rigstudio-description'].handlers.input();
  assert.equal(new URL(links[0].href).searchParams.get('description'), 'Warm solo');
  links[0].handlers.click();
  assert.match(fields['rigstudio-status'].textContent, /Ouverture demandée/);
  assert.doesNotMatch(fields['rigstudio-status'].textContent, /succès|ouverte|connecté/);
  controller.setContext({artist: 'Artist B', title: 'Song B'});
  assert.equal(fields['rigstudio-description'].value, '');
  assert.equal(new URL(links[1].href).searchParams.get('title'), 'Song B');
  assert.equal(new URL(links[0].href).searchParams.has('description'), false);
  await fields['rigstudio-copy'].handlers.click();
  assert.equal(copied, 'Artist B — Song B');
  controller.setContext();
  assert.equal(fields['rigstudio-song'].textContent, 'Tous vos rigs');

  // Installed edition: the song alone travels; no server state, no polling.
  globalThis.fetch = () => { throw Error('unexpected request'); };
  globalThis.window = {setInterval() { throw Error('unexpected polling'); }};
  const alone = ['create', 'search', 'library'].map(action => new Element(action));
  const standalone = initRigStudio({root: {
    documentElement: {dataset: {rigTools: 'off'}},
    querySelectorAll: () => alone, getElementById: id => fields[id],
  }, clipboard: {writeText: async () => {}}});
  assert.equal(standalone.standalone, true);
  assert.equal(controller.standalone, false);
  standalone.setContext({artist: 'AC/DC', title: 'T.N.T.', genre: 'Rock',
    filename: 'AC_DC - T.N.T..gp'});
  const sent = new URL(alone[0].href);
  assert.deepEqual([...sent.searchParams.keys()], ['artist', 'title', 'genre']);
  assert.equal(sent.searchParams.get('artist'), 'AC/DC');
  assert.equal(sent.searchParams.get('title'), 'T.N.T.');
})().catch(error => {console.error(error); process.exitCode = 1;});
"""
    result = subprocess.run(
        [node, "-e", script, str(ROOT / "src/fretwise/web/static/js/rig-studio.js")],
        capture_output=True, text=True, encoding="utf-8", timeout=30,
    )
    assert result.returncode == 0, result.stderr


def test_main_page_replaces_legacy_authoring_with_native_links() -> None:
    """The served entry point cannot reach the former prompt/copy/save authoring UI."""
    html = (ROOT / "src/fretwise/web/static/index.html").read_text(encoding="utf-8")
    main = (ROOT / "src/fretwise/web/static/js/main.js").read_text(encoding="utf-8")
    assert 'id="btn-rigstudio"' in html
    assert 'data-rigstudio-action="create"' in html
    assert 'data-rigstudio-action="search"' in html
    assert 'data-rigstudio-action="library"' in html
    assert 'id="rig-verify-ai-btn"' not in html
    assert 'id="gear-verify-panel"' not in html
    assert "fetchGearVerificationPrompt" not in main
    assert "saveGearSheet" not in main
    assert "headrush.open()" not in main
    assert "const rigStudio = initRigStudio()" in main
    assert 'id="rig-legacy-sheet"' in html


def test_library_rig_context_and_late_headrush_response_are_isolated() -> None:
    """A library click needs no viewer; late A must not install A controls under B."""
    node = shutil.which("node")
    if not node:
        pytest.skip("Node is required for the panel orchestration contract")
    script = r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync(process.argv[1], 'utf8');
const start = source.indexOf('async function _loadRig(filename)');
const end = source.indexOf('function _fallbackRigView(filename)', start);
const functions = source.slice(start, end);
const harness = `
let _rigLoadEpoch = 0, _lastRigFile = null, _lastRig = null;
const currentFile = null;
const fields = new Map();
const document = {getElementById: id => {
  if (!fields.has(id)) fields.set(id, {style: {}, hidden: true});
  return fields.get(id);
}};
const window = {location: {origin: 'https://fretwise.test'}};
const contexts = [], rendered = [], pending = new Map();
const rigStudio = {setContext: data => contexts.push(data)};
const fetchRig = async filename => ({
  artist: 'Enriched ' + filename, song: filename, genre: 'Blues',
});
const _fallbackRigView = filename => ({artist: 'Fallback', song: filename});
const headrush = {refreshDevices: async () => {}, isActive: () => true,
  fetchRigView: (artist, title) => new Promise(resolve => pending.set(title, resolve)),
  renderRigView: (view, payload) => rendered.push(payload),
};
${functions}
return (async () => {
  const a = _loadRig('A');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contexts.at(-1).artist, 'Enriched A', 'library metadata loads without currentFile');
  const b = _loadRig('B');
  await new Promise(resolve => setImmediate(resolve));
  pending.get('B')({title: 'B'});
  await b;
  pending.get('A')({title: 'A'});
  await a;
  assert.deepEqual(rendered, [{title: 'B'}]);
  assert.equal(contexts.at(-1).title, 'B');
  assert.equal(_lastRigFile, 'B');
  assert.equal(window.__fretwiseSong.title, 'B');
})();`;
new Function('assert', harness)(assert).catch(error => {
  console.error(error); process.exitCode = 1;
});
"""
    result = subprocess.run(
        [node, "-e", script, str(ROOT / "src/fretwise/web/static/js/main.js")],
        capture_output=True, text=True, encoding="utf-8", timeout=30,
    )
    assert result.returncode == 0, result.stderr
