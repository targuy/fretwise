'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const api = '/api/devices/headrush/research';
  let current = null;
  let busy = false;
  const status = (message, error = false) => {
    $('status').textContent = message;
    $('status').classList.toggle('error', error);
  };
  const list = (id, values) => {
    $(id).replaceChildren(...values.map(text => {
      const li = document.createElement('li'); li.textContent = text; return li;
    }));
  };
  async function request(url, options) {
    const response = await fetch(url, options);
    const value = await response.json();
    if (!response.ok) throw new Error(typeof value.detail === 'string' ? value.detail : JSON.stringify(value.detail));
    return value;
  }
  async function work(callback) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('button, input, select').forEach(el => { el.disabled = true; });
    try { await callback(); }
    catch (error) { status(`Refusé : ${error.message}`, true); }
    finally {
      busy = false;
      document.querySelectorAll('button, input, select').forEach(el => { el.disabled = false; });
    }
  }
  function show(dossier) {
    current = dossier;
    const c = dossier.context, e = dossier.evidence;
    const selected = c.selection.sourceTrackId;
    $('track').replaceChildren(new Option('Lister les pistes avant de choisir', ''),
      ...c.tracks.map(t => new Option(`${t.sourceTrackId} · ${t.name} · ${t.kind}`, String(t.sourceTrackId))));
    $('track').value = selected === null ? '' : String(selected);
    $('readiness').textContent = ({needs_selection: 'Choisir maintenant une piste puis reconstruire le dossier.',
      needs_reference: 'Préciser version et partie avant de concevoir une adaptation.',
      context_available: 'Contexte disponible pour la conception. Jouabilité et résultat sonore non qualifiés.'})[c.readiness.status];
    const track = c.tracks.find(t => t.sourceTrackId === selected);
    const fields = [
      ['Référence', `${c.reference.artist} — ${c.reference.title} · ${c.reference.version || 'version inconnue'} · ${c.reference.part || 'partie inconnue'}`],
      ['Partition', `${c.score.filename} · SHA-256 ${c.score.sha256}`],
      ['Arrangement', track ? `${track.name} seule ; autres pistes omises : ${c.selection.omittedTrackIds.join(', ') || 'aucune'}` : 'Aucune sélection implicite'],
      ['Accordage de la piste', track ? `MIDI corde 1 → N : ${track.tuning.join(', ') || 'inconnu'} · capo ${track.capo ?? 'inconnu'}` : 'Choisir une piste'],
      ['Tempo écrit', c.tempo.status === 'extracted' ? c.tempo.points.map(p => `${p.bpm} BPM au temps ${p.writtenBeat}`).join(' ; ') : 'Non extrait'],
      ['Techniques', c.techniques.status === 'extracted' ? `${c.techniques.noteCount} notes ; ${c.techniques.items.map(t => `${t.name} : ${t.count}`).join(', ') || 'aucune technique particulière extraite'}` : 'Non extraites'],
    ];
    $('summary').replaceChildren(...fields.flatMap(([name, value]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = name; dd.textContent = value; return [dt, dd];
    }));
    list('sections', c.sections.length ? c.sections.map(s => `${s.label} · mesure écrite ${s.writtenMeasure}`) : ['Aucune section extraite.']);
    list('limitations', c.limitations.map(l => l.detail));
    $('evidence-summary').textContent = `${e.sources.length} sources enregistrées · ${e.claims.length} affirmations · ${e.calls.length} appels fournisseur consignés.`;
    const scope = s => `${s.version || 'version inconnue'} · ${s.part || 'partie inconnue'} · ${s.passage || 'passage non précisé'}`;
    $('claims').replaceChildren(...e.claims.map(cl => {
      const li = document.createElement('li');
      li.textContent = `Statut déclaré : ${cl.status} — ${cl.text} (${scope(cl.scope)}). ${cl.rationale || ''}`;
      const supports = document.createElement('ul');
      cl.evidence.forEach(support => {
        const row = document.createElement('li');
        row.textContent = `${support.sourceId} · ${support.assessment} · ${scope(support.scope)} · localisateur : ${support.locator || 'inconnu'} · vérification déclarée : ${support.verifiedBy} / ${support.verificationRef || 'aucune'}. ${support.rationale || ''}`;
        supports.append(row);
      });
      if (cl.contradicts.length) {
        const row = document.createElement('li');
        row.textContent = `Contradictions consignées : ${cl.contradicts.join(', ')}`;
        supports.append(row);
      }
      li.append(supports); return li;
    }));
    if (!e.claims.length) list('claims', ['Aucune affirmation documentée à ce stade.']);
    $('sources').replaceChildren(...e.sources.map(source => {
      const li = document.createElement('li'), link = document.createElement('a');
      link.href = source.url; link.textContent = source.title || source.url;
      link.target = '_blank'; link.rel = 'noopener noreferrer';
      li.append(`${source.id} · `, link,
        ` · ${source.acquisition} · origine déclarée : ${source.originId || 'inconnue'} · consultation déclarée : ${source.consultedAt || 'inconnue'}`);
      return li;
    }));
    list('calls', e.calls.length ? e.calls.map(call => `${call.provider} / ${call.model} · ${call.operation} · ${call.createdAt || 'date inconnue'} · recherche Web ${call.webSearch ? 'activée' : 'désactivée'} · sources : ${call.sourceIds.join(', ') || 'aucune'}`) : ['Aucun appel fournisseur dans ce dossier.']);
    $('permalink').href = `?dossier=${dossier.id}`;
    $('workbench').href = `/headrush-workbench?dossier=${dossier.id}`;
    $('document').textContent = JSON.stringify(dossier, null, 2);
    $('result').hidden = false;
  }
  $('score').addEventListener('change', () => {
    $('track').replaceChildren(new Option('Lister les pistes avant de choisir', ''));
  });
  $('context-form').addEventListener('submit', event => {
    event.preventDefault();
    const file = $('score').files[0];
    const params = new URLSearchParams({filename: file?.name || '', artist: $('artist').value.trim(), title: $('title').value.trim()});
    [['version', 'version'], ['part', 'part'], ['reference_url', 'reference-url'], ['track_id', 'track']].forEach(([key, id]) => {
      const value = $(id).value.trim(); if (value) params.set(key, value);
    });
    work(async () => {
      if (!file || file.size > 16 * 1024 * 1024) throw new Error('Partition requise, maximum 16 Mio.');
      status('Extraction en cours…');
      const value = await request(`${api}/context?${params}`, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: file});
      show(value.dossier);
      status(value.cached ? 'Dossier retrouvé : partition, référence et sélection identiques.' : 'Dossier enregistré. Aucun rig modifié.');
    });
  });
  function download(value, name) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], {type: 'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $('download').addEventListener('click', () => current && download(current, `dossier-${current.id.slice(0, 12)}.json`));
  $('download-evidence').addEventListener('click', () => current && download(current.evidence, 'research.evidence.json'));
  $('import-evidence').addEventListener('click', () => {
    const file = $('evidence-file').files[0];
    work(async () => {
      if (!file || file.size > 2 * 1024 * 1024 || !current) throw new Error('Preuves JSON requises, maximum 2 Mio.');
      const value = await request(`${api}/${current.id}/evidence`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: file});
      show(value); status('Variante enregistrée. Cohérence documentaire contrôlée ; vérification des sources seulement déclarée.');
    });
  });
  const identifier = new URLSearchParams(location.search).get('dossier');
  if (identifier) work(async () => {
    show(await request(`${api}/${encodeURIComponent(identifier)}`));
    const ref = current.context.reference;
    ['artist', 'title', 'version', 'part'].forEach(key => { $(key).value = ref[key] || ''; });
    $('reference-url').value = ref.referenceUrl || '';
    status('Dossier enregistré chargé. Pour une nouvelle extraction, choisir la partition.');
  });
})();
