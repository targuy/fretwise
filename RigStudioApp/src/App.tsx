import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { client } from './client';
import { REFERENCE_CATALOG } from './catalog';
import { makeBlock, newRig, TARGET_LABELS } from './domain';
import { adaptationDraft, inferDesignTarget, toneExportIssue, valetonExportIssue, withValetonSource, withToneSource, isValetonUsableEquipment, valetonUsableModels, valetonChainSummary, valetonPresetSlot } from './rig-workflow';
import { headrushRigName, headrushPreviewName } from './headrush-name';
import { equipmentResourceKind, resourceIsAIEnabled, resourceRole, resourceUsableForBlock } from './resource-policy';
import { bindingLocation, canConfirmBinding, deviceResources, EMPTY_RESOURCE_FILTERS, filterResources, RESOURCE_ROLE_LABELS, resourceMatchesQuery, resourceRoleIssue, rigMatchesQuery } from './resource-workflow';
import type { ResourceFilters } from './resource-workflow';
import type { Binding, Block, Bootstrap, Equipment, HeadRushConnection, HeadRushPreview, IdeaKind, Parameter, ResourceRole, Rig, Target, ToneResource } from './domain';

type View = 'rigs' | 'equipment' | 'resources' | 'devices';
type IconName = 'grid' | 'plus' | 'sliders' | 'layers' | 'device' | 'spark' | 'arrow' | 'save' | 'download' | 'search' | 'close' | 'trash' | 'copy' | 'refresh' | 'music' | 'link' | 'check' | 'up' | 'down';
const icons: Record<IconName, ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  plus: <path d="M12 5v14M5 12h14"/>, sliders: <><path d="M4 7h5m4 0h7M4 17h10m4 0h2"/><circle cx="11" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></>,
  layers: <><path d="m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/></>,
  device: <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 10h10M8 15h.01M16 15h.01"/></>,
  spark: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3ZM20 2v4m-2-2h4"/></>,
  arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>, save: <><path d="M5 3h12l4 4v14H3V3h2Zm2 0v6h10V3M7 21v-8h10v8"/></>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></>, search: <><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></>,
  close: <path d="m6 6 12 12M6 18 18 6"/>, trash: <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></>,
  refresh: <><path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/></>,
  music: <><path d="M9 18V5l12-2v13M9 9l12-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="18" cy="16" rx="3" ry="2"/></>,
  link: <><path d="m10 13 4-4m-6 7-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 10a4 4 0 0 0 6 0l5-5a4 4 0 0 0-6-6l-1 1"/></>,
  check: <path d="m5 12 4 4L20 5"/>, up: <path d="m6 15 6-6 6 6"/>, down: <path d="m6 9 6 6 6-6"/>,
};
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}
const categoryColors: Record<string, string> = {
  Overdrive: '#799b69', Distorsion: '#d88345', Fuzz: '#b3686c', Gate: '#90a3aa',
  Compresseur: '#d17d64', Wah: '#b49b61', Modulation: '#7799c1', Delay: '#69a79b',
  Réverbération: '#a095c7', Amplificateur: '#bd965f', Baffle: '#9b8e78', IR: '#6da799',
  'Capture NAM': '#c4985e', Égaliseur: '#9e9bac', Accordeur: '#adadad',
};
function gearColor(equipment?: Equipment): string { return categoryColors[equipment?.category ?? ''] ?? '#a99271'; }
function PedalArt({ equipment, small = false }: { equipment?: Equipment; small?: boolean }) {
  const color = gearColor(equipment);
  const isAmp = equipment?.category === 'Amplificateur' || equipment?.category === 'Baffle';
  return <svg className={`pedal-art ${small ? 'small' : ''}`} viewBox="0 0 180 142" role="img" aria-label={`Illustration schématique originale : ${equipment?.name ?? 'effet'}`}>
    {isAmp ? <>
      <rect x="19" y="23" width="142" height="98" rx="8" fill="#181a1c" stroke={color} strokeWidth="2"/>
      <rect x="28" y="33" width="124" height="20" rx="3" fill={color}/>
      {[43, 63, 83, 103, 123, 141].map(x => <circle key={x} cx={x} cy="43" r="3" fill="#292927"/>)}
      <rect x="28" y="61" width="124" height="50" rx="2" fill="#292a28"/>
      {[67, 74, 81, 88, 95, 102].map(y => <path key={y} d={`M31 ${y}h118`} stroke="#555348" strokeWidth="1" opacity=".6"/>)}
      <path d="M70 23v-7h40v7" stroke={color} strokeWidth="3" fill="none"/>
      <text x="90" y="92" textAnchor="middle" fill="#e7ddc6" fontSize="12" fontFamily="Georgia,serif" fontStyle="italic">{equipment?.manufacturer}</text>
    </> : <>
      <rect x="48" y="10" width="84" height="124" rx="9" fill="#101213" opacity=".35" transform="translate(3 4)"/>
      <rect x="46" y="8" width="88" height="124" rx="8" fill={color}/>
      <rect x="51" y="13" width="78" height="114" rx="5" fill="none" stroke="#fff" strokeOpacity=".18"/>
      <rect x="39" y="67" width="7" height="15" rx="2" fill="#86857d"/><rect x="134" y="67" width="7" height="15" rx="2" fill="#86857d"/>
      {[66, 90, 114].map((x, i) => <g key={x}><circle cx={x} cy="34" r="9" fill="#222729"/><path d={`M${x} 28v4`} stroke="#f5ead1" strokeWidth="1.5" transform={`rotate(${i * 45 - 30} ${x} 34)`}/></g>)}
      <text x="90" y="60" textAnchor="middle" fill="#172220" fontSize="8" fontWeight="700" letterSpacing=".4">{equipment?.manufacturer?.slice(0, 19).toUpperCase() ?? 'RIG STUDIO'}</text>
      <text x="90" y="75" textAnchor="middle" fill="#14201f" fontSize="9" fontWeight="700">{equipment?.name?.slice(0, 19) ?? 'EFFECT'}</text>
      <circle cx="90" cy="89" r="2" fill="#eaf6d0"/><circle cx="90" cy="110" r="9" fill="#cac6b5" stroke="#f0eddf" strokeWidth="2"/><circle cx="90" cy="110" r="5" fill="#999b91"/>
    </>}
  </svg>;
}
function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const container = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => Array.from(container.current?.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]') ?? []).filter(el => !el.hasAttribute('disabled'));
    focusable()[0]?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current();
      if (event.key === 'Tab') {
        const items = focusable(); const first = items[0]; const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={container} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2><button className="icon-button" aria-label="Fermer" onClick={onClose}><Icon name="close"/></button></header>{children}
    </section>
  </div>;
}

