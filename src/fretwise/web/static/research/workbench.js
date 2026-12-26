'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const api = '/api/devices/headrush/workbench';
  let dossier = null, resources = null, brief = null, design = null;
  let researchRequest = null, candidate = null, configuration = null, actions = [], busy = false;
  const evaluations = [];
  const json = value => JSON.stringify(value, null, 2);
  const status = (message, error = false) => {
    $('status').textContent = message; $('status').classList.toggle('error', error);
  };
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const label = (text, control) => { const node = el('label', text); node.append(control); return node; };
  function input(value, onChange, type = 'text') {
    const node = el('input'); node.type = type;
    if (type === 'checkbox') node.checked = Boolean(value); else node.value = value ?? '';
    node.addEventListener('change', () => onChange(type === 'checkbox' ? node.checked : node.value));
    return node;
  }
  function select(values, value, onChange) {
    const node = el('select');
    node.replaceChildren(...values.map(([id, text]) => new Option(text, id)));
    node.value = value ?? '';
    node.addEventListener('change', () => onChange(node.value)); return node;
  }
  function table(target, headers, rows) {
    const node = el('table'), head = el('thead'), body = el('tbody'), tr = el('tr');
    headers.forEach(text => tr.append(el('th', text))); head.append(tr);
    rows.forEach(row => { const line = el('tr'); row.forEach(v => line.append(el('td', typeof v === 'object' ? json(v) : String(v ?? 'Inconnu')))); body.append(line); });
    node.append(head, body); $(target).replaceChildren(node);
  }
  function list(target, rows) { $(target).replaceChildren(...rows.map(text => el('li', text))); }
  function download(value, name) {
    const url = URL.createObjectURL(new Blob([json(value)], {type: 'application/json'}));
    const link = el('a'); link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function request(url, options) {
    const response = await fetch(url, options), value = await response.json();
    if (!response.ok) throw new Error(typeof value.detail === 'string' ? value.detail : json(value.detail));
    return value;
  }
  const post = (action, body) => request(`${api}/${action}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: json(body)});
  const artifact = id => request(`${api}/artifacts/${encodeURIComponent(id)}`);
  async function file(id) {
    const value = $(id).files[0];
    if (!value || value.size > 2 * 1024 * 1024) throw new Error('Fichier JSON requis, maximum 2 Mio.');
    // Keep duplicate keys in the raw response visible to the server's strict decoder.
    return await value.text();
  }
  async function work(callback) {
    if (busy) return; busy = true;
    document.querySelectorAll('button, input, select, textarea').forEach(node => { node.disabled = true; });
    try { await callback(); } catch (error) { status(`Refusé : ${error.message}`, true); }
    finally { busy = false; document.querySelectorAll('button, input, select, textarea').forEach(node => { node.disabled = false; }); }
  }
  function showResources(record) {
    resources = record;
    const doc = record.document;
    $('resources-section').hidden = false;
    $('resources-summary').textContent = `${doc.models.length} modèles · ${doc.blockPresets.length} presets · ${doc.rigs.length} rigs · ${doc.assets.length} fichiers indexés. Capacités physiques non qualifiées par cet import.`;
    list('resource-limits', doc.limitations);
    $('resource-details').textContent = json({device: doc.device, capabilities: doc.capabilities, blockPresets: doc.blockPresets, rigs: doc.rigs, assets: doc.assets});
    $('new-module').replaceChildren(...doc.models.filter(m => m.availability === 'known').map(m => new Option(m.name, m.name)));
  }
  async function loadDossier(identifier) {
    const loaded = await request(`/api/devices/headrush/research/${encodeURIComponent(identifier)}`);
    dossier = loaded; design = null; candidate = null; configuration = null; actions = [];
    evaluations.length = 0;
    ['design-section', 'listening-section'].forEach(id => { $(id).hidden = true; });
    ['research-prompts', 'listening-summary', 'advanced-result'].forEach(id => { $(id).textContent = ''; });
    $('dossier-id').value = dossier.id;
    const ref = dossier.context.reference;
    $('reference').textContent = `${ref.artist} — ${ref.title} · ${ref.version || 'version inconnue'} · ${ref.part || 'partie inconnue'} · ${dossier.evidence.claims.length} affirmations`;
    $('research-tools').hidden = false; researchRequest = null;
    if (!resources) showResources(await post('resources', {document: null, parentId: null}));
    brief = await post('template', {dossierId: dossier.id}); showBrief();
    $('arrangement').textContent = `Piste choisie ${dossier.context.selection.sourceTrackId} ; pistes omises : ${dossier.context.selection.omittedTrackIds.join(', ') || 'aucune'}. Positions écrites ; occurrences et timecodes à renseigner explicitement.`;
    status('Dossier chargé. Préciser contraintes et intentions avant comparaison.');
  }
  function showBrief() {
    $('brief-section').hidden = false;
    ['guitar', 'pickups', 'monitoring'].forEach(key => { $(key).value = brief.player[key].startsWith('À préciser') ? '' : brief.player[key]; });
    $('mode').value = brief.mode; $('max-gestures').value = brief.player.maxGestures;
    $('allow-banks').checked = brief.player.allowBankChange;
    renderBlocks(); renderPassages();
  }
  function renderBlocks() {
    $('blocks').replaceChildren(...brief.blocks.map(block => {
      const card = el('div', undefined, 'card'), row = el('div', undefined, 'grid');
      card.append(el('h4', `${block.id} · ${block.module}`));
      row.append(label('Rôle', select([['core', 'Son de base'], ['drive', 'Saturation'], ['level', 'Niveau'], ['delay', 'Delay'], ['reverb', 'Réverbération'], ['modulation', 'Modulation libre'], ['other', 'Autre']], block.role, value => { block.role = value; })));
      const optional = label('Effet facultatif pour la variante simplifiée', input(block.optional, value => { block.optional = value; }, 'checkbox')); optional.className = 'check'; row.append(optional); card.append(row);
      const presets = resources.document.blockPresets.filter(p => p.module === block.module);
      if (presets.length) card.append(label('Preset de départ (remplace les réglages saisis)', select([['', 'Paramètres explicites'], ...presets.map(p => [p.id, `${p.name} · ${p.availability}`])], block.presetId || '', value => { block.presetId = value || null; block.params = {}; delete block.paramsRaw; renderBlocks(); })));
      const detail = el('details'); detail.append(el('summary', 'Réglages et fichiers explicitement sélectionnés'));
      const params = el('textarea'); params.rows = 5; params.value = block.paramsRaw ?? json(block.params); params.setAttribute('aria-label', `Réglages ${block.id}`);
      params.addEventListener('change', () => { block.paramsRaw = params.value; });
      params.dataset.params = block.id; detail.append(params);
      resources.document.assets.forEach(asset => {
        const control = label(`${asset.name} · ${asset.kind} · ${asset.availability}`, input(block.assetIds.includes(asset.id), checked => { block.assetIds = checked ? [...block.assetIds, asset.id] : block.assetIds.filter(id => id !== asset.id); }, 'checkbox')); control.className = 'check'; detail.append(control);
      });
      card.append(detail);
      const remove = el('button', 'Retirer ce bloc'); remove.type = 'button'; remove.addEventListener('click', () => { brief.blocks = brief.blocks.filter(b => b.id !== block.id); brief.passages.forEach(p => { p.enables = p.enables.filter(id => id !== block.id); }); renderBlocks(); renderPassages(); }); card.append(remove);
      return card;
    }));
  }
  function renderPassages() {
    $('passages').replaceChildren(...brief.passages.map(passage => {
      const card = el('div', undefined, 'card'), grid = el('div', undefined, 'grid');
      card.append(el('h4', passage.id));
      grid.append(label('Libellé', input(passage.label, v => { passage.label = v; })));
      [['writtenMeasure', 'Mesure écrite'], ['occurrence', 'Occurrence jouée']].forEach(([key, title]) => { const control = input(passage[key], v => { passage[key] = v === '' ? null : Number(v); }, 'number'); control.min = 1; grid.append(label(title, control)); });
      grid.append(label('Timecode de référence (facultatif)', input(passage.referenceTimecode, v => { passage.referenceTimecode = v || null; })));
      grid.append(label('Caractère de gain', select([['unchanged', 'Inchangé'], ['clean', 'Clair'], ['crunch', 'Crunch'], ['distorted', 'Saturé'], ['fuzz', 'Fuzz']], passage.gainCharacter, v => { passage.gainCharacter = v; })));
      grid.append(label('Rôle de niveau', select([['base', 'Base'], ['foreground', 'Premier plan'], ['accent', 'Accent']], passage.levelRole, v => { passage.levelRole = v; })));
      card.append(grid, label('Intention musicale', input(passage.intent, v => { passage.intent = v; })), label('Critère d’écoute', input(passage.listeningCriterion, v => { passage.listeningCriterion = v; })));
      const effects = el('div', undefined, 'grid');
      brief.blocks.forEach(block => { const control = label(`${block.module} actif`, input(passage.enables.includes(block.id), checked => { passage.enables = checked ? [...passage.enables, block.id] : passage.enables.filter(id => id !== block.id); }, 'checkbox')); control.className = 'check'; effects.append(control); }); card.append(effects);
      if (dossier.evidence.claims.length) dossier.evidence.claims.forEach(claim => { const control = label(`Appui déclaré : ${claim.text} (${claim.status})`, input(passage.claimIds.includes(claim.id), checked => { passage.claimIds = checked ? [...passage.claimIds, claim.id] : passage.claimIds.filter(id => id !== claim.id); }, 'checkbox')); control.className = 'check'; card.append(control); });
      return card;
    }));
  }
  function readPlayer() {
    return {guitar: $('guitar').value.trim(), pickups: $('pickups').value.trim(), monitoring: $('monitoring').value.trim(), maxGestures: Number($('max-gestures').value), allowBankChange: $('allow-banks').checked};
  }
  function showDesign(record) {
    design = record; $('design-section').hidden = false;
    $('design-id').textContent = `Variante ${record.id.slice(0, 16)} · état matériel et qualité sonore non vérifiés.`;
    $('candidates').replaceChildren(...record.document.candidates.map(item => {
      const card = el('div', undefined, 'card');
      card.append(el('h3', item.label), el('span', item.readiness === 'offline_candidate' ? 'Candidat hors appareil' : 'À réviser', 'badge'));
      const ul = el('ul'); [...item.errors, ...item.limitations].forEach(text => ul.append(el('li', text))); card.append(ul);
      card.append(el('p', `${item.configurations.length} configuration(s) · effets facultatifs omis : ${item.omittedOptionalBlocks.join(', ') || 'aucun'}`));
      const button = el('button', 'Examiner ce candidat'); button.addEventListener('click', () => showCandidate(item)); card.append(button); return card;
    }));
    if (record.document.candidates.length) showCandidate(record.document.candidates[0]);
  }
  function showCandidate(item) {
    candidate = item;
    $('configuration').replaceChildren(...item.configurations.map(c => new Option(`${item.label} · ${c.id} · ${c.passageIds.join(', ')}`, c.id)));
    table('gestures', ['Depuis', 'Vers', 'Gestes', 'Conditions'], item.gestures.map(g => [g.from ?? g.fromPassage ?? g.fromPassageId, g.to ?? g.toPassage ?? g.toPassageId, g.gestures ?? 'Inconnu', g.preparation ?? g.note ?? g.reason ?? g.qualification ?? json(g)]));
    showConfiguration(item.configurations[0] || null); renderListening();
  }
  function showConfiguration(value) {
    configuration = value; actions = [];
    $('config-status').textContent = value ? 'Simulation disponible. Correspondance native et commandes physiques non qualifiées.' : 'Aucune configuration valide : corriger les erreurs du candidat.';
    if (!value) { ['scene-matrix', 'assignments', 'simulation-buttons'].forEach(id => $(id).replaceChildren()); $('plan').textContent = ''; $('simulation-state').textContent = ''; return; }
    const intent = value.performance;
    table('scene-matrix', ['Scène', ...intent.controls.map(c => `${c.id} (${c.owner})`)], intent.scenes.map(s => [s.label, ...intent.controls.map(c => Object.hasOwn(s.values, c.id) ? (s.values[c.id] === true ? 'Actif' : s.values[c.id] === false ? 'Inactif' : s.values[c.id]) : 'Conservé explicitement')]));
    table('assignments', ['Banque', 'Bouton', 'Geste', 'Cible'], intent.assignments.map(a => [a.bank, a.button, a.gesture, `${a.label} → ${a.targetId}`]));
    $('plan').textContent = json(value.plan); $('performance-json').value = json(intent);
    const buttons = intent.assignments.map(a => { const button = el('button', `${a.bank}/${a.button} · ${a.label}`); button.addEventListener('click', () => simulate({kind: 'assignment', id: a.id})); return button; });
    intent.layout.banks.forEach(bank => { const button = el('button', `Banque ${bank} (simulation)`); button.addEventListener('click', () => simulate({kind: 'bank', id: bank})); buttons.push(button); });
    $('simulation-buttons').replaceChildren(...buttons);
    $('simulation-state').textContent = json({initial: intent.initial, actions: []});
  }
  function simulate(action) { work(async () => {
    if (!configuration) throw new Error('Choisir une configuration valide.');
    const proposed = action ? [...actions, action] : [];
    const result = await post('simulate', {intent: configuration.performance, actions: proposed});
    actions = proposed; $('simulation-state').textContent = json(result);
    status(`${actions.length} action(s) simulée(s). État après chaque commande consultable.`);
  }); }
  function renderListening() {
    $('listening-section').hidden = false;
    $('listening-passages').replaceChildren(...design.document.brief.passages.map(p => {
      const card = el('div', undefined, 'card'); card.dataset.passage = p.id;
      card.append(el('h4', p.label));
      const result = select([['unknown', 'Pas de conclusion'], ['better', 'Meilleur'], ['same', 'Équivalent'], ['worse', 'Moins bon']], 'unknown', () => {}); result.dataset.result = p.id;
      const notes = el('textarea'); notes.rows = 2; notes.dataset.notes = p.id;
      card.append(label(`Critère : ${p.listeningCriterion}`, result), label('Observation et limites', notes)); return card;
    }));
  }
  $('load-dossier').addEventListener('click', () => work(() => loadDossier($('dossier-id').value.trim())));
  $('research-request').addEventListener('click', () => work(async () => {
    researchRequest = await post('research-request', {dossierId: dossier.id});
    $('research-prompts').textContent = json(researchRequest); download(researchRequest, 'recherche-demande.json');
    status('Demande contextualisée exportée. Aucun appel fournisseur effectué.');
  }));
  $('research-run').addEventListener('click', () => work(async () => {
    status('Recherche OpenAI en cours : dossier dérivé transmis ; un seul appel.');
    const result = await post('research-run', {dossierId: dossier.id, provider: 'openai'});
    if (result.dossier) {
      await loadDossier(result.dossier.id);
      status(result.status === 'cached' ? 'Résultat retrouvé sans nouvel appel. Variante chargée.' : 'Recherche conservée dans une variante. Affirmations et adaptations à vérifier.');
    } else {
      $('research-prompts').textContent = json(result);
      const reasons = (result.diagnostics?.messages || []).join(' ');
      const state = result.status === 'refused' ? 'refusée' : 'au résultat incertain';
      status(`Recherche ${state}. ${reasons} Trace conservée ; aucune relance automatique.`, true);
    }
  }));
  $('research-import').addEventListener('click', () => work(async () => {
    if (!researchRequest) throw new Error('Préparer la demande de recherche pour ce dossier.');
    const raw = await file('research-file');
    const result = await request(`${api}/research-import`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: `{"dossierId":${json(dossier.id)},"request":${json(researchRequest)},"result":${raw}}`});
    await loadDossier(result.id); status('Recherche liée à une nouvelle variante. Affirmations proposées à vérifier.');
  }));
  $('resources-import').addEventListener('click', () => work(async () => {
    const raw = await file('resources-file');
    showResources(await request(`${api}/resources`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: `{"document":${raw},"parentId":${json(resources?.id || null)}}`}));
    renderBlocks(); status('Inventaire conservé. Régénérer les candidats pour adopter ce nouvel état.');
  }));
  $('resources-export').addEventListener('click', () => resources && download(resources.document, 'inventaire-headrush.json'));
  $('add-block').addEventListener('click', () => {
    if (!brief) return; const module = $('new-module').value;
    let index = brief.blocks.length + 1; while (brief.blocks.some(b => b.id === `block-${index}`)) index++;
    brief.blocks.push({id: `block-${index}`, module, role: 'other', params: {}, assetIds: [], presetId: null, optional: false}); renderBlocks(); renderPassages();
  });
  $('add-passage').addEventListener('click', () => {
    if (!brief) return; const index = brief.passages.length + 1;
    brief.passages.push({id: `passage-${index}`, label: `Passage ${index}`, writtenMeasure: null, occurrence: null, referenceTimecode: null, enables: brief.blocks.map(b => b.id), claimIds: [], intent: 'À préciser', gainCharacter: 'unchanged', levelRole: 'base', listeningCriterion: 'Intelligibilité, niveau et espace'}); renderPassages();
  });
  $('generate').addEventListener('click', () => work(async () => {
    brief.player = readPlayer(); brief.mode = $('mode').value;
    // Raw parameter objects reach the server decoder intact, including duplicate keys.
    const blocksRaw = brief.blocks.map(block => {
      const {paramsRaw, params, ...fields} = block;
      const control = [...document.querySelectorAll('[data-params]')].find(n => n.dataset.params === block.id);
      return `${json(fields).slice(0, -1)},"params":${control ? control.value : paramsRaw ?? json(params)}}`;
    }).join(',');
    const {blocks, ...briefFields} = brief;
    const briefRaw = `${json(briefFields).slice(0, -1)},"blocks":[${blocksRaw}]}`;
    const result = await request(`${api}/design`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: `{"dossierId":${json(dossier.id)},"resourceId":${json(resources.id)},"brief":${briefRaw},"parentId":${json(design?.id || null)}}`});
    brief = structuredClone(result.document.brief); showDesign(result);
    status('Candidats enregistrés. Examiner erreurs, contrôles conservés et gestes inconnus.');
  }));
  $('configuration').addEventListener('change', () => showConfiguration(candidate.configurations.find(c => c.id === $('configuration').value)));
  $('simulation-reset').addEventListener('click', () => simulate(null));
  $('export-design').addEventListener('click', () => design && download(design, 'candidats-headrush.json'));
  $('qualification').addEventListener('click', () => work(async () => {
    if (!configuration) throw new Error('Configuration valide requise.');
    const result = await post('qualification', {designId: design.id, candidateId: candidate.id, configurationId: configuration.id});
    download(result, 'qualification-headrush.json'); status('Dossier exporté : éléments manquants explicités, aucune autorisation d’écriture ni qualification matérielle.');
  }));
  $('performance-validate').addEventListener('click', () => work(async () => {
    const raw = $('performance-json').value;
    const result = await request(`${api}/performance`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: `{"resourceId":${json(resources.id)},"parentId":null,"intent":${raw}}`});
    $('advanced-result').textContent = json(result); status('Intention avancée conservée, aperçu complet disponible. Aucune commande envoyée.');
  }));
  $('save-listening').addEventListener('click', () => work(async () => {
    const ref = design.document.reference, player = readPlayer();
    const observations = design.document.brief.passages.map(p => ({passageId: p.id, criterion: p.listeningCriterion, result: [...document.querySelectorAll('[data-result]')].find(n => n.dataset.result === p.id).value, notes: [...document.querySelectorAll('[data-notes]')].find(n => n.dataset.notes === p.id).value.trim(), recordingRef: null}));
    const report = {schemaVersion: 'rig.evaluation.v1', designId: design.id, candidateId: candidate.id, conditions: {guitar: player.guitar, pickups: player.pickups, monitoring: player.monitoring, referenceKey: ref.songKey, referenceVersion: ref.version, referencePart: ref.part, levelMatched: $('level-matched').checked, deviceRigId: $('listening-rig').value.trim()}, observations, preferred: $('preferred').checked, notes: $('listening-notes').value.trim(), createdAt: new Date().toISOString()};
    const record = await post('evaluation', {document: report, parentId: null}); evaluations.push(record.id);
    $('listening-summary').textContent = json(await post('listening', {evaluationIds: evaluations}));
    status('Écoute déclarée conservée avec ses conditions et éventuelles régressions par passage.');
  }));
  $('load-listening').addEventListener('click', () => work(async () => {
    const result = await post('evaluations', {designId: design.id});
    $('listening-summary').textContent = json(result);
    status(`${result.records.length} retour(s) conservé(s) pour cette variante, préférences comprises.`);
  }));
  async function refreshHistory() {
    const result = await request(`${api}/history/design`);
    ['history-old', 'history-new'].forEach(id => $(id).replaceChildren(...result.records.map(r => new Option(`${r.id.slice(0, 16)}${r.parentId ? ' · variante' : ' · origine'}`, r.id))));
    status(`${result.records.length} variante(s) récente(s) consultable(s).`);
  }
  $('refresh-history').addEventListener('click', () => work(refreshHistory));
  $('history-open').addEventListener('click', () => work(async () => {
    const record = await artifact($('history-new').value);
    if (record.dependencies.resourceArtifact) showResources(await artifact(record.dependencies.resourceArtifact));
    await loadDossier(record.document.dossierId); brief = structuredClone(record.document.brief); showBrief(); showDesign(record);
    status('Ancienne variante ouverte. Son inventaire reste attaché à ses plans ; nouvel inventaire requis pour la régénérer.');
  }));
  $('history-compare').addEventListener('click', () => work(async () => {
    $('history-comparison').textContent = json(await post('compare', {oldId: $('history-old').value, newId: $('history-new').value}));
    status('Dépendances comparées. Nouvelle preuve documentaire ne démontre aucun gain sonore.');
  }));
  const initial = new URLSearchParams(location.search).get('dossier');
  if (initial) work(() => loadDossier(initial));
})();
