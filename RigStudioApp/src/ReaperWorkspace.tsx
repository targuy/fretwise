import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Locale, Rig } from './domain';
import { client } from './client';
import { GenericPictogram } from './GenericPictogram';
import { t, translateMessage } from './i18n';
import type { ReaperMidiBinding, ReaperParameter, ReaperPlugin, ReaperScene, ReaperSnapshot, ReaperStatus, ReaperUserCommand } from './reaper-domain';
import { filterReaperPlugins, normalizedReaperValue, reaperIllustration, reaperMidiIssue, reaperSwitchGuard, reaperToneSources } from './reaper-workspace';
import './reaper.css';

type SwitchIntent = { kind: 'new'; name: string; starter: boolean } | { kind: 'tone'; rig: Rig } | { kind: 'open'; id: string };
type SceneDraft = { id: string; name: string; type: 'none' | 'pc' | 'cc'; channel: number; number: number; device: number };
const ReaperErrorContext = createContext('');

/** Real host workspace: native REAPER projects own plugins, opaque state and audio. */
export function ReaperWorkspace({ locale, active, onPendingChange, toneRigs = [], pendingSourceRig, onSourceConsumed, onImportTonePreset, mode = 'full', onOpenEquipment, onOpenRigs }: {
  locale: Locale; active: boolean; onPendingChange: (pending: boolean) => void;
  toneRigs?: Rig[]; pendingSourceRig?: Rig | null; onSourceConsumed?: () => void;
  onImportTonePreset?: () => void;
  mode?: 'full' | 'rigs' | 'equipment';
  onOpenEquipment?: () => void;
  onOpenRigs?: () => void;
}) {
  const [status, setStatus] = useState<ReaperStatus | null>(null);
  const statusRef = useRef<ReaperStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const epoch = useRef(0);
  const polling = useRef<Promise<void> | null>(null);
  const [error, setError] = useState('');
  const [catalog, setCatalog] = useState<ReaperPlugin[]>([]);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [parameterQuery, setParameterQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [starter, setStarter] = useState(true);
  const [toneSourceId, setToneSourceId] = useState('');
  const [switchIntent, setSwitchIntent] = useState<SwitchIntent | null>(null);
  const [sceneDraft, setSceneDraft] = useState<SceneDraft | null>(null);
  const [removeFx, setRemoveFx] = useState<string | null>(null);
  const [removeScene, setRemoveScene] = useState<ReaperScene | null>(null);
  const [recaptureScene, setRecaptureScene] = useState<ReaperScene | null>(null);
  const snapshot = status?.snapshot;
  const hasProject = !!snapshot?.projectId;
  const connected = !!status?.connected;
  const fx = snapshot?.effects.find(item => item.guid === selected) ?? snapshot?.effects[0];
  const toneSources = reaperToneSources(toneRigs, pendingSourceRig);
  const toneSource = toneSources.find(item => item.id === toneSourceId);

  useEffect(() => {
    if (pendingSourceRig) { setToneSourceId(pendingSourceRig.id); setNewName(pendingSourceRig.name.slice(0, 100)); }
  }, [pendingSourceRig]);

  function accept(value: ReaperStatus) { statusRef.current = value; setStatus(value); }
  function acceptSnapshot(value: ReaperSnapshot) {
    const previous = statusRef.current;
    if (previous) accept({ ...previous, connected: true, snapshot: value });
  }
  async function run(operation: () => Promise<void>): Promise<void> {
    if (pending.current) return;
    pending.current = true; epoch.current += 1; setBusy(true); onPendingChange(true); setError('');
    try { await polling.current; await operation(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { pending.current = false; setBusy(false); onPendingChange(false); }
  }
  async function command(value: ReaperUserCommand) { await run(async () => acceptSnapshot(await client.reaperCommand(value))); }

  useEffect(() => {
    if (!active || client.isDemo()) return;
    let disposed = false;
    const poll = () => {
      if (pending.current || polling.current) return;
      const version = epoch.current;
      polling.current = client.reaperStatus().then(value => {
        if (!disposed && version === epoch.current) accept(value);
      }).catch((cause: unknown) => {
        if (!disposed && version === epoch.current) {
          if (statusRef.current) accept({ ...statusRef.current, connected: false });
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }).finally(() => { polling.current = null; });
    };
    poll(); const timer = window.setInterval(poll, 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [active]);

  async function executeSwitch(intent: SwitchIntent) {
    if (intent.kind !== 'open') {
      acceptSnapshot(intent.kind === 'tone' ? await client.reaperCreateFromToneRig(intent.rig) : await client.reaperCreate(intent.name, intent.starter));
      accept(await client.reaperStatus()); setNewName('');
      if (intent.kind === 'tone') { setToneSourceId(''); onSourceConsumed?.(); }
    } else accept(await client.reaperOpen(intent.id));
    setSelected(''); setSceneDraft(null); setSwitchIntent(null); setCatalogOpen(false);
  }
  function requestSwitch(intent: SwitchIntent) {
    void run(async () => {
      const current = await client.reaperStatus(); accept(current);
      if (reaperSwitchGuard(false, current.snapshot?.dirty ?? false) === 'save') setSwitchIntent(intent);
      else await executeSwitch(intent);
    });
  }
  function editScene(scene?: ReaperScene) {
    setSceneDraft({ id: scene?.id ?? crypto.randomUUID(), name: scene?.name ?? '',
      type: scene?.midi?.type ?? 'none', channel: scene?.midi?.channel ?? 1,
      number: scene?.midi?.number ?? 0, device: scene?.midi?.device ?? -1 });
  }
  const binding: ReaperMidiBinding | undefined = sceneDraft && sceneDraft.type !== 'none'
    ? { type: sceneDraft.type, channel: sceneDraft.channel, number: sceneDraft.number, device: sceneDraft.device } : undefined;
  const midiIssue = binding ? reaperMidiIssue(binding, snapshot?.scenes ?? [], sceneDraft!.id) : undefined;
  const filteredPlugins = filterReaperPlugins(catalog, query);
  const parameters = fx?.parameters.filter(parameter => parameter.name.toLocaleLowerCase(locale).includes(parameterQuery.toLocaleLowerCase(locale))) ?? [];

  return <ReaperErrorContext.Provider value={error}><div className={`${mode === 'equipment' ? '' : 'page-content '}reaper-workspace`} data-reaper-workspace data-reaper-mode={mode} aria-busy={busy}>
    <div className="page-heading"><div><span className="eyebrow">{t(locale, 'PÉDALIER SUR ORDINATEUR')}</span>{mode === 'equipment' ? <h2>{t(locale, 'PC · REAPER')}</h2> : <h1>{t(locale, 'PC · REAPER')}</h1>}<p>{t(locale, 'Vos plugins, vos scènes et votre pédalier MIDI dans une même chaîne.')}</p></div>
      <div className="reaper-actions"><span className={`connection-mode ${connected ? 'writable' : ''}`} role="status">{t(locale, connected ? 'REAPER connecté' : 'REAPER non connecté')}</span>
        {mode === 'rigs' && onOpenEquipment && <button className="secondary" disabled={busy} onClick={onOpenEquipment}>{t(locale, 'Connexion locale')}</button>}
        {mode === 'equipment' && onOpenRigs && <button className="primary" disabled={busy} onClick={onOpenRigs}>{t(locale, 'Mes rigs')}</button>}
      </div></div>
    {busy && <p className="reaper-progress" role="status"><span className="spinner"/>{t(locale, 'Opération REAPER en cours…')}</p>}
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {client.isDemo() ? <p className="info-panel">{t(locale, 'Le pilotage REAPER nécessite l’application de bureau RigStudio.')}</p> : <>
      <section className="connection-panel reaper-connection" hidden={mode === 'rigs'} style={mode === 'rigs' ? { display: 'none' } : undefined}>
        <div><h2>{t(locale, 'Connexion locale')}</h2><p>{t(locale, 'REAPER exécute les plugins et gère votre interface audio. RigStudio pilote les réglages.')}</p></div>
        <div className="reaper-actions"><button className="secondary" disabled={busy} onClick={() => void run(async () => accept(await client.reaperStatus()))}>{t(locale, 'Actualiser')}</button>
          <button className="primary" disabled={busy || !status?.installed} onClick={() => void run(async () => accept(await client.reaperLaunch()))}>{t(locale, 'Lancer REAPER')}</button></div>
        {!connected && <div className="info-panel"><p>{t(locale, 'Lancez REAPER, terminez ses fenêtres de démarrage, puis actualisez. RigStudio ouvre une session PC dédiée ; votre projet personnel reste séparé.')}</p>
          {!status?.installed && <p>{t(locale, 'Installez REAPER sur ce PC, puis actualisez la connexion.')}</p>}
          <details className="reaper-advanced"><summary>{t(locale, 'Connexion manuelle si nécessaire')}</summary><p>{t(locale, 'Dans REAPER : Actions → Show action list… → ReaScript → Load… ; sélectionnez RigStudio.lua puis Run. Gardez le script actif.')}</p>
            <button className="secondary" disabled={busy} onClick={() => void run(async () => { await client.reaperShowBridge(); })}>{t(locale, 'Afficher le script de connexion')}</button>
            {status?.bridgePath && <code>{status.bridgePath}</code>}</details></div>}
        {status?.detail && <small className="muted">{translateMessage(locale, status.detail)}</small>}
      </section>
      <div hidden={mode === 'equipment'} style={{ display: mode === 'equipment' ? 'none' : 'contents' }} data-reaper-rig-editor><div className="reaper-library-layout">
        <section className="reaper-panel"><div className="reaper-section-heading"><h2>{t(locale, 'Bibliothèque PC')}</h2>{onImportTonePreset && <button className="text-button" disabled={busy} title={t(locale, 'Importer un preset .t3kpreset')} aria-label={t(locale, 'Importer un preset .t3kpreset')} onClick={onImportTonePreset}>{t(locale, 'Importer')}</button>}</div>
          <p className="small-text muted">{t(locale, 'Projets REAPER locaux. Les ressources externes des plugins restent nécessaires à leur emplacement.')}</p>
          <div className="reaper-rigs">{status?.rigs.map(rig => <button key={rig.id} className={`reaper-rig ${snapshot?.projectId === rig.id ? 'selected' : ''}`} disabled={!connected || busy} onClick={() => requestSwitch({ kind: 'open', id: rig.id })} title={rig.path}><strong>{rig.name}</strong><small>{new Date(rig.savedAt).toLocaleString(locale)}</small></button>)}
            {!status?.rigs.length && <p className="muted">{t(locale, 'Aucun rig PC enregistré.')}</p>}</div>
          <form onSubmit={event => { event.preventDefault(); if (newName.trim() && (!toneSourceId || toneSource)) requestSwitch(toneSource ? { kind: 'tone', rig: { ...structuredClone(toneSource), name: newName.trim() } } : { kind: 'new', name: newName.trim(), starter }); }}>
            <label className="field">{t(locale, 'Nom du nouveau rig PC')}<input value={newName} maxLength={100} disabled={!connected || busy} onChange={event => setNewName(event.target.value)}/></label>
            {!toneSource && <label className="checkbox-line"><input type="checkbox" checked={starter} disabled={!connected || busy} onChange={event => setStarter(event.target.checked)}/>{t(locale, 'Démarrer avec TONE3000, delay et réverbération')}</label>}
            {!!toneSources.length && <details className="reaper-tone-source" open={!!toneSourceId}><summary>{t(locale, 'Partir d’un preset TONE3000')}</summary>
              <label className="field">{t(locale, 'Preset TONE3000 à charger')}<select value={toneSourceId} disabled={busy} onChange={event => { const id = event.target.value; setToneSourceId(id); if (id) setNewName(toneSources.find(item => item.id === id)!.name.slice(0, 100)); }}>
                <option value="">{t(locale, 'Sans preset source')}</option>{toneSources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</select></label>
              {toneSource && <><p className="small-text muted">{t(locale, 'Charge les captures et réglages de ce preset dans TONE3000, avec EQ, delay et réverbération dans REAPER. Écoute désactivée au départ.')}</p>
                <button type="button" className="text-button" disabled={busy} onClick={() => { setToneSourceId(''); onSourceConsumed?.(); }}>{t(locale, 'Retirer la source')}</button></>}
            </details>}
            <button className="primary" disabled={!connected || busy || !newName.trim() || (!!toneSourceId && !toneSource)}>{t(locale, toneSource ? 'Créer avec ce preset' : 'Créer le rig PC')}</button>
          </form>
        </section>
        <section className="reaper-panel reaper-session"><div className="reaper-section-heading"><div><span className="eyebrow">{t(locale, 'PROJET OUVERT')}</span><h2>{snapshot?.name || t(locale, 'Créez ou ouvrez un rig PC')}</h2></div>
          <button className="primary" disabled={!connected || !hasProject || busy} onClick={() => void run(async () => accept(await client.reaperSave()))}>{t(locale, 'Enregistrer dans la bibliothèque')}</button></div>
          {hasProject && snapshot && <><p className="small-text muted">{t(locale, snapshot.dirty ? 'Modifications non enregistrées' : 'Projet enregistré')}{' · '}{snapshot.version}</p>
            <div className="reaper-input"><label className="field">{t(locale, 'Entrée audio')}<select value={snapshot.input} disabled={!connected || busy} onChange={event => void command({ action: 'setMonitoring', payload: { enabled: snapshot.monitoring, input: Number(event.target.value) } })}>
              {snapshot.input < 0 && <option value={-1} disabled>{t(locale, 'Aucune entrée')}</option>}{snapshot.audioInputs.map((name, index) => <option key={index} value={index}>{index + 1}. {name}</option>)}</select></label>
              <label className="checkbox-line"><input type="checkbox" checked={snapshot.monitoring} disabled={!connected || busy || snapshot.input < 0 || !snapshot.audioInputs.length} onChange={event => void command({ action: 'setMonitoring', payload: { enabled: event.target.checked, input: snapshot.input } })}/>{t(locale, 'Écoute de la guitare')}</label></div>
            <p className="small-text muted">{t(locale, 'Écoute désactivée à la création. Réglez le pilote ASIO et le niveau de sortie dans REAPER avant de l’activer.')}</p>
            {!connected && <p className="info-panel">{t(locale, 'Dernier état reçu. Reconnectez REAPER avant toute modification.')}</p>}
            {snapshot.warnings.map((warning, index) => <p key={index} className="info-panel">{translateMessage(locale, warning)}</p>)}</>}
        </section>
      </div>
      {hasProject && snapshot && <>
        <section className="chain-row editing"><header className="chain-row-heading"><div><span className="eyebrow">{t(locale, 'CHAÎNE PC')}</span><strong>{snapshot.name}</strong><small>{t(locale, 'Illustrations génériques ; le nom indique le plugin réellement chargé.')}</small></div></header>
          <div className="signal-chain active-signal-chain"><span className="signal-end"><span className="jack-dot"/>{t(locale, 'IN')}</span>
            {snapshot.effects.map((effect, index) => <div className="chain-piece" key={effect.guid}><button className={`block-card ${fx?.guid === effect.guid ? 'selected' : ''} ${effect.enabled ? '' : 'bypassed'}`} onClick={() => { setSelected(effect.guid); setParameterQuery(''); }}>
              <div className="block-top"><span>{String(index + 1).padStart(2, '0')}</span><span className={`led ${effect.enabled && !effect.offline ? 'on' : ''}`}/></div>
              <GenericPictogram equipment={reaperIllustration(effect)} enabled={effect.enabled && !effect.offline} className="pedal-art"/>
              <strong title={effect.name}>{effect.name}</strong><small>{t(locale, effect.offline ? 'Plugin hors ligne' : effect.enabled ? 'Activé' : 'Désactivé')}</small></button>
              <div className="chain-move-controls"><button className="icon-button" disabled={!connected || busy || index === 0} aria-label={`${t(locale, 'Déplacer avant')} : ${effect.name}`} onClick={() => void command({ action: 'moveFx', payload: { guid: effect.guid, delta: -1 } })}>←</button>
                <button className="icon-button" disabled={!connected || busy || index === snapshot.effects.length - 1} aria-label={`${t(locale, 'Déplacer après')} : ${effect.name}`} onClick={() => void command({ action: 'moveFx', payload: { guid: effect.guid, delta: 1 } })}>→</button></div><span className="connector"/></div>)}
            <button className="add-block" disabled={!connected || busy} onClick={() => void run(async () => { setCatalog(await client.reaperCatalog()); setCatalogOpen(true); })}><span aria-hidden="true">＋</span>{t(locale, 'Ajouter un effet')}</button><span className="signal-end">{t(locale, 'OUT')}<span className="jack-dot"/></span></div>
          {!!snapshot.scenes.length && <p className="small-text muted reaper-chain-note">{t(locale, 'Modifier l’ordre ou la liste des plugins invalide les scènes existantes. Recapturez-les après modification.')}</p>}
        </section>
        {fx && <section className="reaper-panel"><div className="reaper-section-heading"><h2>{fx.name}</h2><div className="reaper-actions">
          <label className="checkbox-line"><input type="checkbox" checked={fx.enabled} disabled={!connected || busy || fx.offline} onChange={event => void command({ action: 'setEnabled', payload: { guid: fx.guid, enabled: event.target.checked } })}/>{t(locale, 'Activé')}</label>
          <button className="secondary" disabled={!connected || busy || fx.offline} onClick={() => void command({ action: 'showFx', payload: { guid: fx.guid } })}>{t(locale, 'Ouvrir le plugin')}</button>
          <button className="text-button danger" disabled={!connected || busy} onClick={() => setRemoveFx(fx.guid)}>{t(locale, 'Retirer le plugin')}</button></div></div>
          <p className="small-text muted">{t(locale, 'Les valeurs affichées viennent du plugin. Chargez les NAM et IR dans sa fenêtre native.')}</p>
          <label className="field reaper-parameter-search">{t(locale, 'Rechercher un paramètre')}<input value={parameterQuery} onChange={event => setParameterQuery(event.target.value)}/></label>
          <div className="reaper-parameters">{parameters.map(parameter => <ReaperParameterControl key={`${fx.guid}/${parameter.ident}`} locale={locale} parameter={parameter} disabled={!connected || busy || fx.offline} onCommit={value => command({ action: 'setParam', payload: { guid: fx.guid, ident: parameter.ident, value: normalizedReaperValue(value) } })}/>)}</div>
          {!parameters.length && <p className="muted">{t(locale, 'Aucun paramètre exposé correspondant. Utilisez la fenêtre du plugin.')}</p>}
        </section>}
        <section className="reaper-panel"><div className="reaper-section-heading"><div><span className="eyebrow">{t(locale, 'SCÈNES & PÉDALIER')}</span><h2>{t(locale, 'Vos sons en un geste')}</h2></div><button className="primary" disabled={!connected || busy || !snapshot.effects.length} onClick={() => editScene()}>{t(locale, 'Capturer une scène')}</button></div>
          <p className="small-text muted">{t(locale, 'Une scène mémorise les paramètres exposés et les bypass. Les captures NAM restent celles du projet.')}</p>
          <p className="small-text muted">{t(locale, 'Activez votre entrée MIDI pour le contrôle dans REAPER. PC : 0–127 ; CC : déclenchement au passage à 64 ou plus.')}</p>
          {snapshot.lastMidi && <p className="reaper-midi-status" role="status">{t(locale, 'Dernier MIDI : {p0}, canal {p1}, numéro {p2}, valeur {p3}', { p0: snapshot.lastMidi.type.toUpperCase(), p1: snapshot.lastMidi.channel, p2: snapshot.lastMidi.number, p3: snapshot.lastMidi.value })}</p>}
          <div className="reaper-scenes">{snapshot.scenes.map(scene => <article key={scene.id} className={`reaper-scene ${snapshot.activeSceneId === scene.id ? 'selected' : ''}`}>
            <button className="reaper-scene-recall" disabled={!connected || busy} onClick={() => void command({ action: 'recallScene', payload: { id: scene.id } })} aria-pressed={snapshot.activeSceneId === scene.id}><span className={`led ${snapshot.activeSceneId === scene.id ? 'on' : ''}`}/><strong>{scene.name}</strong><small>{scene.midi ? `${scene.midi.type.toUpperCase()} ${scene.midi.number} · ${t(locale, 'Canal')} ${scene.midi.channel} · ${scene.midi.device === -1 ? t(locale, 'Toutes les entrées MIDI') : snapshot.midiInputs.find(input => input.id === scene.midi!.device)?.name ?? scene.midi.device}` : t(locale, 'Sans affectation MIDI')}</small></button>
            <div className="reaper-actions"><button className="text-button" disabled={!connected || busy} onClick={() => editScene(scene)}>{t(locale, 'Nom et MIDI')}</button><button className="text-button" disabled={!connected || busy} onClick={() => setRecaptureScene(scene)}>{t(locale, 'Recapturer')}</button><button className="text-button danger" disabled={!connected || busy} onClick={() => setRemoveScene(scene)}>{t(locale, 'Supprimer')}</button></div></article>)}</div>
        </section>
      </>}
      </div>
    </>}
    {catalogOpen && <ReaperDialog title={t(locale, 'Plugins installés dans REAPER')} onClose={() => setCatalogOpen(false)} busy={busy} locale={locale}>
      <label className="field">{t(locale, 'Rechercher un plugin')}<input autoFocus value={query} onChange={event => setQuery(event.target.value)}/></label>
      <p className="small-text muted">{t(locale, 'Si un plugin manque, lancez la détection VST dans REAPER, puis actualisez.')}</p><button className="secondary" disabled={busy} onClick={() => void run(async () => setCatalog(await client.reaperCatalog()))}>{t(locale, 'Actualiser')}</button>
      <div className="reaper-plugin-list">{filteredPlugins.map(plugin => <button key={plugin.ident} className="reaper-plugin-choice" disabled={busy || !connected} onClick={() => void run(async () => { const value = await client.reaperCommand({ action: 'addFx', payload: { ident: plugin.ident } }); acceptSnapshot(value); setSelected(value.effects.at(-1)?.guid ?? ''); setCatalogOpen(false); })}><strong>{plugin.name}</strong><small>{plugin.ident}</small><span aria-hidden="true">＋</span></button>)}</div>
      {!filteredPlugins.length && <p>{t(locale, 'Aucun plugin trouvé.')}</p>}
    </ReaperDialog>}
    {switchIntent && <ReaperDialog title={t(locale, 'Enregistrer avant de changer de rig')} locale={locale} busy={busy} onClose={() => setSwitchIntent(null)}><p>{t(locale, 'Le projet REAPER contient des modifications. Enregistrez-les pour poursuivre, ou annulez.')}</p>
      <button className="primary" disabled={busy} onClick={() => void run(async () => { const saved = await client.reaperSave(); accept(saved); if (saved.snapshot?.dirty) throw new Error('Le projet reste modifié après enregistrement.'); await executeSwitch(switchIntent); })}>{t(locale, 'Enregistrer et continuer')}</button></ReaperDialog>}
    {sceneDraft && <ReaperDialog title={t(locale, 'Nom et MIDI')} locale={locale} busy={busy} onClose={() => setSceneDraft(null)}>
      <form onSubmit={event => { event.preventDefault(); if (!sceneDraft.name.trim() || midiIssue) return; void run(async () => { acceptSnapshot(await client.reaperCommand({ action: snapshot?.scenes.some(scene => scene.id === sceneDraft.id) ? 'updateScene' : 'captureScene', payload: { id: sceneDraft.id, name: sceneDraft.name.trim(), midi: binding } })); setSceneDraft(null); }); }}>
        <label className="field">{t(locale, 'Nom de la scène')}<input autoFocus value={sceneDraft.name} maxLength={80} onChange={event => setSceneDraft({ ...sceneDraft, name: event.target.value })}/></label>
        <label className="field">{t(locale, 'Message du pédalier')}<select value={sceneDraft.type} onChange={event => setSceneDraft({ ...sceneDraft, type: event.target.value as SceneDraft['type'] })}><option value="none">{t(locale, 'Sans affectation MIDI')}</option><option value="pc">{t(locale, 'Program Change (PC)')}</option><option value="cc">{t(locale, 'Control Change (CC)')}</option></select></label>
        {binding && <><div className="reaper-midi-fields"><label className="field">{t(locale, 'Canal')}<input type="number" min={1} max={16} value={sceneDraft.channel} onChange={event => setSceneDraft({ ...sceneDraft, channel: event.target.valueAsNumber })}/></label><label className="field">{t(locale, 'Numéro MIDI (0–127)')}<input type="number" min={0} max={127} value={sceneDraft.number} onChange={event => setSceneDraft({ ...sceneDraft, number: event.target.valueAsNumber })}/></label></div>
          <label className="field">{t(locale, 'Entrée MIDI')}<select value={sceneDraft.device} onChange={event => setSceneDraft({ ...sceneDraft, device: Number(event.target.value) })}><option value={-1}>{t(locale, 'Toutes les entrées MIDI')}</option>{snapshot?.midiInputs.map(input => <option key={input.id} value={input.id}>{input.name}</option>)}{sceneDraft.device !== -1 && !snapshot?.midiInputs.some(input => input.id === sceneDraft.device) && <option value={sceneDraft.device}>{t(locale, 'Entrée indisponible ({p0})', { p0: sceneDraft.device })}</option>}</select></label></>}
        {midiIssue && <p className="error-panel" role="alert">{t(locale, midiIssue)}</p>}<button className="primary" disabled={busy || !connected || !sceneDraft.name.trim() || !!midiIssue}>{t(locale, 'Enregistrer la scène')}</button>
      </form></ReaperDialog>}
    {removeFx && <ReaperDialog title={t(locale, 'Retirer le plugin')} locale={locale} busy={busy} onClose={() => setRemoveFx(null)}><p>{snapshot?.effects.find(effect => effect.guid === removeFx)?.name}</p><p>{t(locale, 'Les scènes existantes devront être recapturées.')}</p><button className="primary" disabled={busy || !connected} onClick={() => void run(async () => { acceptSnapshot(await client.reaperCommand({ action: 'removeFx', payload: { guid: removeFx } })); setRemoveFx(null); })}>{t(locale, 'Retirer le plugin')}</button></ReaperDialog>}
    {removeScene && <ReaperDialog title={t(locale, 'Supprimer la scène')} locale={locale} busy={busy} onClose={() => setRemoveScene(null)}><p>{removeScene.name}</p><button className="primary" disabled={busy || !connected} onClick={() => void run(async () => { acceptSnapshot(await client.reaperCommand({ action: 'deleteScene', payload: { id: removeScene.id } })); setRemoveScene(null); })}>{t(locale, 'Supprimer')}</button></ReaperDialog>}
    {recaptureScene && <ReaperDialog title={t(locale, 'Recapturer la scène')} locale={locale} busy={busy} onClose={() => setRecaptureScene(null)}><p>{recaptureScene.name}</p><p>{t(locale, 'Remplacer cette scène par les réglages actuellement chargés dans REAPER ?')}</p><button className="primary" disabled={busy || !connected} onClick={() => void run(async () => { acceptSnapshot(await client.reaperCommand({ action: 'captureScene', payload: { id: recaptureScene.id, name: recaptureScene.name, midi: recaptureScene.midi } })); setRecaptureScene(null); })}>{t(locale, 'Recapturer')}</button></ReaperDialog>}
  </div></ReaperErrorContext.Provider>;
}

function ReaperDialog({ title, locale, busy, onClose, children }: {
  title: string; locale: Locale; busy: boolean; onClose: () => void; children: React.ReactNode;
}) {
  const error = useContext(ReaperErrorContext);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    (panel.current?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)') ?? panel.current)?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <div className="modal-backdrop reaper-dialog" role="presentation"><section ref={panel} tabIndex={-1} className="modal" role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => {
    if (event.key === 'Escape' && !busy) onClose();
    if (event.key !== 'Tab') return;
    const controls = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? [])];
    const first = controls[0], last = controls.at(-1);
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }}><header className="modal-header"><h2>{title}</h2><button className="icon-button" aria-label={t(locale, 'Fermer')} disabled={busy} onClick={onClose}>×</button></header><div className="modal-body">{error && <p role="alert" className="error-panel">{translateMessage(locale, error)}</p>}{children}</div></section></div>;
}

function ReaperParameterControl({ parameter, locale, disabled, onCommit }: {
  parameter: ReaperParameter; locale: Locale; disabled: boolean; onCommit: (value: number) => Promise<void>;
}) {
  const [value, setValue] = useState(parameter.value);
  const draft = useRef(parameter.value), interacting = useRef(false), submitting = useRef(false);
  useEffect(() => { if (!interacting.current) { setValue(parameter.value); draft.current = parameter.value; } }, [parameter.value, disabled]);
  async function commit() {
    interacting.current = false;
    if (disabled || submitting.current || draft.current === parameter.value) return;
    submitting.current = true;
    try { await onCommit(draft.current); } finally { submitting.current = false; }
  }
  return <label className="parameter"><span>{parameter.name}<output>{parameter.formatted || parameter.value.toFixed(3)}</output></span>
    {parameter.toggle ? <input type="checkbox" aria-label={parameter.name} checked={parameter.value >= 0.5} disabled={disabled} onChange={event => void onCommit(event.target.checked ? 1 : 0)}/> : <input type="range" aria-label={parameter.name} aria-valuetext={parameter.formatted} min={0} max={1} step={parameter.step && parameter.step > 0 && parameter.step <= 1 ? parameter.step : 0.001} value={value} disabled={disabled}
      onPointerDown={() => { interacting.current = true; }} onKeyDown={() => { interacting.current = true; }}
      onChange={event => { draft.current = event.target.valueAsNumber; setValue(draft.current); }}
      onPointerUp={() => void commit()} onPointerCancel={() => { interacting.current = false; setValue(parameter.value); draft.current = parameter.value; }} onKeyUp={() => void commit()} onBlur={() => void commit()}/>}
    {value !== parameter.value && <small>{t(locale, 'Relâchez pour appliquer le réglage.')}</small>}
  </label>;
}