export default function App() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [view, setView] = useState<View>('rigs');
  const [rig, setRig] = useState<Rig>(() => newRig());
  const [dirty, setDirty] = useState(false);
  const [activeBlock, setActiveBlock] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [gearQuery, setGearQuery] = useState('');
  const [category, setCategory] = useState('Tous');
  const [catalogScope, setCatalogScope] = useState('references');
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [idea, setIdea] = useState('');
  const [ideaKind, setIdeaKind] = useState<IdeaKind>('sound');
  const [designTarget, setDesignTarget] = useState<Target>('valeton');
  const [toneUrl, setToneUrl] = useState('');
  const [resourceEdit, setResourceEdit] = useState<ToneResource | null>(null);
  const [resourceFilters, setResourceFilters] = useState<ResourceFilters>({ ...EMPTY_RESOURCE_FILTERS });
  const [blockResourceQuery, setBlockResourceQuery] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [target, setTarget] = useState<Target>('valeton');
  const [targetSlot, setTargetSlot] = useState('');
  const [targetName, setTargetName] = useState('');
  const [deviceFormat, setDeviceFormat] = useState<'native' | 'transfer'>('native');
  const [sourceChoice, setSourceChoice] = useState('');
  const [toneSourceChoice, setToneSourceChoice] = useState('');
  const [headrushPreview, setHeadrushPreview] = useState<(HeadRushPreview & { rig: Rig }) | null>(null);
  const [headrushConfirmed, setHeadrushConfirmed] = useState(false);
  const [connectionDraft, setConnectionDraft] = useState<HeadRushConnection | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: () => void; confirmLabel?: string } | null>(null);
  const equipment = data?.equipment.length ? data.equipment : REFERENCE_CATALOG;
  const selectedBlock = rig.blocks.find(block => block.id === activeBlock);
  const selectedEquipment = equipment.find(item => item.id === selectedBlock?.equipmentId);
  const resourceDirty = !!resourceEdit && JSON.stringify(resourceEdit) !== JSON.stringify(data?.resources.find(item => item.id === resourceEdit.id));
  const connection = connectionDraft ?? data?.headrushConnection ?? { host: '', allowWrite: false, revision: 0 };
  const connectionDirty = !!connectionDraft && JSON.stringify(connectionDraft) !== JSON.stringify(data?.headrushConnection);
  const valetonChain = valetonChainSummary(rig, equipment);
  const valetonDonorModels = valetonUsableModels(equipment, data?.valetonDonors?.modelIds ?? []);
  const valetonReferenceReady = !!data?.valetonDonors?.autoSourceName && (data.valetonDonors.referenceCount ?? 0) > 0;
  const valetonIssue = valetonExportIssue(rig, equipment, valetonReferenceReady);
  const valetonNativeExport = target === 'valeton' && deviceFormat === 'native';
  const selectedPresetSlot = valetonPresetSlot(targetSlot);
  const validValetonName = /^[\x20-\x7e]{1,8}$/.test(targetName.trim());
  const toneIssue = toneExportIssue(rig);
  const toneNativeExport = target === 'tone3000' && deviceFormat === 'native';
  const toneFixedChain = !!rig.toneNative && inferDesignTarget(rig) === 'tone3000';
  const filteredResources = filterResources(data?.resources ?? [], resourceFilters);
  const blockResourceKind = selectedEquipment && equipmentResourceKind(selectedEquipment);
  const compatibleBlockResources = selectedEquipment ? (data?.resources ?? []).filter(resource => resourceUsableForBlock(resource, selectedEquipment, { requireInstalled: true })) : [];
  const visibleBlockResources = compatibleBlockResources.filter(resource => resourceMatchesQuery(resource, blockResourceQuery));
  const currentBlockResource = data?.resources.find(resource => resource.id === selectedBlock?.resourceId);

  useEffect(() => { void load(); }, []);
  useEffect(() => { setBlockResourceQuery(''); }, [activeBlock]);
  useEffect(() => { invalidateHeadRushPreview(); }, [rig, target, targetName, targetSlot, deviceFormat, exportOpen, data?.resources, connectionDraft, data?.headrushConnection]);
  useEffect(() => {
    if (!dirty && !resourceDirty && !connectionDirty) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent); return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, resourceDirty, connectionDirty]);
  async function load() {
    setBusy('Ouverture de la bibliothèque'); setError('');
    try { const value = await client.bootstrap(); setData(value); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(''); }
  }
  async function run<T,>(label: string, action: () => Promise<T>, complete?: (result: T) => void): Promise<void> {
    setBusy(label); setError(''); setNotice('');
    try { const result = await action(); complete?.(result); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(''); }
  }
  function updateRig(patch: Partial<Rig>) {
    setRig(previous => ({ ...previous, ...patch })); setDirty(true);
    if (patch.blocks) { const inferred = inferDesignTarget({ ...rig, ...patch }); if (inferred !== 'reference') setDesignTarget(inferred); }
  }
  function invalidateHeadRushPreview() { setHeadrushPreview(null); setHeadrushConfirmed(false); }
  function updateConnection(patch: Partial<Pick<HeadRushConnection, 'host' | 'allowWrite'>>) {
    invalidateHeadRushPreview();
    setConnectionDraft({ ...connection, ...patch });
  }
  function saveConnection() {
    invalidateHeadRushPreview();
    void run('Enregistrement de la connexion HeadRush', async () => {
      const saved = await client.saveHeadrushConnection({ ...connection, host: connection.host.trim() });
      setData(previous => previous ? { ...previous, headrushConnection: saved, capabilities: previous.capabilities.map(value => value.id === 'headrush' ? { ...value, read: false, write: false, status: 'Connexion à vérifier', detail: `Adresse enregistrée : ${saved.host}. Testez la connexion directe au Core.` } : value) } : previous);
      setConnectionDraft(null);
      return saved;
    }, saved => setNotice(`Connexion ${saved.host} enregistrée. Écriture ${saved.allowWrite ? 'autorisée après aperçu et confirmation' : 'désactivée'}.`));
  }
  function testConnection() {
    invalidateHeadRushPreview();
    if (connectionDirty) { setError('Enregistrez ou annulez les modifications de connexion avant de tester l’adresse.'); return; }
    void run('Lecture de l’état des appareils', () => client.probeDevices(), capabilities => {
      setData(previous => previous ? { ...previous, capabilities } : previous);
      const headrush = capabilities.find(value => value.id === 'headrush');
      setNotice(headrush ? `${headrush.status}. ${headrush.detail}` : 'État HeadRush non disponible.');
    });
  }
  function acknowledgeHeadRush() {
    setConfirm({
      title: 'Vérifier le résultat sur le Core',
      text: `Vérifiez sur le HeadRush Core à ${data?.headrushConnection?.host ?? ''} le rig chargé, ses réglages et sa sauvegarde. Cette confirmation permet à RigStudio de relire l’état du Core et de lever le blocage du précédent envoi. Un nouveau transfert exigera un nouvel aperçu.`,
      confirmLabel: 'J’ai vérifié le Core, lever le blocage',
      action: () => {
        invalidateHeadRushPreview();
        void run('Vérification du Core et levée du blocage', async () => {
          const result = await client.acknowledgeHeadrush();
          const capabilities = await client.probeDevices();
          setData(previous => previous ? { ...previous, capabilities } : previous);
          return result;
        }, result => setNotice(result.message ?? 'État du Core vérifié et blocage levé. Préparez un nouvel aperçu avant tout envoi.'));
      },
    });
  }
  function prepareHeadRush() {
    invalidateHeadRushPreview();
    if (connectionDirty) { setError('Enregistrez ou annulez les modifications de connexion avant de préparer un envoi.'); return; }
    const submittedRig = { ...structuredClone(rig), name: targetName.trim() };
    void run('Préparation de l’envoi au Core', () => client.previewHeadrush(submittedRig), preview => {
      setHeadrushPreview({ ...preview, rig: submittedRig });
      setNotice('Aperçu prêt. Vérifiez les détails avant d’autoriser la création sur le Core.');
    });
  }
  function applyHeadRush() {
    if (!headrushPreview || !headrushConfirmed) return;
    if (connectionDirty || data?.headrushConnection?.allowWrite !== true) { invalidateHeadRushPreview(); setError('Enregistrez l’autorisation d’écriture dans Mes appareils puis préparez un nouvel aperçu.'); return; }
    if (!headrushOperation(headrushPreview.preview)) { setError('Opération HeadRush inconnue. Refaire un aperçu avant de continuer.'); return; }
    if (Date.parse(headrushPreview.expiresAt) <= Date.now()) {
      invalidateHeadRushPreview(); setError('Cet aperçu a expiré. Préparez un nouvel envoi.'); return;
    }
    const preview = headrushPreview;
    invalidateHeadRushPreview();
    void run('Création du rig sur le HeadRush Core', () => client.applyHeadrush(preview.rig, preview.previewId), result => {
      if (result.ok !== true) {
        setError(`Résultat HeadRush non confirmé. Vérifiez l’appareil avant une nouvelle tentative. ${result.message ?? ''} ${(result.notes ?? []).join(' ')}`);
        return;
      }
      setNotice(`HeadRush : ${result.rigName ?? preview.rig.name} · ${result.mode ?? 'opération terminée'} · ${result.verified ?? 0} paramètres vérifiés · enregistrement ${result.saved ? 'confirmé' : 'non effectué'}. ${(result.notes ?? []).join(' ')}`);
    });
  }
  function updateBlock(id: string, patch: Partial<Block>) { updateRig({ blocks: rig.blocks.map(block => block.id === id ? { ...block, ...patch } : block) }); }
  function loadRig(value: Rig, unsaved = false) {
    setRig(structuredClone(value)); setDirty(unsaved); setActiveBlock(value.blocks[0]?.id ?? null);
    setIdea(value.description); setIdeaKind(value.kind); setView('rigs');
    const inferred = inferDesignTarget(value); if (inferred !== 'reference') setDesignTarget(inferred);
    setSourceChoice(''); setToneSourceChoice('');
  }
  function openExport(destination?: Target) {
    const inferred = inferDesignTarget(rig);
    const chosen = destination ?? (inferred === 'reference' ? target : inferred);
    setTarget(chosen); setExportOpen(true);
    setTargetName(chosen === 'tone3000' ? `${rig.name.slice(0, 110)} - copie` : chosen === 'headrush' ? headrushRigName(rig.name) : rig.name);
    setTargetSlot('');
  }
  function showAdaptation(destination: Target) {
    invalidateHeadRushPreview(); setExportOpen(false); setView('rigs'); setDesignTarget(destination);
    requestAnimationFrame(() => document.getElementById('rig-adaptation')?.scrollIntoView({behavior:'smooth',block:'start'}));
  }
  function guard(action: () => void) {
    if (dirty) setConfirm({ title: 'Modifications non enregistrées', text: 'Continuer abandonnera les modifications du rig ouvert. Enregistrez-le pour les conserver.', action });
    else action();
  }
  function addEquipment(item: Equipment) {
    if (item.id.startsWith('valeton:') && !isValetonUsableEquipment(item)) { setError('Cet emplacement GP-150 ne contient pas de modèle utilisable. Choisissez un effet ou un ampli qualifié.'); return; }
    const block = makeBlock(item); updateRig({ blocks: [...rig.blocks, block] }); setActiveBlock(block.id); setCatalogOpen(false); setView('rigs');
  }
  function moveBlock(id: string, delta: number) {
    const blocks = [...rig.blocks]; const index = blocks.findIndex(block => block.id === id); const next = index + delta;
    if (next < 0 || next >= blocks.length) return;
    [blocks[index], blocks[next]] = [blocks[next], blocks[index]]; updateRig({ blocks });
  }
  function removeBlock(id: string) { updateRig({ blocks: rig.blocks.filter(block => block.id !== id) }); if (id === activeBlock) setActiveBlock(null); }
  function save() {
    if (!rig.name.trim()) { setError('Donnez un nom au rig avant de l’enregistrer.'); return; }
    void run('Enregistrement', () => client.saveRig(rig), saved => {
      setRig(saved); setDirty(false); setData(previous => previous ? { ...previous, rigs: [saved, ...previous.rigs.filter(item => item.id !== saved.id)] } : previous);
      setNotice(`« ${saved.name} » enregistré · révision ${saved.revision}`);
    });
  }
  function importRig() { guard(() => void run('Import du rig', async () => {
    const value = await client.importRig();
    if (value) setData(await client.bootstrap());
    return value;
  }, value => { if (value) { loadRig(value); setNotice('Rig importé dans la bibliothèque. Ses réglages sont prêts à éditer.'); } })); }
  function importTonePreset() { guard(() => void run('Import du preset TONE3000', async () => {
    const value = await client.importTonePreset();
    if (value) setData(await client.bootstrap());
    return value;
  }, value => { if (value) { loadRig(value); setCatalogOpen(false); setTarget('tone3000'); setNotice('Preset TONE3000 importé. Captures archivées localement ; réglages prêts à éditer et à exporter sous un autre nom.'); } })); }
  function importValetonDonors() {
    invalidateHeadRushPreview();
    void run('Import des presets sources GP-150', async () => {
      const result = await client.importValetonDonors();
      if (result) setData(await client.bootstrap());
      return result;
    }, result => { if (result) setNotice(`Sources GP-150 mises à jour : ${result.count} presets, ${valetonUsableModels(equipment, result.modelIds).length} modèles utilisables.`); });
  }
  function attachSource(selection?: string) {
    void run('Association du PRST source', async () => {
      if (selection?.startsWith('rig:')) {
        const source = data?.rigs.find(item => item.id === selection.slice(4));
        if (!source) throw new Error('Rig source absent de la bibliothèque.');
        return withValetonSource(rig, source);
      }
      return client.attachValetonSource(rig, selection?.startsWith('donor:') ? selection.slice(6) : undefined);
    }, value => {
      if (!value) return;
      setRig(value); setDirty(true); setSourceChoice(''); setDesignTarget('valeton');
      setNotice('PRST source associé. La chaîne et ses réglages sont conservés. Enregistrez le rig pour conserver cette association.');
    });
  }
  function sourceControls() {
    const sources = data?.valetonDonors?.sources ?? [];
    const library = data?.rigs.filter(value => value.native) ?? [];
    return <section className="donor-panel">
      <div className="donor-heading"><Icon name="device" size={16}/><strong>Source PRST personnalisée</strong></div>
      <p>{rig.native ? `Source conservée · emplacement d’origine ${rig.native.slot} · empreinte ${rig.native.sha256.slice(0, 10)}` : valetonReferenceReady ? 'La structure fournie avec RigStudio sera utilisée automatiquement.' : 'Aucune structure locale disponible.'}</p>
      <p className="small-text muted">Option avancée : associer un PRST personnel pour conserver sa structure. Cela ne choisit pas le slot du futur export.</p>
      {valetonChain.count > 0 && valetonChain.usable === 0 && <p className="info-panel">La chaîne actuelle contient {valetonChain.empty} emplacements « None » et aucun modèle utilisable. Ce sont des emplacements vides, pas des effets. {valetonDonorModels.length ? `La banque fournit ${valetonDonorModels.length} modèles : relancez la conception ou adaptez une copie.` : 'Ajoutez des presets sources contenant des amplis ou effets, ou associez un autre PRST, puis relancez la conception.'}</p>}
      {!!(sources.length + library.length) && <><label className="field">Réutiliser un PRST déjà importé<select value={sourceChoice} onChange={event => setSourceChoice(event.target.value)}><option value="">Choisir une source…</option>{sources.length > 0 && <optgroup label="Banque de presets sources">{sources.map(source => <option key={source.sha256} value={`donor:${source.sha256}`}>{source.fileName} · slot {source.slot}</option>)}</optgroup>}{library.length > 0 && <optgroup label="Rigs de la bibliothèque">{library.map(source => <option key={source.id} value={`rig:${source.id}`}>{source.name} · slot {source.native!.slot}</option>)}</optgroup>}</select></label><button className="secondary full-width" disabled={!!busy || !sourceChoice} onClick={() => attachSource(sourceChoice)}>Associer ce PRST au rig</button></>}
      <button className="secondary full-width" disabled={!!busy} onClick={() => attachSource()}><Icon name="download" size={15}/>{rig.native ? 'Choisir un autre PRST source…' : 'Choisir un fichier PRST source…'}</button>
    </section>;
  }
  function attachToneSource(selection?: string) {
    void run('Association du preset source TONE3000', async () => {
      if (selection) {
        const source = data?.rigs.find(item => item.id === selection);
        if (!source) throw new Error('Preset source absent de la bibliothèque.');
        return withToneSource(rig, source);
      }
      return client.attachToneSource(rig);
    }, value => {
      if (!value) return;
      setRig(value); setDirty(true); setToneSourceChoice(''); setDesignTarget('tone3000');
      if (target === 'tone3000' && targetName === rig.name) setTargetName(`${rig.name.slice(0, 110)} - copie`);
      setNotice('Source .t3kpreset associée. Votre conception est conservée ; adaptez une copie à la chaîne de cette source.');
    });
  }
  function toneSourceControls() {
    const library = data?.rigs.filter(value => value.toneNative) ?? [];
    return <section className="donor-panel">
      <div className="donor-heading"><Icon name="layers" size={16}/><strong>Preset source TONE3000</strong></div>
      <p>{rig.toneNative ? `${rig.toneNative.fileName} · ${(rig.toneNative.byteLength / 1048576).toLocaleString('fr-FR', {maximumFractionDigits: 1})} Mio conservés sur cet ordinateur` : 'Aucun fichier .t3kpreset associé.'}</p>
      <p className="small-text muted">Captures NAM/IR, blocs et routage de la source sont conservés. Réglez les contrôles disponibles et le bypass ; les ajouts, suppressions et remplacements de captures nécessitent une nouvelle source créée dans TONE3000.</p>
      {library.length > 0 && <><label className="field">Réutiliser un preset importé<select value={toneSourceChoice} onChange={event => setToneSourceChoice(event.target.value)}><option value="">Choisir une source…</option>{library.map(source => <option key={source.id} value={source.id}>{source.name} · {source.toneNative!.fileName}</option>)}</select></label><button className="secondary full-width" disabled={!!busy || !toneSourceChoice} onClick={() => attachToneSource(toneSourceChoice)}>Associer cette source</button></>}
      <button className="secondary full-width" disabled={!!busy} onClick={() => attachToneSource()}><Icon name="download" size={15}/>Choisir un fichier .t3kpreset source…</button>
    </section>;
  }
  function importLegacyResources() {
    invalidateHeadRushPreview();
    void run('Import de l’inventaire Studio', async () => {
      const result = await client.importLegacyResources();
      if (result) setData(await client.bootstrap());
      return result;
    }, result => { if (result) setNotice(`${result.count} ressources de l’inventaire Studio importées.`); });
  }
  function donorControls() {
    const donors = data?.valetonDonors;
    return <section className="donor-panel">
      <div className="donor-heading"><Icon name="layers" size={16}/><strong>Banque de modèles GP-150</strong></div>
      <p><b>{donors?.count ?? 0}</b> presets · <b>{valetonDonorModels.length}</b> modèles utilisables</p>
      <p className="small-text muted">Un PRST décrit un seul preset : il n’existe pas de PRST global contenant tous les modèles. RigStudio assemble les modèles de ses références et de vos sources personnelles.</p>
      {!valetonDonorModels.length && <p className="info-panel">{donors?.count ? 'Les presets importés ne fournissent aucun modèle qualifié. Les emplacements « None » ne comptent pas comme effets.' : 'Aucun preset dans la banque. Ajoutez des PRST contenant les amplis et effets souhaités.'}</p>}
      <button className="secondary full-width" disabled={!!busy} onClick={importValetonDonors}><Icon name="plus" size={15}/>Ajouter des PRST personnels</button>
      {!!valetonDonorModels.length && <details className="metadata-details"><summary>Modèles utilisables pour l’export</summary><ul>{valetonDonorModels.map(item => <li key={item.id}>{item.name}</li>)}</ul></details>}
    </section>;
  }
  function valetonReferencePanel() {
    const bank = data?.valetonDonors;
    return <section className="reference-status"><div><Icon name="check" size={17}/><strong>{valetonReferenceReady ? 'Base GP-150 installée' : 'Base GP-150 à vérifier'}</strong></div>
      <p>{valetonReferenceReady ? `${bank?.referenceCount} presets de référence fournis · ${valetonDonorModels.length} modèles utilisables au total. Aucun import PRST nécessaire pour démarrer.` : 'La base fournie avec RigStudio est indisponible. Vérifiez l’installation ou ajoutez vos PRST dans les options avancées.'}</p>
      {!!bank?.userCount && <small>{bank.userCount} sources personnelles ajoutées.</small>}
      <details className="advanced-sources"><summary>Options avancées · sources et modèles GP-150</summary>{sourceControls()}{donorControls()}</details>
    </section>;
  }
  async function persistCurrentRig(): Promise<Rig> {
    if (!dirty && rig.revision) return rig;
    const saved = await client.saveRig(rig);
    setRig(saved); setDirty(false);
    setData(previous => previous ? { ...previous, rigs: [saved, ...previous.rigs.filter(item => item.id !== saved.id)] } : previous);
    return saved;
  }
  function generate() {
    if (!idea.trim()) { setError('Décrivez le son, le genre ou indiquez le titre et l’artiste.'); return; }
    void run('Conception du son avec des équipements de référence', async () => {
      const isDeviceVersion = inferDesignTarget(rig) !== 'reference' || !!rig.adaptation;
      const context = isDeviceVersion ? { ...adaptationDraft(await persistCurrentRig()), adaptation: undefined } : rig;
      return client.generate(idea, ideaKind, context, 'reference');
    }, value => { loadRig(value, true); setExportOpen(false); setNotice('Conception générique prête : équipements réels, intentions et réglages. Éditez-la, puis adaptez une copie à votre appareil.'); });
  }
  function adaptForDevice(destination: Target) {
    if (destination === 'tone3000' && !rig.toneNative) { setError('Associez d’abord un .t3kpreset source au rig.'); return; }
    invalidateHeadRushPreview();
    void run(`Adaptation d’une copie pour ${TARGET_LABELS[destination]}`, async () => {
      const original = await persistCurrentRig();
      const description = `Adapter cette conception pour ${TARGET_LABELS[destination]} en conservant son intention musicale et les ressources compatibles. ${idea || original.description || original.name}`;
      const adapted = await client.generate(description, original.kind, adaptationDraft(original, destination), destination);
      return client.saveRig(adapted);
    }, value => {
      setData(previous => previous ? { ...previous, rigs: [value, ...previous.rigs.filter(item => item.id !== value.id)] } : previous);
      loadRig(value); setTarget(destination); setTargetName(destination === 'headrush' ? headrushRigName(value.name) : value.name); setTargetSlot(''); setExportOpen(false);
      setNotice(`Copie adaptée pour ${TARGET_LABELS[destination]} enregistrée. La conception d’origine reste dans la bibliothèque. Vérifiez ses réglages, puis créez le fichier d’export à l’étape 3.`);
    });
  }
  function duplicate() { const value = { ...structuredClone(rig), id: crypto.randomUUID(), name: `${rig.name} — copie`, revision: 0, createdAt: new Date().toISOString() }; guard(() => loadRig(value, true)); }
  function deleteRig(value: Rig) {
    setConfirm({ title: 'Supprimer ce rig ?', text: `« ${value.name} » sera retiré de la bibliothèque.`, action: () => void run('Suppression', () => client.deleteRig(value.id), () => {
      setData(previous => previous ? { ...previous, rigs: previous.rigs.filter(item => item.id !== value.id) } : previous);
      if (rig.id === value.id) loadRig(newRig()); setNotice('Rig supprimé.');
    }) });
  }
  function saveResource() {
    if (!resourceEdit) return;
    void run('Enregistrement de la ressource', () => client.saveResource(resourceEdit), value => {
      setData(previous => previous ? { ...previous, resources: [value, ...previous.resources.filter(item => item.id !== value.id)] } : previous);
      setResourceEdit(null); setNotice('Ressource et emplacements enregistrés.');
    });
  }
  function retainResource(value: ToneResource) {
    setData(previous => previous ? { ...previous, resources: previous.resources.some(item => item.id === value.id)
      ? previous.resources.map(item => item.id === value.id ? value : item) : [value, ...previous.resources] } : previous);
  }
  function setResourcesAI(resources: ToneResource[], enabled: boolean) {
    const changed = resources.filter(resource => resourceIsAIEnabled(resource) !== enabled);
    if (!changed.length) return;
    void run('Enregistrement des choix de conception IA', async () => {
      let saved = 0;
      for (const resource of changed) {
        try { retainResource(await client.saveResource({ ...resource, aiEnabled: enabled })); saved++; }
        catch (cause) { throw new Error(`${saved} fiche(s) enregistrée(s) sur ${changed.length}. ${message(cause)} Rechargez la bibliothèque avant de reprendre.`); }
      }
      return saved;
    }, count => setNotice(`${count} fiche(s) ${enabled ? 'retenue(s)' : 'écartée(s)'} pour la conception IA. Les installations restent inchangées.`));
  }
  function importLocalResources() {
    void run('Import des fichiers NAM / WAV', async () => {
      const result = await client.importLocalResources();
      if (result) setData(await client.bootstrap());
      return result;
    }, result => { if (result) setNotice(`${result.count} fichier(s) ajouté(s) à la bibliothèque locale. Précisez leur rôle puis confirmez séparément leur installation dans les appareils.`); });
  }
  function exportResourceFile(resource: ToneResource) {
    void run('Copie du fichier local', () => client.exportResourceFile(resource.id), result => setNotice(`${result.message}${result.path ? ` · ${result.path}` : ''}`));
  }
  function closeResourceEditor() {
    if (confirm) return;
    if (resourceDirty) {
      setConfirm({
        title: 'Modifications de ressource non enregistrées',
        text: 'Fermer cette fiche abandonnera les modifications de description et d’emplacements. La version enregistrée restera dans la bibliothèque.',
        action: () => setResourceEdit(null),
      });
    } else setResourceEdit(null);
  }
  const filteredRigs = (data?.rigs ?? []).filter(value => rigMatchesQuery(value, data?.resources ?? [], query));
  const scopedEquipment = equipment.filter(item => (!item.id.startsWith('valeton:') || isValetonUsableEquipment(item)) && (catalogScope === 'all' || (catalogScope === 'native' ? item.id.startsWith('valeton:') : catalogScope === 'headrush' ? item.id.startsWith('headrush:') : catalogScope === 'tone3000' ? item.id.startsWith('tone3000:') : !/^(valeton|headrush|tone3000):/.test(item.id))));
  const filteredGear = scopedEquipment.filter(item => (category === 'Tous' || item.category === category) && `${item.name} ${item.manufacturer} ${item.description}`.toLocaleLowerCase().includes(gearQuery.toLocaleLowerCase()));

  function GearBrowser({ modal = false }: { modal?: boolean }) {
    return <div className={modal ? 'catalog-browser' : 'page-content'}>
      {!modal && <div className="page-heading"><div><span className="eyebrow">LA PALETTE SONORE</span><h1>Équipements de référence</h1><p>Des circuits, des amplis et des textures pour construire votre son.</p></div><span className="count-tag">{equipment.length} références</span></div>}
      <div className="catalog-tools"><label className="search"><Icon name="search"/><input aria-label="Chercher un équipement" placeholder="Rechercher une pédale, un ampli, une marque…" value={gearQuery} onChange={event => setGearQuery(event.target.value)}/></label><select aria-label="Catalogue cible" value={catalogScope} onChange={event => { setCatalogScope(event.target.value); setCategory('Tous'); }}><option value="references">Références musicales</option><option value="native">Modèles natifs GP-150</option><option value="headrush">Modèles natifs HeadRush</option><option value="tone3000">Contrôles natifs TONE3000</option><option value="all">Tous les modèles</option></select><select aria-label="Catégorie" value={category} onChange={event => setCategory(event.target.value)}>{['Tous', ...new Set(scopedEquipment.map(item => item.category))].map(item => <option key={item}>{item}</option>)}</select></div>
      <p className="muted small-text">Dessins schématiques originaux. Références musicales : une équivalence avec un modèle d’appareil doit être vérifiée.</p>
      <div className="gear-grid">{filteredGear.map(item => <article className="gear-card" key={item.id}>
        <div className="gear-visual" style={{ '--gear-color': gearColor(item) } as React.CSSProperties}><PedalArt equipment={item}/><span>{item.category}</span></div>
        <div className="gear-info"><span className="eyebrow">{item.manufacturer}</span><h3>{item.name}</h3><p>{item.description}</p><button className="secondary" disabled={!!busy || toneFixedChain} onClick={() => item.id.startsWith('tone3000:') ? importTonePreset() : addEquipment(item)}><Icon name="plus" size={15}/>{item.id.startsWith('tone3000:') ? 'Importer un preset pour éditer' : 'Ajouter au rig'}</button></div>
      </article>)}</div>
      {!filteredGear.length && <div className="empty-state"><Icon name="search" size={30}/><h3>Aucune référence trouvée</h3><p>Essayez une autre marque ou catégorie.</p></div>}
    </div>;
  }

  if (!data) return <main className="startup"><div className="brand-symbol"><Icon name="sliders" size={32}/></div><h1>Rig<span>Studio</span></h1><p>Votre atelier de création sonore.</p>{busy ? <div className="loading"><span className="spinner"/>{busy}</div> : <><p className="error-panel">{error}</p><button className="primary" onClick={() => void load()}><Icon name="refresh"/>Réessayer</button><button className="text-button" onClick={() => { client.enableDemo(); void load(); }}>Explorer une démonstration locale</button><p className="muted small-text">Démonstration : données dans ce navigateur uniquement, sans IA ni export vers les appareils.</p></>}</main>;

  return <fieldset className="app-controls" disabled={!!busy}><div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={event => { event.preventDefault(); setView('rigs'); }}><span className="brand-symbol"><Icon name="sliders" size={23}/></span><span>Rig<span className="brand-light">Studio</span><small>YOUR SOUND, DESIGNED.</small></span></a>
      <button className="primary new-rig" disabled={!!busy} onClick={() => guard(() => { loadRig(newRig()); setDirty(true); })}><Icon name="plus"/>Nouveau rig</button>
      <span className="nav-label">ATELIER</span>
      <nav aria-label="Navigation principale">{([['rigs', 'grid', 'Mes rigs'], ['equipment', 'sliders', 'Équipements'], ['resources', 'layers', 'NAM & IR'], ['devices', 'device', 'Mes appareils']] as const).map(([id, icon, label]) => <button key={id} className={view === id ? 'active' : ''} onClick={() => setView(id)}><Icon name={icon}/><span>{label}</span>{id === 'rigs' && <span className="nav-count">{data.rigs.length}</span>}{id === 'resources' && !!data.resources.length && <span className="nav-count">{data.resources.length}</span>}</button>)}</nav>
      <div className="sidebar-divider"/>
      <div className="library-label"><span className="nav-label">BIBLIOTHÈQUE</span><button className="icon-button" title="Actualiser la bibliothèque" aria-label="Actualiser la bibliothèque" disabled={!!busy} onClick={() => void load()}><Icon name="refresh" size={14}/></button></div>
      <label className="search compact"><Icon name="search" size={15}/><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Retrouver un rig…" aria-label="Chercher dans mes rigs"/></label>
      <div className="rig-list">{filteredRigs.map(value => <button className={`rig-list-item ${value.id === rig.id ? 'selected' : ''}`} key={value.id} onClick={() => guard(() => loadRig(value))}><span className="mini-wave"><Icon name={value.adaptation ? 'device' : 'music'} size={15}/></span><span><strong>{value.name}</strong><small>{value.adaptation ? `${TARGET_LABELS[value.adaptation.target]} · depuis ${value.adaptation.sourceName}` : inferDesignTarget(value) === 'reference' ? 'Conception générique' : 'Preset importé'} · {value.blocks.length} blocs</small></span></button>)}{!filteredRigs.length && <p className="sidebar-empty">{query ? 'Aucun rig trouvé.' : 'Vos créations apparaîtront ici.'}</p>}</div>
      <div className="sidebar-bottom"><span className="status-dot"/><div><strong>{client.isDemo() ? 'Démonstration navigateur' : 'Bibliothèque locale'}</strong><small>{client.isDemo() ? 'Stockage navigateur uniquement' : 'Rigs et ressources sur cet ordinateur'}</small></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div><span className="breadcrumb">Votre atelier</span><span className="slash">/</span><strong>{({ rigs: 'Conception de rig', equipment: 'Équipements', resources: 'NAM & IR', devices: 'Appareils' })[view]}</strong></div><span className={`ai-status ${data.ai.configured ? 'ready' : ''}`}><Icon name="spark" size={14}/>{data.ai.configured ? `IA · ${data.ai.provider}` : 'IA non configurée'}</span></header>
      {client.isDemo() && <div className="demo-banner">Mode démonstration explicite · aucune synchronisation avec la base de l’application.</div>}
      {(error || notice || busy) && <div className={`notification ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}>{busy ? <><span className="spinner"/>{busy}…</> : <><Icon name={error ? 'close' : 'check'} size={17}/><span>{error || notice}</span><button className="icon-button" aria-label="Fermer le message" onClick={() => { setError(''); setNotice(''); }}><Icon name="close" size={14}/></button></>}</div>}
      {view === 'rigs' && <div className="editor-page">
        <label className="mobile-library field">Ouvrir un rig enregistré<select value={data.rigs.some(value => value.id === rig.id) ? rig.id : ''} onChange={event => { const value = data.rigs.find(item => item.id === event.target.value); if (value) guard(() => loadRig(value)); }}><option value="">Sélectionner dans la bibliothèque…</option>{data.rigs.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
        <div className="page-heading"><div><span className="eyebrow">UNE CONCEPTION, PLUSIEURS VERSIONS POUR JOUER</span><h1>Façonnez votre son<span className="accent">.</span></h1><p>Concevez librement. Adaptez une copie. Choisissez le fichier à créer.</p></div><button className="secondary" onClick={importRig} disabled={!!busy}><Icon name="download"/>Importer un rig / preset</button></div>
        <nav className="workflow-path" aria-label="Étapes de création"><a href="#rig-conception"><b>1</b><span>Concevoir<small>Son et équipements réels</small></span></a><a href="#rig-adaptation"><b>2</b><span>Adapter<small>Une copie par appareil</small></span></a><a href="#rig-export"><b>3</b><span>Exporter<small>Nom, format et emplacement</small></span></a></nav>
        <section id="rig-conception" className="idea-panel" aria-label="Conception générique par intelligence artificielle"><div className="idea-heading"><span className="spark-box"><Icon name="spark"/></span><div><h2>1. Concevoir le son</h2><p>Équipements du monde réel, chaîne d’effets et réglages. Aucun appareil imposé.</p></div><span className="small-tag">CONCEPTION GÉNÉRIQUE</span></div>
          <div className="idea-controls"><div className="segmented" aria-label="Type de demande">{([['sound', 'Un son'], ['genre', 'Un genre'], ['song', 'Une chanson']] as const).map(([kind, label]) => <button key={kind} className={ideaKind === kind ? 'active' : ''} onClick={() => setIdeaKind(kind)}>{label}</button>)}</div></div>
          <label className="sr-only" htmlFor="sound-description">Description du son à créer</label><textarea id="sound-description" value={idea} onChange={event => setIdea(event.target.value)} placeholder={ideaKind === 'song' ? 'Titre et artiste, partie du morceau, guitare utilisée…' : ideaKind === 'genre' ? 'Un blues texan expressif, un post-rock aérien, un funk sec…' : 'Un son clair chaud et ample, un léger chorus, des répétitions discrètes. Guitare avec simples bobinages…'} rows={3}/>
          <div className="idea-footer"><span><span className="tiny-dot"/>{inferDesignTarget(rig) !== 'reference' || rig.adaptation ? 'La version appareil ouverte sera conservée ; une nouvelle conception sera créée.' : rig.blocks.length ? 'Affiner la conception générique ouverte' : 'L’IA propose une conception musicale indépendante des appareils'}</span><button className="primary" onClick={generate} disabled={!!busy || !data.ai.configured || !idea.trim()}><Icon name="spark"/>Concevoir le son<Icon name="arrow" size={16}/></button></div>
          {!data.ai.configured && <p className="small-text muted">La génération utilise la configuration IA locale du Studio lorsqu’elle est disponible.</p>}
        </section>
        <section className="rig-workbench" aria-label="Éditeur de rig"><div className="rig-heading"><div className="rig-title"><label className="sr-only" htmlFor="rig-name">Nom du rig</label><input id="rig-name" value={rig.name} onChange={event => updateRig({ name: event.target.value })} maxLength={120}/><span className={`save-indicator ${dirty ? 'dirty' : ''}`}>{dirty ? 'Modifications non enregistrées' : rig.revision ? `Enregistré · r${rig.revision}` : 'Brouillon'}</span></div><div className="toolbar"><button className="icon-button" title="Dupliquer le rig" aria-label="Dupliquer le rig" onClick={duplicate} disabled={!!busy}><Icon name="copy"/></button><button className="secondary" disabled={!!busy} onClick={() => openExport()}><Icon name="download"/>Exporter</button><button className="primary" onClick={save} disabled={!!busy || (!dirty && !!rig.revision)}><Icon name="save"/>Enregistrer</button></div></div>
          <div className="chain-heading"><span className="eyebrow">{rig.adaptation ? `VERSION ${TARGET_LABELS[rig.adaptation.target].toUpperCase()}` : inferDesignTarget(rig) === 'reference' ? 'CONCEPTION GÉNÉRIQUE' : 'PRESET IMPORTÉ'} · CHAÎNE DU SIGNAL</span><span>{rig.blocks.length} blocs · {rig.blocks.filter(block => block.enabled).length} actifs</span></div>
          {rig.adaptation && <div className="adaptation-origin"><Icon name="copy" size={16}/><span>Adaptation de <strong>{rig.adaptation.sourceName}</strong> · version {rig.adaptation.sourceRevision}. La conception d’origine est conservée.</span>{data.rigs.some(value => value.id === rig.adaptation!.sourceRigId) && <button className="text-button" onClick={() => { const original = data.rigs.find(value => value.id === rig.adaptation!.sourceRigId); if (original) guard(() => loadRig(original)); }}>Ouvrir l’original<Icon name="arrow" size={14}/></button>}</div>}
          <div className="signal-chain"><span className="signal-end"><span className="jack-dot"/>IN</span>{rig.blocks.map((block, index) => { const gear = equipment.find(item => item.id === block.equipmentId); return <div className="chain-piece" key={block.id}><button className={`block-card ${activeBlock === block.id ? 'selected' : ''} ${block.enabled ? '' : 'bypassed'}`} onClick={() => setActiveBlock(block.id)} style={{ '--gear-color': gearColor(gear) } as React.CSSProperties}><div className="block-top"><span>{String(index + 1).padStart(2, '0')}</span><span className={`led ${block.enabled ? 'on' : ''}`}/></div><PedalArt equipment={gear} small/><strong>{block.name}</strong><small>{gear?.category ?? 'Modèle importé'}</small></button><span className="connector"/></div>; })}<button className="add-block" disabled={toneFixedChain} onClick={() => setCatalogOpen(true)}><Icon name="plus" size={26}/><span>Ajouter un effet</span></button><span className="signal-end">OUT<span className="jack-dot"/></span></div>
          {toneFixedChain && <p className="info-panel">TONE3000 : chaîne et captures du preset source conservées. Réglages disponibles et bypass éditables ; créez une nouvelle source dans le plugin pour changer les blocs ou le routage.</p>}
          {!rig.blocks.length && <div className="chain-hint">Votre chaîne commence ici. Ajoutez un équipement ou laissez l’IA proposer un rig.</div>}
          <div className="workbench-detail"><section className="block-settings">{selectedBlock ? <>
            <div className="section-heading"><div><span className="eyebrow">{selectedEquipment?.manufacturer ?? 'PARAMÈTRES IMPORTÉS'}</span><h2>{selectedBlock.name}</h2></div><div className="toolbar"><label className="toggle-label"><input type="checkbox" checked={selectedBlock.enabled} disabled={selectedBlock.equipmentId === 'tone3000:master' || (!selectedBlock.enabled && selectedBlock.equipmentId.startsWith('valeton:') && !isValetonUsableEquipment(selectedEquipment))} onChange={event => updateBlock(selectedBlock.id, { enabled: event.target.checked })}/><span className="toggle"/>{selectedBlock.enabled ? 'Actif' : 'Bypass'}</label><button className="icon-button" disabled={toneFixedChain || rig.blocks[0]?.id === selectedBlock.id} title="Déplacer avant" aria-label="Déplacer avant" onClick={() => moveBlock(selectedBlock.id, -1)}><Icon name="up"/></button><button className="icon-button" disabled={toneFixedChain || rig.blocks.at(-1)?.id === selectedBlock.id} title="Déplacer après" aria-label="Déplacer après" onClick={() => moveBlock(selectedBlock.id, 1)}><Icon name="down"/></button><button className="icon-button danger" disabled={toneFixedChain} title="Retirer le bloc" aria-label="Retirer le bloc" onClick={() => removeBlock(selectedBlock.id)}><Icon name="trash"/></button></div></div>
            <p className="muted small-text">{selectedEquipment?.description ?? 'Les paramètres natifs sont conservés avec le rig.'}</p>
            {selectedBlock.equipmentId.startsWith('valeton:') && <label className="field resource-select">Modèle natif de ce bloc<select value={selectedBlock.equipmentId} onChange={event => {
              const replacement = equipment.find(item => item.id === event.target.value);
              if (replacement && isValetonUsableEquipment(replacement)) updateBlock(selectedBlock.id, { equipmentId: replacement.id, name: replacement.name, settings: makeBlock(replacement).settings, resourceId: undefined });
            }}>{!isValetonUsableEquipment(selectedEquipment) && <option value={selectedBlock.equipmentId} disabled>{selectedEquipment?.valetonModel?.kind.toLowerCase() === 'none' ? 'Emplacement vide (None)' : 'Modèle source non qualifié'} · choisir un modèle</option>}{equipment.filter(item => item.id.startsWith(`valeton:${selectedBlock.equipmentId.split(':')[1]}:`) && isValetonUsableEquipment(item)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><small>Le modèle choisi doit être présent dans le PRST source ou dans les presets de la banque.</small></label>}
            <div className="parameter-grid">{(selectedEquipment?.parameters ?? Object.entries(selectedBlock.settings).map(([key, value]): Parameter => ({ key, label: key, default: value }))).filter(parameter => !selectedBlock.equipmentId.startsWith('tone3000:') || Object.hasOwn(selectedBlock.settings, parameter.key)).map(parameter => {
              if (/^(valeton|headrush|tone3000):/.test(selectedBlock.equipmentId) && !Object.hasOwn(selectedBlock.settings, parameter.key)) {
                return <div className="parameter native-omitted" key={parameter.key}><span>{parameter.label}</span><small>{selectedBlock.equipmentId.startsWith('valeton:') ? 'Valeur native conservée · lecture non qualifiée' : 'Valeur non renseignée · conservée par l’appareil'}</small>{selectedBlock.equipmentId.startsWith('headrush:') && <button className="text-button" onClick={() => updateBlock(selectedBlock.id, { settings: { ...selectedBlock.settings, [parameter.key]: parameter.default } })}>Définir explicitement : {String(parameter.default)} {parameter.unit}</button>}</div>;
              }
              return <ParameterInput key={parameter.key} parameter={parameter} value={selectedBlock.settings[parameter.key] ?? parameter.default} onChange={value => updateBlock(selectedBlock.id, { settings: { ...selectedBlock.settings, [parameter.key]: value } })}/>;
            })}</div>
            {(blockResourceKind || selectedBlock.resourceId) && <section className="block-resource-picker" aria-label="Choix du fichier NAM ou IR">
              <label className="field resource-select">{toneFixedChain ? 'Capture du preset source' : `Fichier ${blockResourceKind?.toUpperCase() ?? 'associé'} compatible`}
                {!toneFixedChain && <input type="search" aria-label="Rechercher un fichier compatible" value={blockResourceQuery} onChange={event => setBlockResourceQuery(event.target.value)} placeholder="Rechercher un nom, un rôle, un slot…"/>}
                <select disabled={toneFixedChain} value={selectedBlock.resourceId ?? ''} onChange={event => updateBlock(selectedBlock.id, { resourceId: event.target.value || undefined })}>
                  <option value="">{toneFixedChain ? 'Capture embarquée dans le preset source' : 'Aucune ressource externe'}</option>
                  {selectedBlock.resourceId && !visibleBlockResources.some(resource => resource.id === selectedBlock.resourceId) && <option value={selectedBlock.resourceId} disabled>{currentBlockResource?.name ?? 'Ressource absente'} · {compatibleBlockResources.some(resource => resource.id === selectedBlock.resourceId) ? 'hors filtre actuel' : 'affectation à vérifier'}</option>}
                  {visibleBlockResources.map(resource => <option key={resource.id} value={resource.id}>{resource.name} · {RESOURCE_ROLE_LABELS[resourceRole(resource)]}{resourceIsAIEnabled(resource) ? '' : ' · choix manuel uniquement'}</option>)}
                </select>
              </label>
              {!toneFixedChain && <p className="small-text muted">{selectedEquipment?.id.startsWith('headrush:') || selectedEquipment?.id.startsWith('valeton:') ? 'Seulement les fichiers compatibles dont vous avez confirmé l’installation sur cet appareil.' : 'Choix manuel dans le catalogue : une installation devra être confirmée lors de l’adaptation pour un appareil.'} Le choix IA reste indépendant.</p>}
              {currentBlockResource && <p className="small-text muted">{RESOURCE_ROLE_LABELS[resourceRole(currentBlockResource)]}{resourceRole(currentBlockResource) === 'amp_cab' ? ' : la capture contient déjà le baffle ; aucun second baffle ou IR actif.' : resourceRole(currentBlockResource) === 'unknown' ? ' : précisez la nature sonore dans la fiche avant une nouvelle sélection IA.' : ''}</p>}
              {!toneFixedChain && <button className="text-button" onClick={() => setView('resources')}>Gérer les fichiers et leurs installations<Icon name="arrow" size={14}/></button>}
            </section>}
          </> : <div className="settings-empty"><Icon name="sliders" size={28}/><h3>Chaque détail compte</h3><p>Sélectionnez un bloc pour régler ses paramètres, le déplacer ou lui associer un NAM / IR.</p></div>}</section>
          <aside className="rig-notes"><div className="section-heading"><h3>Intentions & notes</h3><Icon name="music" size={17}/></div><label className="field">Description<textarea rows={3} value={rig.description} onChange={event => updateRig({ description: event.target.value })} placeholder="Caractère, dynamique, guitare, contexte…"/></label><label className="field">Étiquettes<input value={rig.tags.join(', ')} onChange={event => updateRig({ tags: event.target.value.split(',').map(tag => tag.trim()) })} onBlur={() => updateRig({ tags: rig.tags.filter(Boolean) })} placeholder="Blues, lead, Stratocaster"/></label><label className="field">Notes de jeu & de réglage<textarea rows={4} value={rig.notes} onChange={event => updateRig({ notes: event.target.value })} placeholder="Attaque, volume guitare, points à vérifier à l’écoute…"/></label>{rig.native && <p className="native-badge"><Icon name="device" size={15}/>Source PRST GP-150 · slot {rig.native.slot}</p>}{rig.revision > 0 && <button className="text-button danger" disabled={!!busy} onClick={() => deleteRig(rig)}><Icon name="trash" size={14}/>Supprimer de la bibliothèque</button>}</aside></div>
        </section>
        <section id="rig-adaptation" className="workflow-panel"><div className="section-heading"><div><span className="eyebrow">UNE NOUVELLE VERSION, ORIGINAL CONSERVÉ</span><h2>2. Adapter à votre équipement</h2></div><Icon name="device" size={24}/></div><p>RigStudio enregistre la conception ouverte, puis crée une copie avec les modèles et réglages compatibles. Cette adaptation reste liée à son original dans la bibliothèque.</p>
          <div className="adaptation-actions"><label className="field">Équipement cible<select value={designTarget} onChange={event => setDesignTarget(event.target.value as Target)}>{Object.entries(TARGET_LABELS).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label><button className="primary" disabled={!!busy || !data.ai.configured || !rig.blocks.length || (designTarget === 'tone3000' && !rig.toneNative)} onClick={() => adaptForDevice(designTarget)}><Icon name="spark"/>Créer la copie {TARGET_LABELS[designTarget]}</button></div>
          {!rig.blocks.length && <p className="small-text muted">Commencez par concevoir un son ou ajoutez des équipements à votre rig.</p>}
          {designTarget === 'valeton' && valetonReferencePanel()}{designTarget === 'tone3000' && toneSourceControls()}{designTarget === 'headrush' && <p className="small-text muted">La création de la copie utilise le catalogue HeadRush. La connexion au Core et la confirmation d’envoi interviennent ensuite, séparément.</p>}
        </section>
        <section id="rig-export" className="workflow-panel export-stage"><div><span className="eyebrow">VOTRE VERSION PRÊTE À PARTAGER OU À CHARGER</span><h2>3. Créer le fichier d’export</h2><p>PDF ou JSON pour toute conception. Fichier appareil depuis la version adaptée, avec son nom d’export et, pour le GP-150, le slot de preset choisi de 0 à 199.</p></div><button className="primary" disabled={!!busy || !rig.blocks.length} onClick={() => openExport()}><Icon name="download"/>Choisir l’export</button></section>
        <footer className="editor-foot"><span>Concevoir · Adapter · Exporter</span><span>Les réglages sont un point de départ musical, à ajuster à votre guitare et votre écoute.</span></footer>
      </div>}
      {view === 'equipment' && GearBrowser({})}
      {view === 'resources' && <div className="page-content"><div className="page-heading"><div><span className="eyebrow">VOTRE COLLECTION SONORE</span><h1>Catalogue NAM & IR</h1><p>Retrouvez vos fichiers, choisissez ceux que l’IA peut utiliser, puis indiquez où ils sont installés.</p></div><button className="primary" onClick={importLocalResources}><Icon name="plus"/>Importer des fichiers NAM / WAV</button></div>
        <form className="tone-import" onSubmit={event => { event.preventDefault(); void run('Lecture des métadonnées TONE3000', () => client.importTone(toneUrl), resource => { setData(previous => previous ? { ...previous, resources: [resource, ...previous.resources.filter(item => item.id !== resource.id)] } : previous); setResourceEdit(structuredClone(resource)); setToneUrl(''); }); }}><div className="spark-box"><Icon name="link"/></div><label className="field"><span>Ajouter depuis TONE3000</span><input type="url" required value={toneUrl} onChange={event => setToneUrl(event.target.value)} placeholder="https://www.tone3000.com/tones/soldano-slo100-90311"/></label><button className="primary" disabled={!!busy || !toneUrl.trim()} type="submit"><Icon name="plus"/>Importer la fiche</button></form>
        <div className="resource-principles"><p><strong>Choix IA</strong> Autorise la ressource pour concevoir un son, un genre ou une chanson. Votre préférence sera prise en compte ; ce n’est pas une mesure de qualité sonore.</p><p><strong>Installation confirmée</strong> Vous avez chargé le fichier dans l’appareil et vérifié son slot ou son chemin. Importer une fiche ou un fichier ici ne l’installe pas dans un appareil.</p></div>
        <div className="resource-filters" aria-label="Filtres du catalogue NAM et IR">
          <label className="search"><Icon name="search"/><input type="search" aria-label="Rechercher dans le catalogue NAM et IR" placeholder="Nom, ampli, baffle, créateur, slot, fichier…" value={resourceFilters.query} onChange={event => setResourceFilters({ ...resourceFilters, query: event.target.value })}/></label>
          <label className="field">Type<select value={resourceFilters.kind} onChange={event => setResourceFilters({ ...resourceFilters, kind: event.target.value as ResourceFilters['kind'] })}><option value="all">Tous les types</option><option value="nam">NAM</option><option value="ir">IR / WAV</option><option value="unknown">À vérifier</option></select></label>
          <label className="field">Rôle sonore<select value={resourceFilters.role} onChange={event => setResourceFilters({ ...resourceFilters, role: event.target.value as ResourceFilters['role'] })}><option value="all">Tous les rôles</option>{Object.entries(RESOURCE_ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="field">Appareil<select value={resourceFilters.target} onChange={event => setResourceFilters({ ...resourceFilters, target: event.target.value as ResourceFilters['target'] })}><option value="all">Tous les appareils</option>{Object.entries(TARGET_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="field">Installation<select value={resourceFilters.installation} onChange={event => setResourceFilters({ ...resourceFilters, installation: event.target.value as ResourceFilters['installation'] })}><option value="all">Tous les états</option><option value="confirmed">Confirmée par vous</option><option value="unconfirmed">À vérifier</option><option value="none">Aucun emplacement</option></select></label>
          <label className="field">Choix IA<select value={resourceFilters.ai} onChange={event => setResourceFilters({ ...resourceFilters, ai: event.target.value as ResourceFilters['ai'] })}><option value="all">Tous les choix</option><option value="enabled">Retenu pour l’IA</option><option value="disabled">Écarté de l’IA</option></select></label>
        </div>
        <div className="resource-table-toolbar"><span>{filteredResources.length} / {data.resources.length} fichiers affichés</span><button className="text-button" onClick={() => setResourceFilters({ ...EMPTY_RESOURCE_FILTERS })}>Réinitialiser les filtres</button><div><button className="secondary" disabled={!filteredResources.some(resource => !resourceIsAIEnabled(resource))} onClick={() => setResourcesAI(filteredResources, true)}>Retenir les résultats pour l’IA</button><button className="secondary" disabled={!filteredResources.some(resource => resourceIsAIEnabled(resource))} onClick={() => setResourcesAI(filteredResources, false)}>Écarter les résultats de l’IA</button></div></div>
        <div className="resource-table-scroll"><table className="resource-table"><thead><tr><th scope="col">Fichier / référence</th><th scope="col">Type & rôle</th><th scope="col">Utiliser pour conception IA</th><th scope="col">Installations déclarées</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead><tbody>{filteredResources.map(resource => <tr key={resource.id} data-resource-id={resource.id}>
          <td><button className="resource-title" onClick={() => setResourceEdit(structuredClone(resource))}>{resource.name}</button><small>{resource.localFile ? resource.localFile.fileName : resource.creator || (resource.url ? 'Fiche TONE3000' : 'Inventaire enregistré')}</small><span className="resource-origin">{resource.localFile ? 'Fichier conservé localement' : resource.url ? 'Lien TONE3000 · téléchargement manuel' : 'Référence sans fichier local'}</span></td>
          <td><span className={`resource-type ${resource.kind}`}>{resource.kind === 'unknown' ? 'À VÉRIFIER' : resource.kind.toUpperCase()}</span><small className={resourceRole(resource) === 'unknown' ? 'needs-review' : ''}>{RESOURCE_ROLE_LABELS[resourceRole(resource)]}</small></td>
          <td><label className="checkbox-line resource-ai"><input type="checkbox" checked={resourceIsAIEnabled(resource)} aria-label={`Utiliser ${resource.name} pour conception IA`} onChange={event => setResourcesAI([resource], event.target.checked)}/><span>{resourceIsAIEnabled(resource) ? 'Retenu pour l’IA' : 'Écarté de l’IA'}</span></label>{resourceIsAIEnabled(resource) && resourceRole(resource) === 'unknown' && <small className="needs-review">Rôle à préciser avant sélection IA</small>}{resourceRoleIssue(resource) && <small className="needs-review">{resourceRoleIssue(resource)}</small>}</td>
          <td><div className="resource-installations">{resource.bindings.map(binding => <button key={binding.target} className={binding.confirmed ? 'confirmed' : 'unconfirmed'} onClick={() => setResourceEdit(structuredClone(resource))}><strong>{binding.confirmed ? '✓ Confirmée' : 'À vérifier'} · {TARGET_LABELS[binding.target]}</strong><span>{bindingLocation(binding)}</span></button>)}{!resource.bindings.length && <span className="muted small-text">Aucun emplacement déclaré</span>}</div></td>
          <td><button className="secondary" onClick={() => setResourceEdit(structuredClone(resource))}><Icon name="sliders" size={15}/>Fiche</button></td>
        </tr>)}</tbody></table></div>
        {!filteredResources.length && <div className="empty-state"><Icon name="layers" size={38}/><h2>{data.resources.length ? 'Aucun fichier dans ces filtres' : 'Votre collection commence ici'}</h2><p>{data.resources.length ? 'Modifiez la recherche ou réinitialisez les filtres.' : 'Importez des fichiers NAM / WAV, collez une URL TONE3000 ou reprenez un inventaire existant.'}</p></div>}
        <details className="advanced-sources legacy-import"><summary>Reprendre un ancien inventaire Studio</summary><p className="muted small-text">Importe les fiches et emplacements déclarés. Vérifiez séparément leur installation sur vos appareils.</p><button className="secondary" disabled={!!busy} onClick={importLegacyResources}><Icon name="download" size={15}/>Importer un inventaire Studio</button></details>
      </div>}
      {view === 'devices' && <div className="page-content"><div className="page-heading"><div><span className="eyebrow">UNE CONCEPTION, PLUSIEURS DESTINATIONS</span><h1>Mes appareils</h1><p>Chaque cible garde ses possibilités de lecture, d’export et de transfert.</p></div><button className="secondary" disabled={!!busy || connectionDirty} onClick={testConnection}><Icon name="refresh"/>Actualiser</button></div>
        <section className="connection-panel" aria-label="Connexion directe HeadRush">
          <div className="connection-heading"><span className="spark-box"><Icon name="device"/></span><div><h2>Connexion directe au HeadRush Core</h2><p>RigStudio communique avec le Core sur votre réseau local.</p></div><span className={`connection-mode ${data.headrushConnection?.allowWrite ? 'writable' : ''}`}>{data.headrushConnection?.allowWrite ? 'Écriture autorisée' : 'Lecture seule'}</span></div>
          <div className="connection-fields"><label className="field">Adresse du Core<input aria-label="Adresse du HeadRush Core" value={connection.host} onChange={event => updateConnection({ host: event.target.value })} placeholder="192.168.1.36" maxLength={259} spellCheck={false} autoCapitalize="none" autoCorrect="off"/><small>Adresse IPv4 ou nom réseau, port facultatif. Sans http://, chemin ni adresse IPv6.</small></label><div className="connection-permission"><label className="checkbox-line"><input type="checkbox" checked={connection.allowWrite} disabled={client.isDemo()} onChange={event => updateConnection({ allowWrite: event.target.checked })}/><span>Autoriser RigStudio à écrire sur ce Core</span></label><p>Chaque création ou mise à jour demande ensuite un aperçu et une confirmation. Enregistrer ce réglage ne modifie aucun rig sur l’appareil.</p></div></div>
          <div className="connection-actions"><span>{connectionDirty ? 'Connexion modifiée · à enregistrer' : `Connexion enregistrée · révision ${connection.revision}`}</span>{connectionDirty && <button className="text-button" disabled={!!busy} onClick={() => { invalidateHeadRushPreview(); setConnectionDraft(null); }}>Annuler les modifications</button>}<button className="secondary" disabled={!!busy || connectionDirty || !data.headrushConnection?.host || client.isDemo()} onClick={testConnection}><Icon name="refresh" size={15}/>Tester en lecture seule</button><button className="primary" disabled={!!busy || !connectionDirty || !connection.host.trim() || client.isDemo()} onClick={saveConnection}><Icon name="save" size={15}/>Enregistrer la connexion</button></div>
          {data.capabilities.some(value => value.id === 'headrush' && value.recoveryRequired) && <section className="connection-recovery"><h3>Résultat du précédent envoi à vérifier</h3><p>Un envoi interrompu peut avoir modifié le Core. Vérifiez le résultat sur l’appareil avant de lever le blocage. RigStudio conserve la trace de cet incident.</p><button className="secondary" disabled={!!busy || connectionDirty || client.isDemo()} onClick={acknowledgeHeadRush}>Vérifier le Core et lever le blocage</button></section>}
        </section>
        <div className="device-grid">{(['tone3000', 'headrush', 'valeton'] as Target[]).map(id => {
          const capability = data.capabilities.find(item => item.id === id);
          const files = deviceResources(data.resources, id);
          const fileList = (entries: typeof files.confirmed) => <ul className="device-file-list">{entries.map(({ resource, binding }) => <li key={resource.id}><button onClick={() => setResourceEdit(structuredClone(resource))}><strong>{resource.name}</strong><span>{resource.kind.toUpperCase()} · {RESOURCE_ROLE_LABELS[resourceRole(resource)]}</span><small>{bindingLocation(binding)}</small><small>{resourceIsAIEnabled(resource) ? 'Retenu pour l’IA' : 'Écarté de l’IA'}</small></button></li>)}</ul>;
          return <article className="device-card" key={id} data-device-id={id}>
            <div className="device-illustration"><Icon name={id === 'tone3000' ? 'sliders' : 'device'} size={66}/><span>{id === 'tone3000' ? 'PLUGIN' : id === 'headrush' ? 'CORE' : 'GP-150'}</span></div>
            <span className="eyebrow">{capability?.status ?? 'Non vérifié'}</span><h2>{TARGET_LABELS[id]}</h2><p>{capability?.detail ?? 'Disponibilité à vérifier sur cet ordinateur.'}</p>
            <div className="capabilities"><span>Lecture <b>{capability?.read ? 'Disponible' : 'Non disponible'}</b></span><span>Export fichier <b>{capability?.export ? 'Disponible' : 'Non disponible'}</b></span><span>Écriture directe <b>{capability?.write ? 'Disponible' : 'Non disponible'}</b></span></div>
            <button className="secondary" onClick={() => openExport(id)}>Préparer le rig ouvert<Icon name="arrow" size={16}/></button>{id === 'tone3000' && <button className="secondary" onClick={importTonePreset}><Icon name="download" size={15}/>Importer un preset .t3kpreset</button>}
            {id === 'valeton' && valetonReferencePanel()}
            <section className="device-files"><h3>Installations confirmées <span>{files.confirmed.length}</span></h3><p>Déclarées et confirmées par vous. La connexion ne détecte pas automatiquement ces fichiers.</p>{files.confirmed.length ? fileList(files.confirmed) : <p className="muted">Aucun fichier confirmé pour cet appareil.</p>}
              <details><summary>À vérifier · {files.unconfirmed.length}</summary>{files.unconfirmed.length ? fileList(files.unconfirmed) : <p className="muted">Aucun emplacement en attente.</p>}</details>
              {id === 'tone3000' && <p>Les captures d’un preset source restent intégrées au preset. Cette liste documente votre bibliothèque ; leur remplacement automatique n’est pas disponible.</p>}
              <button className="text-button" onClick={() => { setResourceFilters({ ...EMPTY_RESOURCE_FILTERS, target: id }); setView('resources'); }}>Gérer les fichiers de cet appareil<Icon name="arrow" size={14}/></button>
            </section>
          </article>;
        })}</div><p className="muted">Une référence d’équipement décrit un son. Sa conversion nécessite un modèle et des paramètres compatibles avec la cible.</p></div>}
    </main>
    {catalogOpen && <Modal title="Ajouter un équipement" wide onClose={() => setCatalogOpen(false)}>{GearBrowser({ modal: true })}</Modal>}
    {exportOpen && <Modal title="3. Créer le fichier d’export" onClose={() => { invalidateHeadRushPreview(); setExportOpen(false); }}>
      <div className="modal-body">
        <p className="muted">« {rig.name} » · {rig.blocks.length} blocs. L’export utilise les réglages actuellement ouverts{dirty ? ', même non enregistrés' : ''}.</p>
        <div className="export-options">
          <button className="export-choice" disabled={!!busy} onClick={() => { invalidateHeadRushPreview(); void run('Export PDF', () => client.exportPdf(rig), result => { if (result) setNotice(`PDF exporté : ${result.path}`); }); }}><Icon name="download"/><span><strong>Fiche PDF</strong><small>Description, chaîne et tous les réglages</small></span><Icon name="arrow"/></button>
          <button className="export-choice" disabled={!!busy} onClick={() => { invalidateHeadRushPreview(); void run('Export JSON', () => client.exportJson(rig), result => { if (result) setNotice(`Rig exporté : ${result.path}`); }); }}><Icon name="layers"/><span><strong>RigStudio JSON</strong><small>{rig.toneNative ? 'Référence locale · captures exclues du JSON' : 'Fichier éditable et réimportable'}</small></span><Icon name="arrow"/></button>
        </div>
        <div className="divider"/><h3>Fichier pour un appareil</h3>
        <label className="field">Destination<select value={target} onChange={event => { invalidateHeadRushPreview(); setTarget(event.target.value as Target); setTargetSlot(''); if (event.target.value === 'headrush') setTargetName(headrushRigName(rig.name)); else if (target === 'headrush') setTargetName(event.target.value === 'tone3000' ? `${rig.name.slice(0, 110)} - copie` : rig.name); else if (event.target.value === 'tone3000' && targetName === rig.name) setTargetName(`${rig.name.slice(0, 110)} - copie`); }}>{Object.entries(TARGET_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="field">Format de préparation<select value={deviceFormat} onChange={event => { invalidateHeadRushPreview(); setDeviceFormat(event.target.value as 'native' | 'transfer'); }}><option value="native">{target === 'tone3000' ? 'Preset TONE3000 (.t3kpreset)' : 'Fichier natif — modèles compatibles requis'}</option><option value="transfer">{target === 'tone3000' ? 'Fiche PDF de réglages' : 'Fiche de transfert manuel — tous les rigs'}</option></select></label>
        <label className="field">Nom du rig exporté<input value={targetName} onChange={event => { invalidateHeadRushPreview(); setTargetName(event.target.value); }} maxLength={valetonNativeExport ? 8 : 120}/>{valetonNativeExport && <small>1 à 8 caractères sans accent. Le nom du rig dans la bibliothèque reste inchangé.</small>}{target === 'headrush' && <small>Nom sur le Core : <strong>{headrushRigName(targetName)}</strong> · 32 caractères maximum, préfixe #RS inclus. Le titre de la bibliothèque reste inchangé.</small>}</label>
        {valetonNativeExport && <label className="field">Slot de preset GP-150 (0 à 199) · obligatoire<input type="number" required min="0" max="199" step="1" placeholder="Choisir un slot, par exemple 105" value={targetSlot} onChange={event => setTargetSlot(event.target.value)}/><small>Emplacement où enregistrer le nouveau rig lors du chargement du PRST. Ce choix est distinct des références de modèles et des slots NAM / IR.</small></label>}
        {valetonNativeExport && <>{valetonReferencePanel()}{valetonIssue && <div className="source-required"><p>{valetonIssue}</p><button className="secondary full-width" disabled={!!busy} onClick={() => showAdaptation('valeton')}><Icon name="arrow" size={15}/>Étape 2 · adapter au GP-150</button></div>}</>}
        {toneNativeExport && <>{toneIssue && <div className="source-required"><p>{toneIssue}</p><button className="secondary full-width" disabled={!!busy} onClick={() => showAdaptation('tone3000')}><Icon name="arrow" size={15}/>Étape 2 · adapter à TONE3000</button></div>}<p className="small-text muted">Export sous un nouveau nom, sans écraser un preset existant. Le fichier créé contient les captures de la source.</p></>}
        {target === 'tone3000' && deviceFormat === 'transfer' && <p className="info-panel">La fiche PDF décrit les réglages à reporter dans le plugin ; ce document ne s’importe pas comme preset.</p>}
        <p className="info-panel">{data.capabilities.find(item => item.id === target)?.detail ?? 'Un fichier natif est produit lorsque la conversion est établie. Sinon, une fiche de transfert explicite les réglages à reporter.'}</p>
        <button className="primary full-width" disabled={!!busy || !targetName.trim() || (toneNativeExport && !!toneIssue) || (valetonNativeExport && (!!valetonIssue || !validValetonName || selectedPresetSlot === undefined))} onClick={() => {
          invalidateHeadRushPreview();
          if (valetonNativeExport && selectedPresetSlot === undefined) { setError('Choisissez explicitement un slot de preset entre 0 et 199.'); return; }
          void run('Création du fichier d’export', () => client.exportDevice({ ...rig, name: targetName.trim() }, target, { format: deviceFormat, name: targetName.trim(), ...(valetonNativeExport ? { slot: selectedPresetSlot } : {}) }), result => setNotice(`${result.message}${result.path ? ` · ${result.path}` : ''}`));
        }}><Icon name="download"/>{toneNativeExport ? 'Créer le fichier .t3kpreset' : valetonNativeExport ? 'Créer le fichier .prst' : target === 'tone3000' ? 'Exporter la fiche PDF' : 'Créer le fichier'}</button>
        <p className="small-text muted">{toneNativeExport ? 'Placez le fichier directement dans le dossier Presets de TONE3000, puis rouvrez le plugin : Your Presets. Windows : %APPDATA%\\TONE3000\\Presets. Dans le plugin : Settings → Plugin Settings → Presets → Open presets folder. La session ouverte reste intacte.' : 'Cette préparation de fichier ne transfère rien vers l’appareil. Les ressources NAM / IR doivent être installées et leurs emplacements déclarés.'}</p>
        {target === 'headrush' && <section className="headrush-live">
          <div className="divider"/><h3>Envoyer au HeadRush Core</h3>
          {inferDesignTarget(rig) !== 'headrush' && <div className="source-required"><p>Adaptez les équipements de référence au catalogue du Core avant de préparer l’envoi.</p><button className="secondary full-width" disabled={!!busy} onClick={() => showAdaptation('headrush')}><Icon name="arrow" size={15}/>Étape 2 · adapter au HeadRush</button></div>}
          <p className="small-text muted">Connexion directe : {data.headrushConnection?.host || 'adresse à configurer'} · {data.headrushConnection?.allowWrite ? 'écriture autorisée après confirmation' : 'lecture seule'}</p>
          {(!data.headrushConnection?.allowWrite || connectionDirty) && <div className="connection-required"><p>{connectionDirty ? 'Les modifications de connexion doivent être enregistrées avant un nouvel aperçu.' : 'Activez l’autorisation d’écriture dans Mes appareils pour envoyer ce rig au Core.'}</p><button className="text-button" onClick={() => { invalidateHeadRushPreview(); setExportOpen(false); setView('devices'); }}>Configurer la connexion<Icon name="arrow" size={14}/></button></div>}
          <p className="small-text muted">Préparez un aperçu des blocs, des paramètres et des fichiers à utiliser. La création sur l’appareil nécessite ensuite votre confirmation.</p>
          <button className="secondary full-width" disabled={!!busy || !targetName.trim() || connectionDirty || !data.headrushConnection?.host} onClick={prepareHeadRush}><Icon name="device"/>Préparer l’envoi au Core</button>
          {headrushPreview && <div className="headrush-preview">
            <div className="preview-heading"><strong>Aperçu · {headrushOperation(headrushPreview.preview) || 'Opération inconnue'} · {headrushPreviewName(headrushPreview.preview, headrushPreview.rig.name)}</strong><small>Valable jusqu’à {new Date(headrushPreview.expiresAt).toLocaleTimeString('fr-FR')}</small></div>
            {headrushWarnings(headrushPreview.preview).length > 0 && <div className="info-panel" role="status"><strong>À vérifier avant l’envoi</strong><ul>{headrushWarnings(headrushPreview.preview).map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
            <ol>{headrushPreview.rig.blocks.filter(block => !headrushOmittedIds(headrushPreview.preview).has(block.id)).map(block => <li key={block.id}><strong>{block.name}</strong><span>{block.enabled ? 'Actif' : 'Bypass'} · {Object.entries(block.settings).map(([key, value]) => `${key} : ${String(value)}`).join(' · ') || 'Valeurs non renseignées · comportement natif conservé'}</span></li>)}</ol>
            <details className="metadata-details"><summary>Détails de la préparation HeadRush</summary><pre>{JSON.stringify(headrushPreview.preview, null, 2)}</pre></details>
            <label className="checkbox-line hardware-confirmation"><input type="checkbox" checked={headrushConfirmed} disabled={!headrushOperation(headrushPreview.preview) || data.headrushConnection?.allowWrite !== true || connectionDirty} onChange={event => setHeadrushConfirmed(event.target.checked)}/><span>J’autorise cette opération : {headrushOperation(headrushPreview.preview) || 'opération inconnue'} du rig « {headrushPreviewName(headrushPreview.preview, headrushPreview.rig.name)} » sur le HeadRush Core à {data.headrushConnection?.host}, avec les réglages de cet aperçu.</span></label>
            <button className="primary full-width" disabled={!!busy || !headrushConfirmed || !headrushOperation(headrushPreview.preview) || data.headrushConnection?.allowWrite !== true || connectionDirty} onClick={applyHeadRush}><Icon name="device"/>{headrushOperation(headrushPreview.preview) === 'création' ? 'Créer sur le Core' : 'Appliquer sur le Core'}</button>
            <p className="small-text muted">Ce bouton écrit réellement sur l’appareil. Toute modification du rig ou des emplacements nécessite un nouvel aperçu.</p>
          </div>}
        </section>}
        {(error || notice || busy) && <div className={`modal-result ${error ? 'error' : ''}`} role="status">{busy || error || notice}</div>}
      </div>
    </Modal>}
    {resourceEdit && <Modal title="Fiche du fichier & installations" wide onClose={closeResourceEditor}><div className="modal-body resource-editor"><div>
      <span className="eyebrow">{resourceEdit.localFile ? 'FICHIER LOCAL CONSERVÉ' : resourceEdit.url ? 'FICHE TONE3000' : 'INVENTAIRE ENREGISTRÉ'}</span>
      <label className="field">Nom<input value={resourceEdit.name} onChange={event => setResourceEdit({ ...resourceEdit, name: event.target.value })}/></label>
      <div className="resource-kind-role"><label className="field">Type de fichier<select value={resourceEdit.kind} disabled={!!resourceEdit.localFile} onChange={event => setResourceEdit({ ...resourceEdit, kind: event.target.value as ToneResource['kind'], role: 'unknown', bindings: resourceEdit.bindings.map(binding => ({ ...binding, confirmed: false })) })}><option value="unknown">À vérifier</option><option value="nam">Capture NAM</option><option value="ir">IR / WAV</option></select></label>
      <label className="field">Rôle sonore<select value={resourceRole(resourceEdit)} onChange={event => setResourceEdit({ ...resourceEdit, role: event.target.value as ResourceRole })}>{Object.entries(RESOURCE_ROLE_LABELS).map(([value, label]) => <option key={value} value={value} disabled={resourceEdit.kind === 'ir' && value !== 'cab' && value !== 'unknown'}>{label}{resourceEdit.kind === 'ir' && value !== 'cab' && value !== 'unknown' ? ' · incompatible avec IR' : ''}</option>)}</select></label></div>
      {resourceRoleIssue(resourceEdit) && <p className="error-panel">{resourceRoleIssue(resourceEdit)}</p>}
      <p className="small-text muted">{resourceRole(resourceEdit) === 'amp_cab' ? 'La capture contient déjà ampli et baffle. RigStudio évitera un second baffle / IR actif.' : resourceRole(resourceEdit) === 'unknown' ? 'Précisez ampli, baffle ou ampli + baffle pour permettre une nouvelle sélection par l’IA. Aucun rôle n’est déduit du nom ou de l’audio.' : 'Le rôle décrit ce que le fichier contient, indépendamment du format NAM ou WAV.'}</p>
      <label className="checkbox-line resource-ai-choice"><input type="checkbox" checked={resourceIsAIEnabled(resourceEdit)} onChange={event => setResourceEdit({ ...resourceEdit, aiEnabled: event.target.checked })}/><span><strong>Utiliser pour conception IA</strong><small>Votre préférence pour les sons, genres et chansons. L’installation sur chaque appareil se confirme séparément.</small></span></label>
      <label className="field">Description<textarea rows={4} value={resourceEdit.description} onChange={event => setResourceEdit({ ...resourceEdit, description: event.target.value })}/></label>
      <dl className="metadata-list">{resourceEdit.localFile && <><dt>Fichier local</dt><dd>{resourceEdit.localFile.fileName}</dd><dt>Taille</dt><dd>{(resourceEdit.localFile.byteLength / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} Mio</dd></>}<dt>Créateur</dt><dd>{resourceEdit.creator || 'Non renseigné'}</dd><dt>Licence</dt><dd>{resourceEdit.license || 'Non renseignée'}</dd><dt>Ajoutée le</dt><dd>{new Date(resourceEdit.retrievedAt).toLocaleString('fr-FR')}</dd></dl>
      {resourceEdit.localFile && <button className="secondary" onClick={() => exportResourceFile(resourceEdit)}><Icon name="download" size={15}/>Récupérer une copie du fichier</button>}
      {resourceEdit.url && <button className="text-button" onClick={() => void run('Ouverture', () => client.openExternal(resourceEdit.url))}><Icon name="link" size={15}/>Consulter la source TONE3000</button>}
      <details className="metadata-details"><summary>Métadonnées conservées</summary><pre>{JSON.stringify(resourceEdit.metadata, null, 2)}</pre></details>
    </div><div><span className="eyebrow">INSTALLATIONS CONFIRMÉES PAR VOUS</span><p className="small-text muted">Chargez le fichier dans chaque appareil, puis vérifiez le slot ou le chemin exact et cochez sa confirmation. Aucune installation automatique.</p>{(['valeton', 'headrush', 'tone3000'] as Target[]).map(id => {
      const binding = resourceEdit.bindings.find(value => value.target === id);
      const update = (patch: Partial<Binding>) => { const next: Binding = { target: id, confirmed: false, ...binding, ...patch }; setResourceEdit({ ...resourceEdit, bindings: [...resourceEdit.bindings.filter(value => value.target !== id), next] }); };
      return <section className="binding-editor" key={id} data-binding-target={id}><h3><Icon name="device" size={17}/>{TARGET_LABELS[id]}<span className={binding?.confirmed ? 'confirmed-label' : 'needs-review'}>{binding?.confirmed ? 'Confirmée' : 'À vérifier'}</span></h3>
        <div className="binding-fields">{id === 'valeton' && <label className="field">Slot {resourceEdit.kind === 'unknown' ? 'NAM / IR' : resourceEdit.kind.toUpperCase()}<input type="number" min="1" max="20" step="1" value={binding?.slot ?? ''} onChange={event => update({ slot: event.target.value === '' ? undefined : Number(event.target.value), confirmed: false })} placeholder="1 à 20"/></label>}<label className="field">{id === 'headrush' ? 'Chemin dans la bibliothèque HeadRush' : 'Nom exact du fichier'}<input value={binding?.fileName ?? ''} onChange={event => update({ fileName: event.target.value, confirmed: false })} placeholder={id === 'headrush' ? resourceEdit.kind === 'ir' ? 'Impulse Responses/User/MonBaffle.wav' : 'Neural Amp Modeler/User/MonAmpli.nam' : resourceEdit.kind === 'ir' ? 'MonBaffle.wav' : 'MonAmpli.nam'}/></label></div>
        {id === 'valeton' && <p className="binding-help">Slots de fichiers NAM / IR : 1 à 20. Différents du slot de preset 0 à 199.</p>}
        <label className="checkbox-line"><input type="checkbox" checked={binding?.confirmed ?? false} disabled={!binding?.confirmed && !canConfirmBinding(resourceEdit, binding)} onChange={event => update({ confirmed: event.target.checked })}/>Installation confirmée sur cet appareil</label>
        {id === 'headrush' && binding?.fileName && !canConfirmBinding(resourceEdit, binding) && <p className="binding-help">Chemin requis : {resourceEdit.kind === 'ir' ? 'Impulse Responses/…/Nom.wav' : 'Neural Amp Modeler/User/…/Nom.nam ou Neural Amp Modeler/Tone 3000/…/Nom.nam'}, avec des /.</p>}
        {resourceEdit.kind === 'unknown' && <p className="binding-help">Précisez d’abord le type NAM ou IR.</p>}
        {id === 'tone3000' && <p className="binding-help">Information conservée. Les captures du preset source restent inchangées lors de l’export TONE3000.</p>}
        {binding && <button className="text-button danger" onClick={() => setResourceEdit({ ...resourceEdit, bindings: resourceEdit.bindings.filter(value => value.target !== id) })}>Retirer cet emplacement</button>}
      </section>;
    })}</div><div className="resource-save"><p className="small-text muted">Choix IA et installations enregistrés indépendamment, réutilisables pour vos prochains rigs.</p><button className="primary" disabled={!!busy || !resourceEdit.name.trim() || resourceEdit.bindings.some(binding => binding.target === 'valeton' && binding.slot !== undefined && (!Number.isInteger(binding.slot) || binding.slot < 1 || binding.slot > 20))} onClick={saveResource}><Icon name="save"/>Enregistrer la fiche</button>{(error || notice || busy) && <p className={error ? 'error-panel' : 'modal-result'} role="status">{busy || error || notice}</p>}</div></div></Modal>}
    {confirm && <Modal title={confirm.title} onClose={() => setConfirm(null)}><div className="modal-body"><p>{confirm.text}</p><div className="modal-actions"><button className="secondary" onClick={() => setConfirm(null)}>Annuler</button><button className="primary" onClick={() => { const action = confirm.action; setConfirm(null); action(); }}>{confirm.confirmLabel ?? 'Continuer'}</button></div></div></Modal>}
  </div></fieldset>;
}

function message(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause); }
function headrushWarnings(preview: unknown): string[] {
  if (!preview || typeof preview !== 'object' || !('warnings' in preview) || !Array.isArray(preview.warnings)) return [];
  return preview.warnings.filter((value): value is string => typeof value === 'string');
}
function headrushOmittedIds(preview: unknown): Set<string> {
  if (!preview || typeof preview !== 'object' || !('omittedBlocks' in preview) || !Array.isArray(preview.omittedBlocks)) return new Set();
  return new Set(preview.omittedBlocks.flatMap(value => value && typeof value === 'object' && typeof value.id === 'string' ? [value.id] : []));
}
function headrushOperation(preview: unknown): string {
  if (!preview || typeof preview !== 'object' || !('mode' in preview)) return '';
  return ({ create: 'création', update: 'mise à jour', unchanged: 'vérification sans changement', program_change: 'affectation de programme' } as Record<string, string>)[String(preview.mode)] ?? '';
}
function ParameterInput({ parameter, value, onChange }: { parameter: Parameter; value: number | string | boolean; onChange: (value: number | string | boolean) => void }) {
  if (parameter.options) return <label className="parameter"><span>{parameter.label}</span><select value={String(value)} onChange={event => onChange(event.target.value)}>{parameter.options.map(option => <option key={option}>{option}</option>)}</select></label>;
  if (typeof parameter.default === 'boolean') return <label className="parameter"><span>{parameter.label}</span><span className="checkbox-line"><input type="checkbox" checked={Boolean(value)} onChange={event => onChange(event.target.checked)}/>{value ? 'Activé' : 'Désactivé'}</span></label>;
  if (typeof parameter.default === 'number') return <label className="parameter"><span>{parameter.label}<span className="parameter-value"><input aria-label={parameter.label} type="number" min={parameter.min} max={parameter.max} step={parameter.step ?? 'any'} value={Number(value)} onChange={event => { const number = event.target.valueAsNumber; if (Number.isFinite(number)) onChange(Math.max(parameter.min ?? -Infinity, Math.min(parameter.max ?? Infinity, number))); }}/><small>{parameter.unit}</small></span></span>{parameter.min !== undefined && parameter.max !== undefined && <input aria-label={`${parameter.label} curseur`} type="range" min={parameter.min} max={parameter.max} step={parameter.step ?? 0.1} value={Number(value)} onChange={event => onChange(event.target.valueAsNumber)}/>}</label>;
  return <label className="parameter"><span>{parameter.label}</span><input value={String(value)} onChange={event => onChange(event.target.value)}/></label>;
}
