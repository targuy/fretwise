/** Valeton GP-150 offline authoring. Hardware access belongs to neither this UI nor its API. */
import { rigAiProviderName } from '/shared/headrush.js';

const API = '/api/valeton';

function element(tag, attributes = {}, children = []) {
  const result = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'text') result.textContent = String(value ?? '');
    else if (name === 'className') result.className = value;
    else if (name === 'dataset') Object.assign(result.dataset, value);
    else if (name in result) result[name] = value;
    else result.setAttribute(name, String(value));
  }
  for (const child of children) {
    if (child !== null && child !== undefined) result.append(child);
  }
  return result;
}

function messageOf(data, status) {
  const detail = data?.detail ?? data?.error;
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object') {
    if (typeof detail.detail === 'string') return detail.detail;
    if (typeof detail.message === 'string') return detail.message;
    return JSON.stringify(detail, null, 2);
  }
  return `Erreur ${status}`;
}

async function request(path, body, method = 'POST') {
  const options = { credentials: 'same-origin' };
  if (body !== undefined) {
    options.method = method;
    if (body instanceof FormData) options.body = body;
    else {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
  }
  const response = await fetch(API + path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(messageOf(data, response.status));
  return data;
}

function shell() {
  // This string is static. Imported names, model replies and errors use DOM text properties.
  return `
    <div class="vt-head">
      <div><div class="vt-kicker">Valeton GP-150</div><h1>Préparer vos presets</h1>
        <p class="st-muted">Une banque native, un son à construire, des fichiers prêts à importer.</p></div>
      <span class="st-tag">Fichiers PRST · préparation hors ligne</span>
    </div>
    <div class="vt-layout">
      <aside class="vt-bank" aria-label="Banque de presets sources">
        <h2>Banque source <span data-vt="bank-count" class="st-muted"></span></h2>
        <label>Banque importée<select data-vt="bank-select"><option value="">Choisir une banque…</option></select></label>
        <form data-vt="upload-form" class="vt-import">
          <label>Exports de Valeton Suite
            <input data-vt="files" class="vt-file" type="file" accept=".prst,.zip" multiple>
          </label>
          <p class="vt-hint">Sélectionnez un fichier .prst pour travailler sur un rig, plusieurs .prst ou le ZIP de votre banque.</p>
          <div class="st-row"><button class="st-btn st-primary" type="submit">Importer la banque</button>
            <button data-vt="reload" class="st-btn st-small" type="button">Actualiser</button></div>
        </form>
        <button data-vt="load-lab" class="st-btn st-small" type="button">Charger la banque du labo</button>
        <p data-vt="bank-status" class="st-status" role="status" aria-live="polite"></p>
        <p data-vt="bank-coverage" class="vt-hint"></p>
        <label>Rechercher un preset<input data-vt="filter" type="search" placeholder="Nom, numéro, modèle…"></label>
        <ul data-vt="bank-list" class="vt-bank-list"></ul>
        <details><summary>Exports précédents</summary><div data-vt="history" class="vt-result"></div></details>
      </aside>
      <div class="vt-workspace">
        <section class="vt-card vt-resources" aria-labelledby="vt-resources-heading">
          <details data-vt="resources-details">
            <summary id="vt-resources-heading">Ressources chargées sur le GP-150 <span data-vt="resources-count" class="st-tag"></span></summary>
            <p class="vt-hint">Noms et emplacements relevés dans Valeton Suite. Corrigez le registre après vos changements de NAM ou d’IR sur l’appareil.</p>
            <div class="st-row"><button data-vt="resources-reload" class="st-btn" type="button">Relire le registre</button>
              <button data-vt="resources-save" class="st-btn st-primary" type="button" disabled>Enregistrer le registre</button></div>
            <p data-vt="resources-status" class="st-status" role="status" aria-live="polite"></p>
            <div data-vt="resources-warnings"></div>
            <div class="vt-resource-table-wrap"><table class="vt-resource-table">
              <thead><tr><th>Type</th><th>Emplacement</th><th>Nom et description</th><th>Rôle</th><th>Provenance</th></tr></thead>
              <tbody data-vt="resources-rows"></tbody>
            </table></div>
          </details>
        </section>
        <section class="vt-card" aria-labelledby="vt-source-heading">
          <div class="vt-section-head"><span class="vt-step" aria-hidden="true">1</span>
            <h2 id="vt-source-heading">Choisir la base</h2><span data-vt="source-badge" class="st-tag">Aucune source</span></div>
          <div data-vt="source-empty" class="vt-empty">Importez votre banque, puis choisissez un preset à gauche.</div>
          <div data-vt="source-content" hidden>
            <div data-vt="source-name" class="vt-source-name"></div>
            <p data-vt="source-meta" class="vt-source-meta"></p>
            <div data-vt="chain" class="vt-chain" aria-label="Chaîne du preset source"></div>
            <p data-vt="source-hint" class="vt-hint"></p>
          </div>
        </section>
        <section class="vt-card" aria-labelledby="vt-design-heading">
          <div class="vt-section-head"><span class="vt-step" aria-hidden="true">2</span>
            <h2 id="vt-design-heading">Décrire le son</h2></div>
          <div class="vt-fields">
            <label>Artiste<input data-vt="artist" maxlength="200" autocomplete="off" placeholder="Artiste ou référence"></label>
            <label>Morceau<input data-vt="title" maxlength="200" autocomplete="off" placeholder="Titre ou projet"></label>
            <label class="vt-wide">Intention musicale
              <textarea data-vt="guidance" class="vt-guidance" rows="3" maxlength="8000"
                placeholder="Son clair ample pour le couplet, crunch pour le refrain, solo avec delay. Précisez guitare, micros, sortie casque/FRFR/ampli et version du morceau."></textarea></label>
            <label class="vt-wide">Parties à préparer <span class="st-muted">(une par ligne, optionnel)</span>
              <textarea data-vt="sections" class="vt-guidance" rows="2" maxlength="2000" placeholder="Couplet — clair\nRefrain — crunch\nSolo — lead"></textarea></label>
          </div>
          <div class="st-row"><span data-vt="ai-mode" class="st-tag"></span>
            <button data-vt="settings" class="st-btn st-small" type="button">Réglages IA</button></div>
          <p data-vt="ai-hint" class="vt-hint"></p>
          <div class="st-row">
            <button data-vt="prompt" class="st-btn st-primary" type="button">Préparer le prompt</button>
            <button data-vt="generate" class="st-btn st-primary" type="button" hidden>Générer le plan</button>
            <button data-vt="manual-plan" class="st-btn" type="button">Éditer manuellement</button>
          </div>
          <p data-vt="design-status" class="st-status" role="status" aria-live="polite"></p>
          <div data-vt="manual-ai">
            <details data-vt="prompt-details"><summary>Prompt à copier dans votre IA</summary>
              <textarea data-vt="prompt-text" class="vt-json" rows="7" readonly aria-label="Prompt Valeton"></textarea>
              <button data-vt="copy-prompt" class="st-btn" type="button" disabled>Copier le prompt</button>
            </details>
            <details data-vt="response-details"><summary>Coller la réponse JSON</summary>
              <label>Réponse de votre IA<textarea data-vt="response" class="vt-json" rows="7"
                placeholder="Collez le JSON du plan, avec ou sans bloc de code."></textarea></label>
              <button data-vt="ingest" class="st-btn st-primary" type="button">Charger le plan</button>
            </details>
          </div>
        </section>
        <section data-vt="editor" class="vt-card" aria-labelledby="vt-editor-heading" hidden>
          <div class="vt-section-head"><span class="vt-step" aria-hidden="true">3</span>
            <h2 id="vt-editor-heading">Ajuster les presets</h2><span data-vt="plan-count" class="st-tag"></span></div>
          <p data-vt="plan-summary" class="vt-hint"></p>
          <p data-vt="plan-resource-status" class="vt-notice" hidden></p>
          <button data-vt="revise-resources" class="st-btn" type="button" hidden>Réviser avec le registre actuel</button>
          <div data-vt="plans" class="vt-plan-list"></div>
          <div class="st-row"><button data-vt="add-plan" class="st-btn" type="button">Ajouter une partie</button>
            <button data-vt="preview" class="st-btn st-primary" type="button">Valider et prévisualiser</button></div>
          <details><summary>Plan JSON</summary>
            <label>Édition avancée<textarea data-vt="plan-json" class="vt-json" rows="8"></textarea></label>
            <button data-vt="apply-json" class="st-btn" type="button">Appliquer le JSON</button>
          </details>
          <p data-vt="editor-status" class="st-status" role="status" aria-live="polite"></p>
        </section>
        <section data-vt="preview-panel" class="vt-card" aria-labelledby="vt-preview-heading" hidden>
          <div class="vt-section-head"><span class="vt-step" aria-hidden="true">4</span>
            <h2 id="vt-preview-heading">Vérifier et télécharger</h2></div>
          <p data-vt="preview-status" class="st-status" role="status" aria-live="polite"></p>
          <div data-vt="preview-results" class="vt-result"></div>
          <div data-vt="downloads" class="st-row"></div>
          <p class="vt-hint">Importez ensuite les fichiers avec Valeton Suite. La validation du fichier ne remplace pas l’écoute.</p>
        </section>
      </div>
    </div>`;
}

function textOf(value) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function modelLabel(model, fallback = '') {
  if (!model?.resource) return model?.name || fallback;
  const resource = model.resource;
  return `${resource.name} (${String(resource.kind || '').toUpperCase()} ${resource.slot})`;
}

function showChain(container, modules = [], order = [], choices = null) {
  const byIndex = new Map(modules.map((mod) => [mod.module_index, mod]));
  container.replaceChildren(...order.map((index) => {
    const mod = byIndex.get(index);
    const model = choices?.modules?.find((entry) => entry.module_index === index)?.models
      ?.find((entry) => entry.fx_uid === mod?.fx_uid);
    return element('div', { className: `vt-effect${mod?.enabled ? '' : ' is-off'}` }, [
      element('small', { text: mod?.module_name || `Module ${index}` }),
      element('strong', { text: modelLabel(mod?.resource ? mod : model, mod?.model_name || mod?.name || 'Modèle inconnu') }),
      element('span', { text: mod?.enabled ? 'Actif' : 'Bypass' }),
    ]);
  }));
}

function safeDownload(url) {
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.origin !== location.origin || !parsed.pathname.startsWith(`${API}/exports/`)) return null;
    return parsed.href;
  } catch { return null; }
}

