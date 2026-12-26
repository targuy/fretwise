"""Execute local library import and safe scene/file rendering in the shared UI."""

from __future__ import annotations

from tests.test_web_rig_ai_ui import _run_ui


def test_library_import_is_local_bounded_admin_only_and_preserves_raw_json() -> None:
    _run_ui(r"""
  const container = new Element();
  const el = name => container.querySelector(`[data-ai="${name}"]`);
  const calls = [];
  let listing = {available: false, files: 0, capturedAt: null};
  let postStatus = 200;
  global.fetch = async (url, options) => {
    calls.push({url, options});
    if (url === '/api/rig-ai/settings') return response(settings);
    assert.equal(url, '/api/devices/headrush/file-inventory', 'No device endpoint is allowed');
    if (options?.method === 'POST') {
      if (postStatus !== 200) return response({detail: 'Clé JSON répétée : entries'}, postStatus);
      listing = {available: true, files: 12, capturedAt: '2026-10-14T18:00:00Z'};
      return response({available: true, files: 12});
    }
    return response(listing);
  };
  const controller = module.initRigAiSettings({container});
  await controller.refresh();
  assert.match(container.innerHTML, /Bibliothèque NAM\/IR/);
  assert.match(container.innerHTML, /sans contacter ni modifier le HeadRush/);
  assert.match(el('library-summary').textContent, /Aucun inventaire/);
  assert.equal(el('library-file').disabled, false);

  await el('library-import').trigger();
  assert.match(el('library-status').textContent, /Choisissez d’abord/);
  el('library-file').files = [{size: 4 * 1024 * 1024 + 1,
    text: () => { throw Error('Oversized file must not be read'); }}];
  await el('library-import').trigger();
  assert.match(el('library-status').textContent, /4 Mio maximum/);
  assert.equal(calls.filter(c => c.options?.method === 'POST').length, 0);

  el('library-file').files = [{size: 1, text: async () => '{broken'}];
  await el('library-import').trigger();
  assert.match(el('library-status').textContent, /JSON valide/);
  assert.equal(calls.filter(c => c.options?.method === 'POST').length, 0);

  const raw = '{"entries": [], "entries": [1]}';
  postStatus = 422;
  el('library-file').files = [{size: raw.length, text: async () => raw}];
  await el('library-import').trigger();
  assert.equal(calls.filter(c => c.options?.method === 'POST')[0].options.body, raw,
    'The server must see duplicate keys rather than a client-repaired document');
  assert.match(el('library-status').textContent, /Clé JSON répétée/);
  assert.equal(el('library-import').disabled, false, 'Retry remains possible');

  postStatus = 200;
  const valid = '{"entries": []}';
  el('library-file').files = [{size: valid.length, text: async () => valid}];
  await el('library-import').trigger();
  assert.match(el('library-status').textContent, /Inventaire importé/);
  assert.match(el('library-summary').textContent, /12 fichier/);
  assert.match(el('library-summary').textContent, /2026-10-14T18:00:00Z/);
  assert.match(el('library-summary').textContent, /Présence actuelle.*non vérifiée/);
  assert.equal(el('library-file').value, '');

  settings.canEdit = false;
  await controller.refresh();
  assert.equal(el('library-file').disabled, true);
  assert.equal(el('library-import').hidden, true);
  assert.match(el('library-status').textContent, /administrateurs/);
  const posts = calls.filter(c => c.options?.method === 'POST').length;
  await el('library-import').trigger();
  assert.equal(calls.filter(c => c.options?.method === 'POST').length, posts);
""")


def test_stored_and_authoring_views_escape_files_scenes_and_warnings() -> None:
    _run_ui(r"""
  const view = {
    rig: 'Candidate', errors: [], warnings: ['À tester <script>bad()</script>'],
    scenes: ['Solo <img src=x onerror=bad()> · hypothèse Stomp'],
    blocks: [{slot: 6, cc: 55, module: 'Neural Amp Modeler', category: 'Clone',
      params: {On: true}, files: {LoadedClone: 'User/A & B <capture>.nam'}}],
  };
  const container = new Element();
  module.renderRigView(container, {binding: {}, view, push: {writeEnabled: false}});
  const assertSafe = html => {
    assert.match(html, /Capture A : User\/A &amp; B &lt;capture&gt;\.nam/);
    assert.match(html, /Scènes au pied/);
    assert.match(html, /hypothèse Stomp/);
    assert.match(html, /&lt;img src=x onerror=bad\(\)&gt;/);
    assert.match(html, /À tester &lt;script&gt;bad\(\)&lt;\/script&gt;/);
    assert.ok(!html.includes('<script>') && !html.includes('<img src=x'));
  };
  assertSafe(container.innerHTML);

  // Exercise the same private renderer used after manual/API authoring without
  // extending the production module's public interface solely for a test.
  const source = fs.readFileSync(process.argv[1], 'utf8') + '\nexport {chainRows};';
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  const authored = await import(url);
  assertSafe(authored.chainRows(view));
  const empty = authored.chainRows({blocks: [], scenes: ['Base'], warnings: ['Prudence']});
  assert.match(empty, /Aucun bloc/);
  assert.match(empty, /Base/);
  assert.match(empty, /Prudence/);
""")