function downloadLink(url, title, primary = false) {
  const href = safeDownload(url);
  return href ? element('a', {
    href, text: title, className: `st-btn vt-download${primary ? ' st-primary' : ''}`, download: '',
  }) : element('span', { text: 'Téléchargement indisponible.', className: 'st-muted' });
}

/** Mount the offline Valeton workspace; activate() performs its first read only when opened. */
export function initValetonStudio({ container, getAiSettings = () => null, openSettings = () => {} }) {
  if (!container) return { activate: async () => {}, refreshAiMode: () => {} };
  container.classList.add('vt-studio');
  container.innerHTML = shell();
  const el = (name) => container.querySelector(`[data-vt="${name}"]`);
  const state = {
    status: null, bank: null, source: null, document: null, preview: null,
    busy: false, dirtyJson: false, ready: false,
    resources: null, resourceEntries: [], resourcesDirty: false,
  };

  function status(name, text, kind = '') {
    const target = el(name);
    target.textContent = text;
    target.className = `st-status${kind ? ` ${kind}` : ''}`;
  }

  function refreshAiMode() {
    const settings = getAiSettings();
    const mode = settings?.mode || 'manual';
    const manual = mode === 'manual';
    const selected = !!state.source;
    el('ai-mode').textContent = rigAiProviderName(mode);
    el('manual-ai').hidden = !manual;
    el('prompt').hidden = !manual;
    el('generate').hidden = manual;
    el('generate').textContent = `Générer avec ${rigAiProviderName(mode)}`;
    el('prompt').disabled = state.busy || !selected;
    el('ingest').disabled = state.busy || !selected;
    el('generate').disabled = state.busy || !selected || !settings?.canGenerate || !settings?.[mode]?.configured;
    el('manual-plan').disabled = state.busy || !selected;
    el('copy-prompt').disabled = state.busy || !el('prompt-text').value;
    el('resources-save').disabled = state.busy || !state.resources || !state.resourcesDirty;
    el('revise-resources').disabled = state.busy || state.resourcesDirty || state.dirtyJson || !state.resources;
    el('ai-hint').textContent = manual
      ? 'Copiez le prompt dans votre IA, puis collez son plan JSON. Vous pouvez aussi régler le preset manuellement.'
      : !settings?.canGenerate ? 'Génération API indisponible pour ce compte. L’édition manuelle reste accessible.'
        : !settings?.[mode]?.configured ? 'Configurez ce fournisseur dans les réglages IA.'
          : `${rigAiProviderName(mode)} préparera un plan à relire. Chaque génération utilise votre crédit API.`;
  }

  function setBusy(value) {
    state.busy = value;
    container.setAttribute('aria-busy', String(value));
    container.querySelectorAll('button, input, textarea, select').forEach((input) => {
      if (value) {
        input.dataset.vtWasDisabled = String(input.disabled);
        input.disabled = true;
      } else if (input.dataset.vtWasDisabled !== undefined) {
        input.disabled = input.dataset.vtWasDisabled === 'true';
        delete input.dataset.vtWasDisabled;
      }
    });
    refreshAiMode();
  }

  async function task(statusName, message, operation) {
    if (state.busy) return;
    setBusy(true);
    status(statusName, message);
    try { await operation(); }
    catch (error) { status(statusName, error.message || String(error), 'error'); }
    finally { setBusy(false); }
  }

  function invalidatePreview() {
    state.preview = null;
    el('preview-panel').hidden = true;
    el('downloads').replaceChildren();
  }

  function syncJson() {
    el('plan-json').value = JSON.stringify(state.document, null, 2);
    state.dirtyJson = false;
  }

  function changed() {
    invalidatePreview();
    syncJson();
    status('editor-status', 'Modifications à valider.');
  }

  function resetDesign() {
    state.document = null;
    state.dirtyJson = false;
    el('editor').hidden = true;
    el('prompt-text').value = '';
    el('response').value = '';
    status('design-status', '');
    status('editor-status', '');
    invalidatePreview();
  }

  function renderHistory() {
    const items = state.status?.exports || [];
    el('history').replaceChildren(...items.map((item) => element('div', {}, [
      element('p', { text: item.title || item.id, className: 'vt-hint' }),
      downloadLink(item.downloadUrl, 'Télécharger le pack'),
    ])));
    if (!items.length) el('history').textContent = 'Aucun export enregistré.';
  }

  function resourceChanged() {
    state.resourcesDirty = true;
    invalidatePreview();
    status('resources-status', 'Modifications du registre non enregistrées.');
    refreshAiMode();
  }

  function renderResources() {
    const entries = state.resourceEntries;
    const count = (kind) => entries.filter((entry) => entry.kind === kind).length;
    el('resources-count').textContent = `${count('nam')} NAM · ${count('ir')} IR`;
    el('resources-rows').replaceChildren(...entries.map((entry) => {
      const slot = element('input', { type: 'number', min: 1, max: 20, step: 1,
        required: true, value: entry.slot, 'aria-label': `Emplacement ${entry.kind.toUpperCase()} ${entry.name}` });
      slot.addEventListener('input', () => { entry.slot = slot.valueAsNumber; resourceChanged(); });
      const name = element('input', { value: entry.name, maxLength: 200, required: true,
        'aria-label': `Nom ${entry.kind.toUpperCase()} emplacement ${entry.slot}` });
      name.addEventListener('input', () => { entry.name = name.value; resourceChanged(); });
      const description = element('textarea', { value: entry.description || '', rows: 2,
        maxLength: 2000, placeholder: 'Ampli, baffle, micro, gain…',
        'aria-label': `Description ${entry.kind.toUpperCase()} emplacement ${entry.slot}` });
      description.addEventListener('input', () => { entry.description = description.value; resourceChanged(); });
      const role = element('select', { 'aria-label': `Rôle ${entry.kind.toUpperCase()} emplacement ${entry.slot}` },
        [['unknown', 'À préciser'], ['amp', 'Ampli seul'], ['amp_cab', 'Ampli + baffle'], ['cab', 'Baffle / IR']]
          .map(([value, text]) => element('option', { value, text })));
      role.value = entry.role;
      role.addEventListener('change', () => { entry.role = role.value; resourceChanged(); });
      const date = new Date(entry.observedAt);
      const provenance = element('td', { className: 'vt-resource-provenance' }, [
        element('span', { className: 'st-tag', text: entry.status === 'observed' ? 'Observé' : 'Renseigné' }),
        element('small', { text: Number.isNaN(date.getTime()) ? entry.observedAt || 'Date inconnue' : date.toLocaleString('fr-FR') }),
        element('small', { text: entry.provenance || 'Provenance inconnue' }),
      ]);
      if (entry.observedName && (entry.observedName !== entry.name || entry.observedSlot !== entry.slot)) {
        provenance.append(element('small', { text: `Relevé initial : ${entry.kind.toUpperCase()} ${entry.observedSlot} · ${entry.observedName}` }));
      }
      return element('tr', {}, [
        element('td', { text: entry.kind.toUpperCase() }), element('td', {}, [slot]),
        element('td', {}, [name, description]), element('td', {}, [role]), provenance,
      ]);
    }));
    if (!entries.length) el('resources-rows').append(element('tr', {}, [
      element('td', { colSpan: 5, className: 'vt-empty', text: 'Aucune ressource relevée dans le registre.' }),
    ]));
    el('resources-warnings').replaceChildren();
    if (state.resources?.warnings?.length) el('resources-warnings').append(element('ul', { className: 'st-warn' },
      state.resources.warnings.map((warning) => element('li', { text: textOf(warning) }))));
    refreshAiMode();
  }

  async function loadResources() {
    state.resources = await request('/resources');
    state.resourceEntries = structuredClone(state.resources.entries);
    state.resourcesDirty = false;
    renderResources();
    renderResourceRevision();
    invalidatePreview();
    status('resources-status', `Registre enregistré · révision ${state.resources.revision}.`, 'ok');
    await refreshBankChoices();
  }

  async function saveResources() {
    const seen = new Set();
    for (const entry of state.resourceEntries) {
      if (!Number.isInteger(entry.slot) || entry.slot < 1 || entry.slot > 20 || !entry.name.trim()) {
        throw new Error('Chaque ressource doit avoir un nom et un emplacement entier de 1 à 20.');
      }
      const key = `${entry.kind}:${entry.slot}`;
      if (seen.has(key)) throw new Error(`Emplacement ${entry.kind.toUpperCase()} ${entry.slot} présent plusieurs fois.`);
      seen.add(key);
    }
    state.resources = await request('/resources', {
      revision: state.resources.revision, entries: state.resourceEntries,
    }, 'PUT');
    state.resourceEntries = structuredClone(state.resources.entries);
    state.resourcesDirty = false;
    renderResources();
    renderResourceRevision();
    invalidatePreview();
    status('resources-status', `Registre enregistré · révision ${state.resources.revision}.`, 'ok');
    await refreshBankChoices();
  }

  async function refreshBankChoices() {
    if (state.bank) {
      state.bank = await request(`/banks/${encodeURIComponent(state.bank.id)}`);
      renderSource();
      if (state.document && !state.dirtyJson) renderEditor();
    }
  }

  function renderBanks() {
    const select = el('bank-select');
    select.replaceChildren(element('option', { value: '', text: 'Choisir une banque…' }),
      ...(state.status?.banks || []).map((bank) => element('option', {
        value: bank.id, text: `${bank.name} (${bank.count})`,
      })));
    select.value = state.bank?.id || '';
    renderHistory();
  }

  function renderBank() {
    const presets = state.bank?.presets || [];
    const query = el('filter').value.trim().toLocaleLowerCase('fr');
    el('bank-count').textContent = presets.length ? String(presets.length) : '';
    const coverage = state.bank?.coverage;
    el('bank-coverage').textContent = !coverage ? '' : coverage.complete
      ? 'Banque complète : les 200 emplacements sont présents une fois.'
      : `Banque partielle${coverage.missingSlots?.length ? ` · emplacements absents : ${coverage.missingSlots.join(', ')}` : ''}` +
        (coverage.duplicateSlots?.length ? ` · doublons : ${coverage.duplicateSlots.join(', ')}` : '');
    const shown = presets.filter((preset) => `${preset.name} ${preset.fileName} ${preset.slot}`
      .toLocaleLowerCase('fr').includes(query));
    el('bank-list').replaceChildren(...shown.map((preset) => {
      const selected = preset.id === state.source?.id;
      return element('li', {}, [element('button', {
        type: 'button', className: `vt-bank-choice${selected ? ' is-active' : ''}`,
        dataset: { presetId: preset.id }, 'aria-pressed': String(selected),
      }, [
        element('span', { className: 'vt-bank-slot', text: String(preset.slot).padStart(3, '0') }),
        element('span', { className: 'vt-bank-copy' }, [
          element('strong', { text: preset.name }), element('small', { text: preset.fileName }),
        ]),
      ])]);
    }));
    if (!shown.length) el('bank-list').append(element('li', {
      className: 'vt-empty', text: presets.length ? 'Aucun preset correspondant.' : 'Votre banque apparaîtra ici.',
    }));
  }

  function renderSource() {
    const source = state.source;
    el('source-empty').hidden = !!source;
    el('source-content').hidden = !source;
    el('source-badge').textContent = source ? 'Source conservée' : 'Aucune source';
    if (source) {
      el('source-name').textContent = source.name;
      el('source-meta').textContent = `Emplacement ${source.slot} · ${state.bank.name} · SHA-256 ${source.sha256.slice(0, 12)}…`;
      showChain(el('chain'), source.modules, source.order, state.bank.choices);
      el('source-hint').textContent = 'Chaque preset préparé conserve cette base et ses données non modifiées.';
    }
    renderBank();
    refreshAiMode();
  }

  async function useBank(bank) {
    bank = await request(`/banks/${encodeURIComponent(bank.id)}`);
    state.bank = bank;
    state.source = null;
    resetDesign();
    const others = (state.status?.banks || []).filter((item) => item.id !== bank.id);
    state.status = { ...state.status, banks: [...others, { id: bank.id, name: bank.name, count: bank.count }] };
    renderBanks();
    renderSource();
    status('bank-status', `${bank.count} presets disponibles. Choisissez votre source.`, 'ok');
  }

  async function loadStatus() {
    state.status = await request('/status');
    state.ready = true;
    renderBanks();
    if (!state.status.catalogAvailable) {
      status('bank-status', state.status.detail || 'Catalogue GP-150 indisponible.', 'error');
    } else status('bank-status', state.bank ? `${state.bank.count} presets disponibles.` : 'Importez ou choisissez une banque.');
  }

  function designBody() {
    if (state.resourcesDirty) throw new Error('Enregistrez ou relisez le registre des ressources avant de préparer le plan.');
    const sections = el('sections').value.trim();
    const guidance = [el('guidance').value.trim(), sections ? `Parties à préparer (un preset par partie) :\n${sections}` : '']
      .filter(Boolean).join('\n\n');
    if (guidance.length > 8000) throw new Error('Limitez l’intention et les parties à 8 000 caractères au total.');
    return {
      bankId: state.bank.id, baseId: state.source.id,
      artist: el('artist').value.trim(), title: el('title').value.trim(), guidance,
    };
  }

  function documentBody(document = state.document) {
    return { bankId: state.bank.id, baseId: state.source.id, response: document };
  }

  function currentDocument() {
    // Keep raw JSON so the server can reject duplicate keys before any parse discards them.
    return state.dirtyJson ? el('plan-json').value : state.document;
  }

  function findPatch(plan, moduleIndex) {
    return (plan.modules || []).find((mod) => mod.module_index === moduleIndex);
  }

  function patchFor(plan, moduleIndex) {
    plan.modules ||= [];
    let patch = findPatch(plan, moduleIndex);
    if (!patch) { patch = { module_index: moduleIndex }; plan.modules.push(patch); }
    return patch;
  }

  function moduleChoices(moduleIndex) {
    return state.bank.choices?.modules?.find((mod) => mod.module_index === moduleIndex)?.models || [];
  }

  function renderParameters(wrapper, plan, sourceModule, selectedModel) {
    const patch = findPatch(plan, sourceModule.module_index);
    const replaced = patch?.fx_uid !== undefined;
    const values = new Map(sourceModule.parameters.map((param) => [param.alg_id, param]));
    const parameters = replaced ? selectedModel?.parameters || [] : sourceModule.parameters;
    wrapper.replaceChildren(...parameters.map((param) => {
      const key = String(param.alg_id);
      const syncValue = values.get(param.sync_alg_id)?.value;
      const syncLocked = !replaced && param.sync_alg_id !== null && param.sync_alg_id !== undefined && syncValue !== 0;
      const editable = param.editable && !syncLocked;
      const input = element('input', {
        type: 'number', step: param.step > 0 ? param.step : 'any',
        disabled: !editable, dataset: { param: key },
        'aria-label': `${sourceModule.module_name} ${param.name}`,
      });
      if (Number.isFinite(param.min)) input.min = param.min;
      if (Number.isFinite(param.max)) input.max = param.max;
      const override = patch?.parameters?.[key];
      input.value = override ?? (!replaced ? values.get(param.alg_id)?.value ?? '' : '');
      input.placeholder = replaced ? 'Valeur du donneur' : 'Valeur source';
      input.addEventListener('input', () => {
        input.dataset.vtEdited = 'true';
        input.dataset.vtInvalid = String(!input.validity.valid);
        const item = patchFor(plan, sourceModule.module_index);
        item.parameters ||= {};
        if (input.value === '') delete item.parameters[key];
        else if (Number.isFinite(input.valueAsNumber)) item.parameters[key] = input.valueAsNumber;
        changed();
      });
      const range = [param.min, param.max].every(Number.isFinite) ? `${param.min} à ${param.max}` : '';
      const hint = syncLocked ? 'Synchronisation active : valeur conservée.'
        : editable ? `Valeur du fichier${range ? ` · ${range}` : ''}` : (param.reason || 'Paramètre conservé');
      const reset = element('button', { type: 'button', className: 'vt-param-reset', text: 'Reprendre la valeur source' });
      reset.textContent = replaced ? 'Reprendre la valeur du donneur' : 'Reprendre la valeur source';
      reset.disabled = !editable;
      reset.addEventListener('click', () => {
        const current = findPatch(plan, sourceModule.module_index);
        if (current?.parameters) delete current.parameters[key];
        input.value = replaced ? '' : values.get(param.alg_id)?.value ?? '';
        delete input.dataset.vtEdited;
        delete input.dataset.vtInvalid;
        changed();
      });
      return element('label', { text: param.name }, [input, element('span', { className: 'vt-param-meta', text: hint }), reset]);
    }));
    if (!parameters.length) wrapper.append(element('p', {
      className: 'vt-hint', text: 'Les paramètres de ce module sont conservés depuis la source.',
    }));
  }

  function renderModule(plan, sourceModule) {
    const index = sourceModule.module_index;
    const patch = findPatch(plan, index);
    const models = moduleChoices(index);
    const currentUid = patch?.fx_uid ?? sourceModule.fx_uid;
    const selectedModel = models.find((model) => model.fx_uid === currentUid);
    const details = element('details', { className: 'vt-module' });
    const summary = element('summary', {
      text: `${sourceModule.module_name} · ${modelLabel(selectedModel, sourceModule.model_name)}`,
    });
    const enabled = element('select', { 'aria-label': `État ${sourceModule.module_name}` });
    enabled.addEventListener('change', () => {
      const item = patchFor(plan, index);
      if (enabled.value === '') delete item.enabled;
      else item.enabled = enabled.value === 'true';
      changed();
    });
    const head = element('div', { className: 'vt-module-title' }, [
      element('strong', { text: sourceModule.module_name }),
      element('label', { text: 'État' }, [enabled]),
    ]);
    const select = element('select', { 'aria-label': `Modèle ${sourceModule.module_name}` });
    select.append(element('option', { value: '', text: `Conserver : ${sourceModule.model_name}` }));
    for (const model of models) {
      select.append(element('option', {
        value: String(model.fx_uid), text: `${modelLabel(model)}${model.available ? '' : ' · indisponible'}`,
        disabled: !model.available,
      }));
    }
    select.value = patch?.fx_uid === undefined ? '' : String(patch.fx_uid);
    const donorLabel = element('label', { text: 'Preset donneur' });
    const modelHint = element('p', { className: 'vt-hint' });
    const donors = element('select', { 'aria-label': `Donneur ${sourceModule.module_name}` });
    const params = element('div', { className: 'vt-params' });
    function refreshModel() {
      const item = findPatch(plan, index);
      const model = models.find((candidate) => candidate.fx_uid === (item?.fx_uid ?? sourceModule.fx_uid));
      const isNone = model?.kind?.toLowerCase() === 'none';
      const unchanged = item?.fx_uid === undefined;
      enabled.replaceChildren(
        element('option', { value: '', text: unchanged ? `Conserver (${sourceModule.enabled ? 'actif' : 'bypass'})` : 'Conserver l’état du donneur' }),
        element('option', { value: 'true', text: 'Activer', disabled: isNone || !model?.available }),
        element('option', { value: 'false', text: 'Désactiver' }),
      );
      enabled.value = item?.enabled === undefined ? '' : String(item.enabled);
      modelHint.textContent = !model?.available
        ? `Modèle conservé : remplacement et activation indisponibles. ${model?.reason || ''}`
        : isNone ? 'Aucun effet : activation indisponible.'
          : unchanged ? '' : 'Bloc complet repris du donneur. Les valeurs laissées vides restent celles du donneur.';
      modelHint.hidden = !modelHint.textContent;
      donorLabel.hidden = item?.fx_uid === undefined;
      donors.replaceChildren(...(model?.donors || []).map((donor) => element('option', {
        value: donor.donor_id, text: donor.source,
      })));
      donors.value = item?.donor_id || model?.default_donor_id || '';
      summary.textContent = `${sourceModule.module_name} · ${modelLabel(model, sourceModule.model_name)}`;
      renderParameters(params, plan, sourceModule, model);
    }
    select.addEventListener('change', () => {
      const item = patchFor(plan, index);
      delete item.parameters;
      if (select.value === '') { delete item.fx_uid; delete item.donor_id; }
      else {
        item.fx_uid = Number(select.value);
        const model = models.find((candidate) => candidate.fx_uid === item.fx_uid);
        item.donor_id = model?.default_donor_id;
        if (model?.resource && state.resources && state.document.resourceRevision === undefined) {
          state.document.resourceRevision = state.resources.revision;
        }
        if (model?.kind?.toLowerCase() === 'none') delete item.enabled;
      }
      refreshModel();
      changed();
    });
    donors.addEventListener('change', () => { patchFor(plan, index).donor_id = donors.value; changed(); });
    donorLabel.append(donors);
    details.append(summary, head, element('label', { text: 'Modèle depuis la banque' }, [select]), modelHint, donorLabel, params);
    refreshModel();
    return details;
  }

  function renderOrder(containerNode, plan) {
    const order = plan.order || state.source.order;
    containerNode.replaceChildren(...order.map((moduleIndex, position) => {
      const name = state.source.modules.find((mod) => mod.module_index === moduleIndex)?.module_name || String(moduleIndex);
      const item = element('span', { className: 'vt-order-item' }, [element('span', { text: name })]);
      for (const [delta, label, symbol] of [[-1, 'Avancer', '←'], [1, 'Reculer', '→']]) {
        const button = element('button', { type: 'button', text: symbol,
          disabled: position + delta < 0 || position + delta >= order.length,
          'aria-label': `${label} ${name} dans la chaîne` });
        button.addEventListener('click', () => {
          const next = [...order];
          [next[position], next[position + delta]] = [next[position + delta], next[position]];
          plan.order = next;
          renderOrder(containerNode, plan);
          changed();
        });
        item.append(button);
      }
      return item;
    }));
  }

  function renderPlan(entry, index) {
    const card = element('article', { className: 'vt-plan' });
    const remove = element('button', { type: 'button', className: 'st-btn st-small', text: 'Retirer',
      disabled: state.document.presets.length <= 1, 'aria-label': `Retirer la partie ${index + 1}` });
    remove.addEventListener('click', () => {
      state.document.presets.splice(index, 1); renderEditor(); changed();
    });
    const duplicate = element('button', { type: 'button', className: 'st-btn st-small', text: 'Dupliquer',
      disabled: state.document.presets.length >= 8 });
    duplicate.addEventListener('click', () => {
      const copy = structuredClone(entry);
      copy.label = `${entry.label.slice(0, 109)} — variante`;
      state.document.presets.push(copy); renderEditor(); changed();
    });
    const label = element('input', { value: entry.label, maxLength: 120 });
    label.addEventListener('input', () => { entry.label = label.value; changed(); });
    const name = element('input', { value: entry.plan.name || '', maxLength: 8,
      placeholder: state.source.name, pattern: '[ -~]{1,8}' });
    name.addEventListener('input', () => {
      if (name.value) entry.plan.name = name.value; else delete entry.plan.name;
      changed();
    });
    const slot = element('input', { type: 'number', min: 0, max: 199, step: 1,
      value: entry.plan.slot ?? '', placeholder: 'Source', inputMode: 'numeric',
      'aria-label': `Slot GP-150 de la partie ${index + 1}` });
    slot.addEventListener('input', () => {
      if (slot.value === '') delete entry.plan.slot;
      else if (slot.validity.valid) entry.plan.slot = slot.valueAsNumber;
      changed();
    });
    const order = element('div', { className: 'vt-order' });
    renderOrder(order, entry.plan);
    card.append(
      element('div', { className: 'vt-plan-head' }, [element('strong', { text: `Partie ${index + 1}` }), duplicate, remove]),
      element('div', { className: 'vt-plan-fields' }, [
        element('label', { text: 'Nom PRST (1 à 8 caractères ASCII)' }, [name]),
        element('label', { text: 'Slot GP-150 (0 à 199)' }, [slot]),
        element('label', { text: 'Partie / intention' }, [label]),
      ]),
      element('p', { className: 'vt-hint', text: 'Nom ou slot vide : conserver la valeur source. Le slot est zéro-based (0 à 199) ; choisissez-le avant export pour éviter un écrasement dans Suite.' }),
      element('details', {}, [element('summary', { text: 'Ordre des effets' }), order]),
      ...state.source.modules.map((mod) => renderModule(entry.plan, mod)),
    );
    return card;
  }

  function renderEditor() {
    el('editor').hidden = !state.document;
    if (!state.document) return;
    el('plan-count').textContent = `${state.document.presets.length} / 8 presets`;
    el('plan-summary').textContent = state.document.notes || 'Ajustez les modèles disponibles, leur état et les paramètres exposés.';
    renderResourceRevision();
    el('plans').replaceChildren(...state.document.presets.map(renderPlan));
    el('add-plan').disabled = state.document.presets.length >= 8;
    syncJson();
  }

  function renderResourceRevision() {
    const revision = state.document?.resourceRevision;
    const current = state.resources?.revision;
    const stale = revision !== undefined && current !== undefined && revision !== current;
    el('plan-resource-status').hidden = !stale;
    el('revise-resources').hidden = !stale;
    el('plan-resource-status').textContent = stale
      ? `Plan lié au registre ${revision} ; registre actuel ${current}. Relisez les noms et emplacements NAM/IR avant de réviser le plan.` : '';
    refreshAiMode();
  }

  function adoptDocument(document) {
    state.document = structuredClone(document);
    renderEditor();
    invalidatePreview();
  }

  function addPlan() {
    if (state.document?.presets.length >= 8) return;
    state.document ||= { presets: [], ...(state.resources ? { resourceRevision: state.resources.revision } : {}) };
    state.document.presets.push({ label: `Partie ${state.document.presets.length + 1}`, plan: {} });
    renderEditor();
    changed();
  }

  function renderPreview(preview) {
    state.preview = preview;
    el('preview-panel').hidden = false;
    el('preview-results').replaceChildren();
    el('downloads').replaceChildren();
    status('preview-status', preview.valid ? 'Fichiers conformes aux contrôles disponibles. Vérifiez la composition avant export.' : 'Validation refusée.', preview.valid ? 'ok' : 'error');
    for (const candidate of preview.candidates || []) {
      const chain = element('div', { className: 'vt-chain', 'aria-label': `Chaîne de ${candidate.label}` });
      showChain(chain, candidate.modules, candidate.order, state.bank.choices);
      const report = element('pre', { text: JSON.stringify(candidate.report, null, 2), className: 'st-errors' });
      el('preview-results').append(element('article', { className: 'vt-result-card' }, [
        element('h3', { text: `${candidate.label} · ${candidate.name}` }), chain,
        element('p', { className: 'vt-source-meta', text: `${candidate.size_bytes} octets · SHA-256 ${candidate.sha256}` }),
        element('details', {}, [element('summary', { text: 'Détail des modifications et contrôles' }), report]),
      ]));
    }
    if (preview.warnings?.length) {
      el('preview-results').append(element('ul', { className: 'st-warn' },
        preview.warnings.map((warning) => element('li', { text: textOf(warning) }))));
    }
    if (preview.valid) {
      const button = element('button', { type: 'button', className: 'st-btn st-primary', text: 'Créer les fichiers à télécharger' });
      button.addEventListener('click', () => task('preview-status', 'Création des copies PRST…', async () => {
        const result = await request('/exports', {
          ...documentBody(), artist: el('artist').value.trim(), title: el('title').value.trim(),
        });
        el('downloads').replaceChildren(downloadLink(result.downloadUrl, 'Télécharger le pack ZIP', true),
          ...(result.files || []).map((file) => downloadLink(file.downloadUrl, file.name)));
        state.status.exports = [result, ...(state.status.exports || []).filter((item) => item.id !== result.id)];
        renderHistory();
        status('preview-status', 'Copies prêtes. Les fichiers source sont conservés.', 'ok');
      }));
      el('downloads').append(button);
    }
  }

  el('settings').addEventListener('click', () => openSettings());
  el('resources-reload').addEventListener('click', () => task('resources-status', 'Lecture du registre…', loadResources));
  el('resources-save').addEventListener('click', () => task('resources-status', 'Enregistrement du registre…', saveResources));
  el('revise-resources').addEventListener('click', () => {
    if (state.busy || state.resourcesDirty || state.dirtyJson || !state.document || !state.resources) return;
    state.document.resourceRevision = state.resources.revision;
    changed();
    renderResourceRevision();
    status('editor-status', 'Révision du registre associée au plan. Validez de nouveau la composition.');
  });
  el('filter').addEventListener('input', renderBank);
  el('reload').addEventListener('click', () => task('bank-status', 'Lecture des banques…', loadStatus));
  el('bank-select').addEventListener('change', () => {
    const id = el('bank-select').value;
    if (!id) {
      state.bank = null;
      state.source = null;
      resetDesign();
      renderSource();
      status('bank-status', 'Choisissez une banque.');
      return;
    }
    task('bank-status', 'Lecture de la banque…', async () => {
      try { await useBank(await request(`/banks/${encodeURIComponent(id)}`)); }
      finally { el('bank-select').value = state.bank?.id || ''; }
    });
  });
  el('upload-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const files = [...el('files').files];
    if (!files.length) { status('bank-status', 'Sélectionnez des fichiers PRST ou ZIP.', 'error'); return; }
    const form = new FormData();
    for (const file of files) form.append('files', file);
    task('bank-status', 'Import et validation de la banque…', async () => {
      await useBank(await request('/banks', form)); el('files').value = '';
    });
  });
  el('load-lab').addEventListener('click', () => task('bank-status', 'Lecture des exports natifs du labo…', async () => {
    await useBank(await request('/banks/lab', {}));
  }));
  el('bank-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-preset-id]');
    if (!button || state.busy) return;
    task('bank-status', 'Lecture du preset source…', async () => {
      const source = await request(`/banks/${encodeURIComponent(state.bank.id)}/presets/${encodeURIComponent(button.dataset.presetId)}`);
      state.source = source;
      resetDesign();
      renderSource();
      status('bank-status', `Source : ${source.name}`, 'ok');
    });
  });
  el('manual-plan').addEventListener('click', () => {
    if (!state.source || state.busy) return;
    if (!state.document) addPlan();
    el('editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  el('add-plan').addEventListener('click', addPlan);
  el('prompt').addEventListener('click', () => task('design-status', 'Préparation du prompt Valeton…', async () => {
    const result = await request('/prompt', designBody());
    el('prompt-text').value = result.prompt;
    el('prompt-details').open = true;
    el('response-details').open = true;
    status('design-status', 'Prompt prêt : copiez-le, puis collez le plan JSON.', 'ok');
  }));
  el('copy-prompt').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(el('prompt-text').value); status('design-status', 'Prompt copié.', 'ok'); }
    catch { el('prompt-text').focus(); el('prompt-text').select(); status('design-status', 'Copiez le prompt avec Ctrl+C.'); }
  });
  el('generate').addEventListener('click', () => task('design-status', 'Génération et contrôle du plan Valeton…', async () => {
    const result = await request('/generate', designBody());
    adoptDocument(result.document);
    renderPreview(result.preview);
    status('design-status', `Plan préparé avec ${rigAiProviderName(result.generation?.provider || getAiSettings()?.mode)}. Relisez les réglages.`, 'ok');
  }));
  el('ingest').addEventListener('click', () => task('design-status', 'Validation de la réponse JSON…', async () => {
    const response = el('response').value.trim();
    if (!response) throw new Error('Collez d’abord la réponse JSON.');
    const result = await request('/preview', documentBody(response));
    adoptDocument(result.document);
    renderPreview(result.preview);
    status('design-status', 'Plan chargé. Ajustez les presets ou créez les fichiers.', 'ok');
  }));
  el('plan-json').addEventListener('input', () => {
    state.dirtyJson = true;
    invalidatePreview();
    el('plans').querySelectorAll('input, select, button').forEach((input) => { input.disabled = true; });
    el('add-plan').disabled = true;
    refreshAiMode();
    status('editor-status', 'JSON modifié : appliquez-le pour reprendre l’édition des paramètres.');
  });
  async function validateDocument() {
    if (state.resourcesDirty) throw new Error('Enregistrez ou relisez le registre des ressources avant validation.');
    if (!state.dirtyJson) {
      const invalid = [...el('plans').querySelectorAll('input[data-vt-edited="true"]')]
        .find((input) => input.dataset.vtInvalid === 'true');
      if (invalid) {
        throw new Error(`Corrigez ${invalid.getAttribute('aria-label')} avant validation (nombre, bornes et pas).`);
      }
    }
    invalidatePreview();
    const result = await request('/preview', documentBody(currentDocument()));
    adoptDocument(result.document);
    renderPreview(result.preview);
    status('editor-status', 'Plan validé. Aperçu prêt.', 'ok');
  }
  el('preview').addEventListener('click', () => task('editor-status', 'Validation des presets…', validateDocument));
  el('apply-json').addEventListener('click', () => task('editor-status', 'Validation du plan JSON…', validateDocument));
  renderBank();
  refreshAiMode();
  return {
    activate: async () => {
      refreshAiMode();
      if (!state.ready && !state.busy) await task('bank-status', 'Lecture des banques…', async () => {
        await Promise.all([
          loadStatus(),
          loadResources().catch((error) => status('resources-status', error.message || String(error), 'error')),
        ]);
      });
    },
    refreshAiMode,
  };
}
