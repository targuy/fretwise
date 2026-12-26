/* creation-localized */
/* labels-localized */
/* dynamic-localized */
/* jsx-localized */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { client } from './client';
import { version as appVersion } from '../package.json';
import { LibraryManager } from './LibraryManager';
import { ValetonBluetoothPanel } from './ValetonBluetoothPanel';
import type { LibrarySelection } from './LibraryManager';
import { REFERENCE_CATALOG } from './catalog';
import { makeBlock, newRig, TARGET_LABELS } from './domain';
import { adaptationDraft, inferDesignTarget, toneExportIssue, valetonExportIssue, withValetonSource, withToneSource, isValetonUsableEquipment, valetonUsableModels, valetonChainSummary, valetonPresetSlot } from './rig-workflow';
import { headrushRigName, headrushPreviewName } from './headrush-name';
import { headrushPreviewRows } from './headrush-preview';
import { catalogueEntries, makeCatalogueBlock } from './headrush-catalogue';
import type { CatalogueEntry } from './headrush-catalogue';
import type { HeadRushFileListing } from './domain';
import { HeadRushFiles } from './HeadRushFiles';
import { t, translateMessage } from './i18n';
import { LanguageMenu } from './LanguageMenu';
import { SettingsPage } from './SettingsPage';
import { Tone3000Search } from './Tone3000Search';
import { NamCalibrationPanel, NamCalibrationFacts } from './NamCalibrationPanel';
import type { NamCalibrationReport } from './nam-calibration-report';
import { ResourceAuditPanel } from './ResourceAuditPanel';
import type { ResourceAuditReport } from './resource-audit-domain';
import { ResourceTargetTransfer } from './ResourceTargetTransfer';
import { ManualAIPanel } from './ManualAIPanel';
import type { ManualPromptStep } from './ManualAIPanel';
import { AIModeSwitch } from './AIModeSwitch';
import type { AIMode } from './AIModeSwitch';
import { AIProgressOverlay } from './AIProgressOverlay';
import { modelOf, providerInfo } from './ai-providers';
import './ai.css';
import { AIUsageLatest, AIUsagePanel } from './AIUsagePanel';
import type { AIUsageAction } from './ai-usage-domain';
import { AdaptationComparison, RigExportSummary, VARIANT_LABELS } from './AdaptationComparison';
import { ChainWorkspace } from './ChainWorkspace';
import { ReaperWorkspace } from './ReaperWorkspace';
import { HardwareOverview } from './HardwareOverview';
import type { HardwarePanel, HardwareSection } from './HardwareOverview';
import { canMoveBlock, moveRigBlock } from './chain-order';
import { GenericArtPicker } from './GenericArtPicker';
import { chainWorkspace } from './chain-workspace';
import { ExportHistoryPanel } from './ExportHistoryPanel';
import { hasDevicePictogram, DevicePictogram } from './DevicePictogram';
import { editableRigIssues, equipmentInsertIssue, nativeBlockName, nativeResourceLocation, navigateHistory, recordEdit, valetonPresetName, visibleBlockParameters } from './adaptation-view';
import type { EditHistory } from './adaptation-view';
import { selectableTargets } from './settings-workflow';
import { equipmentResourceKind, resourceIsAIEnabled, resourceRole, resourceUsableForBlock } from './resource-policy';
import { bindingLocation, canConfirmBinding, deviceResources, EMPTY_RESOURCE_FILTERS, filterResources, RESOURCE_ROLE_LABELS, resourceMatchesQuery, resourceRoleIssue, rigMatchesQuery } from './resource-workflow';
import type { ResourceFilters } from './resource-workflow';
import type { LaunchContext } from './launch-context';
import type { AdaptationVariant, DesignTarget, GenerationReview, ManualStep } from './domain';
import type { AppSettings, AICredentialStatus, FretWiseLinkStatus, Locale, Binding, Block, Bootstrap, Equipment, HeadRushConnection, HeadRushPreview, IdeaKind, Parameter, ResourceRole, Rig, Target, ToneResource } from './domain';

type View = 'rigs' | 'equipment' | 'resources' | 'devices' | 'settings' | 'library' | 'nam3000';
const LanguageContext = createContext<Locale>('fr');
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
function PedalArt({ equipment, small = false, enabled = true, settings, genericArtKey }: { equipment?: Equipment; small?: boolean; enabled?: boolean; settings?: Block['settings']; genericArtKey?: string }) {
  const locale = useContext(LanguageContext);
  if (hasDevicePictogram(equipment, genericArtKey)) return <DevicePictogram equipment={equipment} settings={settings} enabled={enabled} genericArtKey={genericArtKey} className={`pedal-art ${small ? 'small' : ''}`}/>;
  const color = gearColor(equipment);
  const isAmp = equipment?.category === 'Amplificateur' || equipment?.category === 'Baffle';
  return <svg className={`pedal-art ${small ? 'small' : ''}`} viewBox="0 0 180 142" role="img" aria-label={t(locale, "Illustration schématique originale : {p0}", { p0: equipment?.name ?? 'effet' })}>
    {isAmp ? <>
      <rect x="19" y="23" width="142" height="98" rx="8" fill="#181a1c" stroke="#101213" strokeWidth="4"/>
      <rect x="28" y="33" width="124" height="20" rx="3" fill={color}/>
      {[43, 63, 83, 103, 123, 141].map(x => <circle key={x} cx={x} cy="43" r="3" fill="#292927"/>)}
      <rect x="28" y="61" width="124" height="50" rx="2" fill="#292a28"/>
      {[73, 87, 101].map(y => <path key={y} d={`M34 ${y}h112`} stroke="#555348" strokeWidth="2"/>)}
      <path d="M70 23v-7h40v7" stroke="#101213" strokeWidth="4" fill="none"/>
    </> : <>
      <rect x="39" y="67" width="7" height="15" rx="2" fill="#b8b8ae" stroke="#101213" strokeWidth="3"/><rect x="134" y="67" width="7" height="15" rx="2" fill="#b8b8ae" stroke="#101213" strokeWidth="3"/>
      <rect x="46" y="8" width="88" height="124" rx="8" fill={color} stroke="#101213" strokeWidth="4"/>
      {equipment?.category === 'Accordeur' ? <>
        <rect x="58" y="23" width="64" height="37" rx="3" fill="#222729" stroke="#101213" strokeWidth="3"/>
        {[68, 79, 90, 101, 112].map((x, index) => <path key={x} d={`M${x} ${index === 2 ? 31 : 39}v${index === 2 ? 19 : 8}`} stroke={index === 2 ? '#72c48b' : '#89928b'} strokeWidth="3"/>)}
        <rect x="58" y="73" width="64" height="43" rx="3" fill="#222729" stroke="#101213" strokeWidth="3"/>
      </> : <>
        {[66, 90, 114].map((x, i) => <g key={x}><circle cx={x} cy="34" r="9" fill="#222729" stroke="#101213" strokeWidth="2"/><path d={`M${x} 28v4`} stroke="#f5ead1" strokeWidth="2" transform={`rotate(${i * 45 - 30} ${x} 34)`}/></g>)}
        <circle cx="90" cy="75" r="3" fill="#df514b" stroke="#101213" strokeWidth="1.5"/>
        <circle cx="90" cy="110" r="9" fill="#cac6b5" stroke="#101213" strokeWidth="3"/>
      </>}
    </>}
  </svg>;
}
function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const locale = useContext(LanguageContext);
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
      <header><h2>{title}</h2><button className="icon-button" aria-label={t(locale, "Fermer")} onClick={onClose}><Icon name="close"/></button></header>{children}
    </section>
  </div>;
}

export default function App() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [aiUsage, setAIUsage] = useState<AIUsageAction[]>([]);
  const [aiUsageError, setAIUsageError] = useState('');
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const [preferredLocale, setPreferredLocale] = useState<Locale | null>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const firstBootstrap = useRef(true);
  const locale = preferredLocale ?? data?.settings?.language ?? 'fr';
  const [view, setView] = useState<View>('rigs');
  const [reaperBusy, setReaperBusy] = useState(false);
  const [rigWorkspace, setRigWorkspace] = useState<'design' | 'reaper'>('design');
  const [createRigOpen, setCreateRigOpen] = useState(false);
  const [hardwarePanel, setHardwarePanel] = useState<HardwarePanel>('headrush');
  const [hardwareSection, setHardwareSection] = useState<HardwareSection>('content');
  const [pendingSourceRig, setPendingSourceRig] = useState<Rig | null>(null);
  const [rig, setRig] = useState<Rig>(() => newRig());
  const automaticTitleRigId = useRef<string | null>(rig.id);
  const [dirty, setDirty] = useState(false);
  const [activeBlock, setActiveBlock] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [pendingLaunch, setPendingLaunch] = useState<LaunchContext | null>(null);
  const [fretwiseContext, setFretwiseContext] = useState<LaunchContext | null>(null);
  const [fretwiseLink, setFretwiseLink] = useState<FretWiseLinkStatus>({ connected: false, origin: '', deviceId: '', secureStorageAvailable: false });
  const launchPollReady = useRef(false);
  const [gearQuery, setGearQuery] = useState('');
  const [category, setCategory] = useState('Tous');
  const [catalogScope, setCatalogScope] = useState('references');
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogReplaceId, setCatalogReplaceId] = useState<string | undefined>();
  const [headrushFiles, setHeadrushFiles] = useState<{entry:CatalogueEntry;listing:HeadRushFileListing}|null>(null);
  const [showUnspecified, setShowUnspecified] = useState(false);
  const [editHistory, setEditHistory] = useState<EditHistory>({past:[],future:[]});
  const [exportHistoryKey, setExportHistoryKey] = useState(0);
  const [variantFailures, setVariantFailures] = useState<{sourceRigId:string; target:Target; unavailable:{variant:AdaptationVariant;error:string}[]} | null>(null);
  const [refreshAdaptationResearch, setRefreshAdaptationResearch] = useState(false);
  // Copy-paste AI: the prompt waiting for the user's pasted answer, per workflow step.
  const [manualExchange, setManualExchange] = useState<{phase:'design'|'adaptation'; step:ManualPromptStep; target:DesignTarget} | null>(null);
  const [manualVariant, setManualVariant] = useState<'internal'|'nam'>('internal');
  const [apiVariant, setApiVariant] = useState<'both'|'internal'|'nam'>('both');
  // Until the user decides otherwise, a step follows the settings: automatic once an API is selected.
  const [aiModes, setAIModes] = useState<Partial<Record<'design'|'adaptation', AIMode>>>({});
  const [aiRunning, setAIRunning] = useState<DesignTarget | null>(null);
  const [working, setBusy] = useState('');
  // Another operation ending meanwhile must not unlock the screen under a running generation.
  const busy = working || (aiRunning ? 'Création en cours' : '');
  const [idea, setIdea] = useState('');
  const [ideaKind, setIdeaKind] = useState<IdeaKind>('sound');
  const [designTarget, setDesignTarget] = useState<Target>('valeton');
  const [chainSelections, setChainSelections] = useState<Record<string, string>>({});
  const [toneUrl, setToneUrl] = useState('');
  const [resourceEdit, setResourceEdit] = useState<ToneResource | null>(null);
  const [namCalibrationReport, setNamCalibrationReport] = useState<NamCalibrationReport>();
  const [resourceAuditReport, setResourceAuditReport] = useState<ResourceAuditReport>();
  useEffect(() => {
    if (!['resources', 'devices'].includes(view) || client.isDemo()) return;
    let active = true;
    void client.resourceAuditStatus().then(value => { if (active) setResourceAuditReport(value ?? undefined); })
      .catch(cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [view]);
  useEffect(() => {
    if (view !== 'resources' || client.isDemo()) return;
    let active = true;
    void client.namCalibrationStatus().then(value => { if (active) setNamCalibrationReport(value ?? undefined); })
      .catch(cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [view]);
  const resourceSourceUrl = resourceEdit?.url || (typeof resourceEdit?.metadata.sourceToneUrl === 'string' ? resourceEdit.metadata.sourceToneUrl : '');
  const [generationReview, setGenerationReview] = useState<GenerationReview | null>(null);
  const [resourceFilters, setResourceFilters] = useState<ResourceFilters>({ ...EMPTY_RESOURCE_FILTERS });
  const [blockResourceQuery, setBlockResourceQuery] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [target, setTarget] = useState<Target>('valeton');
  const [targetSlot, setTargetSlot] = useState('');
  const [targetName, setTargetName] = useState('');
  const [deviceFormat, setDeviceFormat] = useState<'native' | 'transfer'>('native');
  const [sourceChoice, setSourceChoice] = useState('');
  const [toneSourceChoice, setToneSourceChoice] = useState('');
  const [headrushPreview, setHeadrushPreview] = useState<(HeadRushPreview & { rig: Rig; exportName: string }) | null>(null);
  const [headrushConfirmed, setHeadrushConfirmed] = useState(false);
  const [connectionDraft, setConnectionDraft] = useState<HeadRushConnection | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; text: string; action: () => void; confirmLabel?: string } | null>(null);
  const equipment = data?.equipment.length ? data.equipment : REFERENCE_CATALOG;
  const selectedBlock = rig.blocks.find(block => block.id === activeBlock);
  const selectedEquipment = equipment.find(item => item.id === selectedBlock?.equipmentId);
  const canChooseGenericArt = selectedEquipment?.targets.length === 0 && !selectedEquipment.id.replace(/^reference:/, '').includes(':');
  const resourceDirty = !!resourceEdit && JSON.stringify(resourceEdit) !== JSON.stringify(data?.resources.find(item => item.id === resourceEdit.id));
  const connection = connectionDraft ?? data?.headrushConnection ?? { host: '', allowWrite: false, revision: 0 };
  const connectionDirty = !!connectionDraft && JSON.stringify(connectionDraft) !== JSON.stringify(data?.headrushConnection);
  useEffect(()=>setHeadrushFiles(null),[data?.headrushConnection.host,data?.headrushConnection.revision]);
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
  const ownedDevices = data?.settings?.ownedDevices ?? ['headrush', 'valeton', 'tone3000'] as Target[];
  const rigTarget = rig.adaptation?.target ?? inferDesignTarget(rig);
  const unownedRig = rigTarget !== 'reference' && !ownedDevices.includes(rigTarget);
  const sourceRigId = rig.adaptation?.sourceRigId ?? rig.id;
  const familyVariants = (data?.rigs ?? []).filter(value=>value.adaptation?.sourceRigId===sourceRigId && value.adaptation.target===designTarget);
  const activeRigIssues = editableRigIssues(rig,equipment,data?.resources??[]);
  const variantLabel = rig.adaptation?.variant ? t(locale,VARIANT_LABELS[rig.adaptation.variant]) : rigTarget==='reference' ? t(locale,'Conception générique') : t(locale,'Preset importé');
  const nativeExportMismatch = deviceFormat==='native' && rigTarget!==target;
  const hasInheritedValetonSettings=rigTarget==='valeton'&&rig.blocks.some(block=>equipment.find(item=>item.id===block.equipmentId)?.parameters.some(parameter=>!Object.hasOwn(block.settings,parameter.key)));
  const launchIdeaDirty = idea !== rig.description;
  launchPollReady.current = !!data && !busy && !reaperBusy && !pendingLaunch && !confirm;

  useEffect(() => {
    if (!data || !window.rigStudio || client.isDemo()) return;
    let active = true, polling = false, failed = false;
    const consume = async () => {
      if (!active || polling || failed || !launchPollReady.current) return;
      polling = true;
      try {
        const context = await window.rigStudio!.call('consumeLaunchContext') as LaunchContext | null;
        if (active && context) setPendingLaunch(context);
      } catch (cause) {
        failed = true;
        if (active) setError(message(cause));
      } finally { polling = false; }
    };
    void consume();
    const timer = window.setInterval(() => { void consume(); }, 500);
    return () => { active = false; window.clearInterval(timer); };
  }, [!!data]);

  useEffect(() => {
    if (!window.rigStudio || client.isDemo()) return;
    let active = true;
    void client.fretwiseLinkStatus().then(value => { if (active) setFretwiseLink(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!pendingLaunch || busy || reaperBusy || dirty || launchIdeaDirty || resourceDirty || connectionDirty || settingsDirty ||
      confirm || resourceEdit || exportOpen || catalogOpen || createRigOpen || headrushFiles || generationReview) return;
    openFretwiseContext(pendingLaunch);
  }, [pendingLaunch, busy, reaperBusy, dirty, launchIdeaDirty, resourceDirty, connectionDirty, settingsDirty,
    confirm, resourceEdit, exportOpen, catalogOpen, createRigOpen, headrushFiles, generationReview]);

  useEffect(() => { void load(); }, []);
  useEffect(() => { document.documentElement.lang = locale; document.title = `RigStudio — ${t(locale, 'Atelier de sons')}`; }, [locale]);
  useEffect(() => {
    setRig(value => automaticTitleRigId.current === value.id && value.revision === 0
      ? { ...value, name: t(locale, 'Nouveau rig') } : value);
  }, [locale]);
  useEffect(() => { if (ownedDevices.length && !ownedDevices.includes(designTarget)) setDesignTarget(ownedDevices[0]); }, [data?.settings?.ownedDevices]);
  useEffect(() => {
    if (hardwarePanel !== 'reaper' && !ownedDevices.includes(hardwarePanel) && !(hardwarePanel === 'headrush' && hardwareSection === 'connection')) setHardwarePanel(ownedDevices[0] ?? 'reaper');
  }, [data?.settings?.ownedDevices, hardwarePanel, hardwareSection]);
  useEffect(() => { setBlockResourceQuery(''); setShowUnspecified(false); }, [activeBlock]);
  useEffect(() => { invalidateHeadRushPreview(); }, [rig, target, targetName, targetSlot, deviceFormat, exportOpen, data?.resources, connectionDraft, data?.headrushConnection]);
  useEffect(() => {
    if (!dirty && !resourceDirty && !connectionDirty && !settingsDirty) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent); return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, resourceDirty, connectionDirty, settingsDirty]);
  function changeLanguage(language: Locale) {
    if (!data || language === locale) return;
    const previous = locale;
    setPreferredLocale(language);
    void run('Enregistrement de la langue', async () => {
      let saved: AppSettings;
      try { saved = await client.setLanguage(language, data.settings.revision); }
      catch (cause) { setPreferredLocale(previous); throw cause; }
      setData(value => value ? { ...value, settings: saved } : value);
      try { setData(await client.bootstrap()); }
      catch (cause) { setError(message(cause)); }
    });
  }
  async function saveSettings(value: AppSettings): Promise<AppSettings> {
    const saved = await client.saveSettings(value);
    const refreshed = await client.bootstrap();
    setData(refreshed); setPreferredLocale(saved.language); invalidateHeadRushPreview();
    return saved;
  }
  async function connectFretWise(origin: string, code: string): Promise<FretWiseLinkStatus> {
    const status = await client.fretwiseConnect(origin, code);
    setFretwiseLink(status);
    return status;
  }
  async function disconnectFretWise(): Promise<FretWiseLinkStatus> {
    const status = await client.fretwiseDisconnect();
    setFretwiseLink(status);
    return status;
  }
  function credentialsChanged(credentials: AICredentialStatus) {
    setData(value => value ? { ...value, aiCredentials: credentials } : value);
    void client.bootstrap().then(value => setData(value)).catch(cause => setError(message(cause)));
  }
  function resourcesChanged() {
    void client.bootstrap().then(value => setData(value)).catch(cause => setError(message(cause)));
  }
  async function resourceTransferred() {
    const refreshed = await client.bootstrap();
    setData(refreshed);
    setResourceEdit(current => current ? structuredClone(refreshed.resources.find(row => row.id === current.id) ?? current) : current);
    invalidateHeadRushPreview();
  }
  async function refreshNamCalibration(): Promise<NamCalibrationReport> {
    setBusy('Recherche des niveaux NAM');
    try {
      const report = await client.namCalibrationRefresh(dirty ? [rig.id] : []);
      const refreshed = await client.bootstrap();
      setData(refreshed); setNamCalibrationReport(report); invalidateHeadRushPreview();
      if (!dirty) {
        const updated = refreshed.rigs.find(value => value.id === rig.id);
        if (updated) setRig(updated);
      }
      return report;
    } finally { setBusy(''); }
  }
  async function auditResourceLibrary(): Promise<ResourceAuditReport> {
    setBusy('Vérification et récupération des fichiers NAM et IR');
    const progress = window.setInterval(() => {
      void client.resourceAuditStatus().then(value => { if (value) setResourceAuditReport(value); }).catch(() => console.warn('Suivi de l’audit indisponible.'));
    }, 1500);
    try {
      const report = await client.resourceAuditRun();
      setResourceAuditReport(report); setData(await client.bootstrap()); invalidateHeadRushPreview();
      return report;
    } finally { window.clearInterval(progress); setBusy(''); }
  }
  async function load() {
    setBusy('Ouverture de la bibliothèque'); setError('');
    try { const value = await client.bootstrap(); setData(value); setAIUsage(value.aiUsage ?? []); setAIUsageError(value.aiUsageError ?? ''); if (firstBootstrap.current) { const draft = localizedNewRig(value.settings.language); automaticTitleRigId.current = draft.id; setRig(draft); firstBootstrap.current = false; } }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(''); }
  }
  async function run<T,>(label: string, action: () => Promise<T>, complete?: (result: T) => void): Promise<void> {
    setBusy(label); setError(''); setNotice('');
    try { const result = await action(); complete?.(result); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(''); }
  }
  const aiSelected = !!data && data.settings.ai.provider !== 'manual';
  const aiMode = (step: 'design'|'adaptation'): AIMode => aiSelected ? aiModes[step] ?? 'api' : 'manual';
  const designByHand = aiMode('design') === 'manual', adaptationByHand = aiMode('adaptation') === 'manual';
  const canRefreshResearch = !adaptationByHand && !!data && data.settings.ai.webSearch && data.settings.ai.provider !== 'manual' && providerInfo(data.settings.ai.provider).webSearch;
  const aiModel = data && data.settings.ai.provider !== 'manual' ? modelOf(data.settings.ai, data.settings.ai.provider) || providerInfo(data.settings.ai.provider).name : '';
  /** A provider generation, with its live progress; stopping it is not an error. */
  async function runAI<T,>(target: DesignTarget, label: string, action: () => Promise<T>, complete: (result: T) => void): Promise<void> {
    setAIRunning(target);
    try {
      await run(label, async () => {
        try { return { result: await action() }; }
        catch (cause) {
          if (message(cause) !== AI_CANCELLED) throw cause;
          return null;
        }
      }, value => { if (value) complete(value.result); else setNotice(AI_CANCELLED); });
    } finally { setAIRunning(null); }
  }
  function openAISettings() {
    setView('settings');
    requestAnimationFrame(() => document.getElementById('settings-ai')?.scrollIntoView({ block: 'start' }));
  }
  function modeSwitch(step: 'design'|'adaptation') {
    return data && <AIModeSwitch locale={locale} step={step} mode={aiMode(step)} ai={data.settings.ai} credentials={data.aiCredentials} ready={data.ai.configured}
      waiting={manualExchange?.phase === step} onChange={mode => setAIModes(value => ({ ...value, [step]: mode }))} onSettings={openAISettings}/>;
  }
  async function refreshAIUsage(): Promise<void> {
    setUsageRefreshing(true);
    try { setAIUsage(await client.aiUsage()); setAIUsageError(''); }
    catch { setAIUsageError('Historique des coûts indisponible. Actualisez pour réessayer.'); }
    finally { setUsageRefreshing(false); }
  }
  async function withAIUsage<T,>(action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    finally { await refreshAIUsage(); }
  }
  function updateRig(patch: Partial<Rig>) {
    if (Object.hasOwn(patch, 'name')) automaticTitleRigId.current = null;
    setEditHistory(previous=>recordEdit(previous,rig));
    setRig(previous => ({ ...previous, ...patch })); setDirty(true);
    if (patch.blocks) { const inferred = inferDesignTarget({ ...rig, ...patch }); if (inferred !== 'reference') setDesignTarget(inferred); }
  }
  function travelHistory(direction:'undo'|'redo') {
    const result=navigateHistory(editHistory,rig,direction);
    if(!result)return;
    setRig(result.rig);setEditHistory(result.history);setDirty(true);invalidateHeadRushPreview();
    if(!result.rig.blocks.some(block=>block.id===activeBlock))setActiveBlock(result.rig.blocks[0]?.id??null);
  }
  function openCatalog(replaceId?:string) {
    setHeadrushFiles(null);
    setCatalogReplaceId(replaceId);setCategory('Tous');setGearQuery('');
    setCatalogScope(rigTarget==='valeton'?'native':rigTarget==='reference'?'references':rigTarget);
    setCatalogOpen(true);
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
    }, saved => setNotice(t(locale, 'Connexion {p0} enregistrée. Écriture {p1}.', { p0: saved.host, p1: t(locale, saved.allowWrite ? 'autorisée après aperçu et confirmation' : 'désactivée') })));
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
    if (!ownedDevices.includes('headrush')) { setError('Sélectionnez HeadRush dans Paramètres pour préparer un envoi.'); return; }
    if (connectionDirty) { setError('Enregistrez ou annulez les modifications de connexion avant de préparer un envoi.'); return; }
    const submittedRig = structuredClone(rig),exportName=targetName.trim();
    void run('Préparation de l’envoi au Core', () => client.previewHeadrush(submittedRig,exportName), preview => {
      setHeadrushPreview({ ...preview, rig: submittedRig,exportName });
      setNotice('Aperçu prêt. Vérifiez les détails avant d’autoriser la création sur le Core.');
    });
  }
  function applyHeadRush() {
    if (!headrushPreview || !headrushConfirmed) return;
    if (!ownedDevices.includes('headrush')) { invalidateHeadRushPreview(); setError('Sélectionnez HeadRush dans Paramètres pour préparer un envoi.'); return; }
    if (connectionDirty || data?.headrushConnection?.allowWrite !== true) { invalidateHeadRushPreview(); setError('Enregistrez l’autorisation d’écriture dans Paramètres puis préparez un nouvel aperçu.'); return; }
    if (!headrushOperation(headrushPreview.preview)) { setError('Opération HeadRush inconnue. Refaire un aperçu avant de continuer.'); return; }
    if (Date.parse(headrushPreview.expiresAt) <= Date.now()) {
      invalidateHeadRushPreview(); setError('Cet aperçu a expiré. Préparez un nouvel envoi.'); return;
    }
    const preview = headrushPreview;
    invalidateHeadRushPreview();
    void run('Création du rig sur le HeadRush Core', () => client.applyHeadrush(preview.rig, preview.previewId,preview.exportName), result => {
      if (result.ok !== true) {
        setError(`Résultat HeadRush non confirmé. Vérifiez l’appareil avant une nouvelle tentative. ${result.message ?? ''} ${(result.notes ?? []).join(' ')}`);
        return;
      }
      setNotice(t(locale, 'HeadRush : {p0} · {p1} · {p2} paramètres vérifiés · enregistrement {p3}. {p4}', {
        p0: result.rigName ?? preview.exportName, p1: translateMessage(locale, headrushOperation({ mode: result.mode }) || 'opération terminée'),
        p2: result.verified ?? 0, p3: t(locale, result.saved ? 'confirmé' : 'non effectué'), p4: (result.notes ?? []).map(note => translateMessage(locale, note)).join(' '),
      }));
      setExportHistoryKey(value=>value+1);
    });
  }
  function updateBlock(id: string, patch: Partial<Block>) { updateRig({ blocks: rig.blocks.map(block => block.id === id ? { ...block, ...patch } : block) }); }
  function chooseBlockResource(block:Block,resourceId:string) {
    const resource=data?.resources.find(item=>item.id===resourceId);
    const binding=resource?.bindings.find(item=>item.target==='valeton'&&item.confirmed);
    if(block.equipmentId.startsWith('valeton:')&&resource&&binding?.slot!==undefined){
      const module=resource.kind==='nam'?3:6,uid=(resource.kind==='nam'?0x10000000:0x0a100000)+binding.slot-1;
      const model=equipment.find(item=>item.id===`valeton:${module}:${uid}`);
      if(!model||!isValetonUsableEquipment(model)){setError('Choisissez un modèle GP-150 qualifié.');return;}
      const draft={...rig,blocks:rig.blocks.map(value=>value.id===block.id?{...value,resourceId,equipmentId:model.id}:value)};
      void run('Lecture des réglages du preset donneur',()=>client.resolveValetonSettings(draft),value=>updateRig(value));
    }else updateBlock(block.id,{resourceId:resourceId||undefined});
  }
  function loadRig(value: Rig, unsaved = false, automaticTitle = false) {
    automaticTitleRigId.current = automaticTitle ? value.id : null;
    setRefreshAdaptationResearch(false);
    setRig(structuredClone(value)); setDirty(unsaved); setActiveBlock(value.blocks[0]?.id ?? null);
    setIdea(value.description); setIdeaKind(value.kind); setRigWorkspace('design'); setView('rigs');
    const inferred = value.adaptation?.target ?? inferDesignTarget(value); if (inferred !== 'reference') {
      setDesignTarget(inferred);
      setChainSelections(previous => ({...previous,[`${value.adaptation?.sourceRigId ?? value.id}:${inferred}`]:value.id}));
    }
    setSourceChoice(''); setToneSourceChoice('');
    setEditHistory({past:[],future:[]});setShowUnspecified(false);setCatalogReplaceId(undefined);invalidateHeadRushPreview();
  }
  function openExport(destination?: Target) {
    const inferred = inferDesignTarget(rig);
    const chosen = destination ?? (inferred === 'reference' ? target : inferred);
    setTarget(chosen); setExportOpen(true);
    setTargetName(chosen === 'tone3000' ? t(locale, "{p0} - copie", { p0: rig.name.slice(0, 110) }) : chosen === 'headrush' ? headrushRigName(rig.name,rig.adaptation?.variant) : valetonPresetName(rig.name,rig.adaptation?.variant));
    setTargetSlot('');
  }
  function openHardware(panel: HardwarePanel, section: HardwareSection = 'content') {
    if (panel === 'reaper' && section === 'content') {
      setRigWorkspace('reaper'); setView('rigs'); return;
    }
    setHardwarePanel(panel); setHardwareSection(section); setView('devices');
    requestAnimationFrame(() => document.getElementById('hardware-manager')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  function openValetonSend() {
    setExportOpen(false); openHardware('valeton', 'transfer');
    requestAnimationFrame(() => document.getElementById('hardware-manager')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  function openValetonResourceUpload() {
    openHardware('valeton', 'content');
    requestAnimationFrame(() => document.getElementById('valeton-resource-upload')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  function openValetonResourceDelete() {
    openHardware('valeton', 'content');
    requestAnimationFrame(() => document.getElementById('valeton-resource-delete')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  function showAdaptation(destination: Target) {
    invalidateHeadRushPreview(); setExportOpen(false); setRigWorkspace('design'); setView('rigs'); setDesignTarget(destination);
    requestAnimationFrame(() => document.getElementById('rig-adaptation')?.scrollIntoView({behavior:'smooth',block:'start'}));
  }
  function guard(action: () => void) {
    if (dirty) setConfirm({ title: 'Modifications non enregistrées', text: 'Continuer abandonnera les modifications du rig ouvert. Enregistrez-le pour les conserver.', action });
    else action();
  }
  function openFretwiseContext(context: LaunchContext) {
    setPendingLaunch(null); setFretwiseContext(context);
    setCreateRigOpen(false); setCatalogOpen(false); setExportOpen(false);
    setRigWorkspace('design'); setError(''); setNotice('');
    if (context.action === 'create') {
      const identity = [context.artist, context.title].filter(Boolean).join(' — ');
      const description = [identity, context.genre, context.description].filter(Boolean).join('\n');
      const draft = localizedNewRig(locale);
      loadRig({ ...draft, ...(identity ? { name: identity.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '') } : {}), kind: context.title ? 'song' : 'sound',
        description, tags: [] }, true);
      setQuery('');
      requestAnimationFrame(() => document.getElementById('sound-description')?.focus());
    } else {
      setQuery(context.action === 'search' ? context.title || context.artist || context.genre : '');
      setView(context.action === 'library' ? 'library' : 'rigs');
    }
  }
  function acceptFretwiseContext(context: LaunchContext) {
    if (resourceDirty || connectionDirty || settingsDirty || reaperBusy) return;
    if (context.action === 'create' && !dirty && launchIdeaDirty) {
      setConfirm({ title: 'Modifications non enregistrées',
        text: 'Continuer remplacera la description du son en cours. Copiez-la pour la conserver.',
        action: () => openFretwiseContext(context) });
    } else if (context.action === 'create') guard(() => openFretwiseContext(context));
    else openFretwiseContext(context);
  }
  function createFretwiseSong() {
    if (fretwiseContext) acceptFretwiseContext({ ...fretwiseContext, action: 'create' });
  }
  function shareRigWithFretWise() {
    const context = fretwiseContext;
    if (!context?.filename || !context.origin) {
      setError('Ouvrez un morceau depuis FretWise avant d’envoyer un rig.');
      return;
    }
    if (!fretwiseLink.connected || fretwiseLink.origin !== context.origin) {
      setError('Connectez RigStudio à cette instance FretWise dans Paramètres.');
      setView('settings');
      return;
    }
    if (dirty || rig.revision < 1 || !data?.rigs.some(value => value.id === rig.id && value.revision === rig.revision)) {
      setError('Enregistrez d’abord le rig dans la bibliothèque RigStudio.');
      return;
    }
    setConfirm({
      title: 'Envoyer ce rig à FretWise',
      text: `FretWise recevra « ${rig.name} », ses blocs, réglages et notes pour « ${context.title || context.filename} ». Les données natives d’appareil, chemins locaux et preuve de génération seront retirés. Une association existante sera remplacée seulement si sa révision est toujours ${context.expectedRevision}.`,
      confirmLabel: 'Envoyer le rig',
      action: () => void run('Envoi du rig vers FretWise', () => client.pushRigToFretwise({
        rigId: rig.id, localRevision: rig.revision, filename: context.filename,
        expectedRevision: context.expectedRevision, operationId: crypto.randomUUID(),
      }), result => {
        setFretwiseContext(previous => previous ? { ...previous, expectedRevision: result.revision } : previous);
        setNotice(`« ${result.name} » associé à ${context.title || context.filename} dans FretWise · révision ${result.revision}.`);
      }),
    });
  }
  function selectChain(value: Rig, blockId?: string) {
    if (value.id === rig.id) { if (blockId) setActiveBlock(blockId); return; }
    guard(() => { loadRig(value); if (blockId) setActiveBlock(blockId); });
  }
  function selectChainTarget(destination: Target) {
    if (destination === designTarget) return;
    if (rigTarget === 'reference') { setDesignTarget(destination); return; }
    const workspace = chainWorkspace(rig, data?.rigs ?? [], destination, chainSelections[`${sourceRigId}:${destination}`]);
    if (!workspace.hardware && !workspace.generic) { setError('Ce preset importé ne possède pas de conception générique associée.'); return; }
    guard(() => {
      const next = workspace.hardware ?? workspace.generic;
      if (next && next.id !== rig.id) loadRig(next);
      setDesignTarget(destination);
    });
  }
  function browseEquipmentFiles(entry:CatalogueEntry) {
    if(connectionDirty){setError('Enregistrez la connexion HeadRush avant de consulter les fichiers.');return;}
    if(!entry.fileSelector)return;
    void run('Lecture des fichiers HeadRush',
      ()=>client.browseHeadRushFiles(entry.equipment.id,entry.fileSelector!.key),
      listing=>setHeadrushFiles({entry,listing}));
  }
  function addEquipment(entry:CatalogueEntry,resource?:ToneResource) {
    const item=entry.equipment;
    const issue=equipmentInsertIssue(rig,item,catalogReplaceId,data?.resources??[]);
    if(issue){setError(issue);return;}
    if (item.id.startsWith('valeton:') && !isValetonUsableEquipment(item)) { setError('Cet emplacement GP-150 ne contient pas de modèle utilisable. Choisissez un effet ou un ampli qualifié.'); return; }
    const block = makeCatalogueBlock(entry);
    if(resource){block.resourceId=resource.id;block.name=resource.name;}
    const old=rig.blocks.find(value=>value.id===catalogReplaceId);
    if(old){block.id=old.id;block.enabled=old.enabled;}
    if(item.id.startsWith('valeton:')){
      block.settings={};
      const draft={...rig,blocks:old?rig.blocks.map(value=>value.id===old.id?block:value):[...rig.blocks,block]};
      if(equipmentResourceKind(item)){updateRig(draft);setActiveBlock(block.id);setCatalogOpen(false);setCatalogReplaceId(undefined);setView('rigs');return;}
      void run('Lecture des réglages du preset donneur',()=>client.resolveValetonSettings(draft),value=>{updateRig(value);setActiveBlock(block.id);setCatalogOpen(false);setCatalogReplaceId(undefined);setView('rigs');});
      return;
    }
    updateRig({ blocks: old ? rig.blocks.map(value=>value.id===old.id?block:value) : [...rig.blocks, block] }); setActiveBlock(block.id); setCatalogOpen(false);setCatalogReplaceId(undefined); setView('rigs');
  }
  function replaceValetonModel(block:Block,replacement:Equipment) {
    const issue=equipmentInsertIssue(rig,replacement,block.id,data?.resources??[]);if(issue){setError(issue);return;}
    const draft={...rig,blocks:rig.blocks.map(value=>value.id===block.id?{...value,equipmentId:replacement.id,name:replacement.name,settings:{},resourceId:undefined}:value)};
    if(equipmentResourceKind(replacement)){updateRig(draft);return;}
    void run('Lecture des réglages du preset donneur',()=>client.resolveValetonSettings(draft),value=>updateRig(value));
  }
  function moveBlock(id: string, delta: number) {
    const moved=moveRigBlock(rig,id,delta);
    if(moved!==rig) updateRig({blocks:moved.blocks});
  }
  function moveChainBlock(value: Rig, id: string, delta: number) {
    if(value.id===rig.id) {moveBlock(id,delta);setActiveBlock(id);return;}
    const moved=moveRigBlock(value,id,delta);
    if(moved!==value) guard(()=>{loadRig(moved,true);setEditHistory(recordEdit({past:[],future:[]},value));setActiveBlock(id);});
  }
  function removeBlock(id: string) { updateRig({ blocks: rig.blocks.filter(block => block.id !== id) }); if (id === activeBlock) setActiveBlock(null); }
  function save() {
    if (!rig.name.trim()) { setError('Donnez un nom au rig avant de l’enregistrer.'); return; }
    void run('Enregistrement', () => client.saveRig(rig), saved => {
      automaticTitleRigId.current = null;
      setRig(saved); setDirty(false); setData(previous => previous ? { ...previous, rigs: [saved, ...previous.rigs.filter(item => item.id !== saved.id)] } : previous);
      setNotice(`« ${saved.name} » enregistré · révision ${saved.revision}`);
    });
  }
  function importRig() { guard(() => void run('Import du rig', async () => {
    const value = await client.importRig();
    if (value) setData(await client.bootstrap());
    return value;
  }, value => { if (value) { loadRig(value); setNotice('Rig importé dans la bibliothèque. Ses réglages sont prêts à éditer.'); } })); }
  function importTonePresetForReaper() { void run('Import du preset TONE3000', async () => {
    const value = await client.importTonePreset();
    if (value) setData(await client.bootstrap());
    return value;
  }, value => { if (value) setPendingSourceRig(structuredClone(value)); }); }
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
      updateRig(value); setSourceChoice(''); setDesignTarget('valeton');
      setNotice('PRST source associé. La chaîne et ses réglages sont conservés. Enregistrez le rig pour conserver cette association.');
    });
  }
  function sourceControls() {
    const sources = data?.valetonDonors?.sources ?? [];
    const library = data?.rigs.filter(value => value.native) ?? [];
    return <section className="donor-panel">
      <div className="donor-heading"><Icon name="device" size={16}/><strong>{t(locale, "Source PRST personnalisée")}</strong></div>
      <p>{rig.native ? t(locale, "Source conservée · emplacement d’origine {p0} · empreinte {p1}", { p0: rig.native.slot, p1: rig.native.sha256.slice(0, 10) }) : valetonReferenceReady ? t(locale, "La structure fournie avec RigStudio sera utilisée automatiquement.") : t(locale, "Aucune structure locale disponible.")}</p>
      <p className="small-text muted">{t(locale, "Option avancée : associer un PRST personnel pour conserver sa structure. Cela ne choisit pas le slot du futur export.")}</p>
      {valetonChain.count > 0 && valetonChain.usable === 0 && <p className="info-panel">{t(locale, "La chaîne actuelle contient")}{' '}{valetonChain.empty}{' '}{t(locale, "emplacements « None » et aucun modèle utilisable. Ce sont des emplacements vides, pas des effets.")}{' '}{valetonDonorModels.length ? t(locale, "La banque fournit {p0} modèles : relancez la conception ou adaptez une copie.", { p0: valetonDonorModels.length }) : t(locale, "Ajoutez des presets sources contenant des amplis ou effets, ou associez un autre PRST, puis relancez la conception.")}</p>}
      {!!(sources.length + library.length) && <><label className="field">{t(locale, "Réutiliser un PRST déjà importé")}<select value={sourceChoice} onChange={event => setSourceChoice(event.target.value)}><option value="">{t(locale, "Choisir une source…")}</option>{sources.length > 0 && <optgroup label={t(locale, "Banque de presets sources")}>{sources.map(source => <option key={source.sha256} value={`donor:${source.sha256}`}>{source.fileName}{' '}{t(locale, "· slot")}{' '}{source.slot}</option>)}</optgroup>}{library.length > 0 && <optgroup label={t(locale, "Rigs de la bibliothèque")}>{library.map(source => <option key={source.id} value={`rig:${source.id}`}>{source.name}{' '}{t(locale, "· slot")}{' '}{source.native!.slot}</option>)}</optgroup>}</select></label><button className="secondary full-width" disabled={!!busy || !sourceChoice} onClick={() => attachSource(sourceChoice)}>{t(locale, "Associer ce PRST au rig")}</button></>}
      <button className="secondary full-width" disabled={!!busy} onClick={() => attachSource()}><Icon name="download" size={15}/>{rig.native ? t(locale, "Choisir un autre PRST source…") : t(locale, "Choisir un fichier PRST source…")}</button>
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
      updateRig(value); setToneSourceChoice(''); setDesignTarget('tone3000');
      if (target === 'tone3000' && targetName === rig.name) setTargetName(t(locale, "{p0} - copie", { p0: rig.name.slice(0, 110) }));
      setNotice('Source .t3kpreset associée. Votre conception est conservée ; adaptez une copie à la chaîne de cette source.');
    });
  }
  function toneSourceControls() {
    const library = data?.rigs.filter(value => value.toneNative) ?? [];
    return <section className="donor-panel">
      <div className="donor-heading"><Icon name="layers" size={16}/><strong>{t(locale, "Preset source TONE3000")}</strong></div>
      <p>{rig.toneNative ? t(locale, "{p0} · {p1} Mio conservés sur cet ordinateur", { p0: rig.toneNative.fileName, p1: (rig.toneNative.byteLength / 1048576).toLocaleString(locale, {maximumFractionDigits: 1}) }) : t(locale, "Aucun fichier .t3kpreset associé.")}</p>
      <p className="small-text muted">{t(locale, "Captures NAM/IR, blocs et routage de la source sont conservés. Réglez les contrôles disponibles et le bypass ; les ajouts, suppressions et remplacements de captures nécessitent une nouvelle source créée dans TONE3000.")}</p>
      {library.length > 0 && <><label className="field">{t(locale, "Réutiliser un preset importé")}<select value={toneSourceChoice} onChange={event => setToneSourceChoice(event.target.value)}><option value="">{t(locale, "Choisir une source…")}</option>{library.map(source => <option key={source.id} value={source.id}>{source.name} · {source.toneNative!.fileName}</option>)}</select></label><button className="secondary full-width" disabled={!!busy || !toneSourceChoice} onClick={() => attachToneSource(toneSourceChoice)}>{t(locale, "Associer cette source")}</button></>}
      <button className="secondary full-width" disabled={!!busy} onClick={() => attachToneSource()}><Icon name="download" size={15}/>{t(locale, "Choisir un fichier .t3kpreset source…")}</button>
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
      <div className="donor-heading"><Icon name="layers" size={16}/><strong>{t(locale, "Banque de modèles GP-150")}</strong></div>
      <p><b>{donors?.count ?? 0}</b>{' '}{t(locale, "presets ·")}{' '}<b>{valetonDonorModels.length}</b>{' '}{t(locale, "modèles utilisables")}</p>
      <p className="small-text muted">{t(locale, "Un PRST décrit un seul preset : il n’existe pas de PRST global contenant tous les modèles. RigStudio assemble les modèles de ses références et de vos sources personnelles.")}</p>
      {!valetonDonorModels.length && <p className="info-panel">{donors?.count ? t(locale, "Les presets importés ne fournissent aucun modèle qualifié. Les emplacements « None » ne comptent pas comme effets.") : t(locale, "Aucun preset dans la banque. Ajoutez des PRST contenant les amplis et effets souhaités.")}</p>}
      <button className="secondary full-width" disabled={!!busy} onClick={importValetonDonors}><Icon name="plus" size={15}/>{t(locale, "Ajouter des PRST personnels")}</button>
      {!!valetonDonorModels.length && <details className="metadata-details"><summary>{t(locale, "Modèles utilisables pour l’export")}</summary><ul>{valetonDonorModels.map(item => <li key={item.id}>{item.name}</li>)}</ul></details>}
    </section>;
  }
  function valetonReferencePanel() {
    const bank = data?.valetonDonors;
    return <section className="reference-status"><div><Icon name="check" size={17}/><strong>{valetonReferenceReady ? t(locale, "Base GP-150 installée") : t(locale, "Base GP-150 à vérifier")}</strong></div>
      <p>{valetonReferenceReady ? t(locale, "{p0} presets de référence fournis · {p1} modèles utilisables au total. Aucun import PRST nécessaire pour démarrer.", { p0: bank?.referenceCount ?? 0, p1: valetonDonorModels.length }) : t(locale, "La base fournie avec RigStudio est indisponible. Vérifiez l’installation ou ajoutez vos PRST dans les options avancées.")}</p>
      {!!bank?.userCount && <small>{bank.userCount}{' '}{t(locale, "sources personnelles ajoutées.")}</small>}
      <details className="advanced-sources"><summary>{t(locale, "Options avancées · sources et modèles GP-150")}</summary>{sourceControls()}{donorControls()}</details>
    </section>;
  }
  async function persistCurrentRig(): Promise<Rig> {
    if (!dirty && rig.revision) return rig;
    const saved = await client.saveRig(rig);
    automaticTitleRigId.current = null;
    setRig(saved); setDirty(false);
    setData(previous => previous ? { ...previous, rigs: [saved, ...previous.rigs.filter(item => item.id !== saved.id)] } : previous);
    return saved;
  }
  function generate() {
    if (!idea.trim()) { setError('Décrivez le son, le genre ou indiquez le titre et l’artiste.'); return; }
    void runAI('reference', 'Conception du son avec des équipements de référence', async () => {
      const isDeviceVersion = inferDesignTarget(rig) !== 'reference' || !!rig.adaptation;
      const context = isDeviceVersion ? { ...adaptationDraft(await persistCurrentRig()), adaptation: undefined } : rig;
      return withAIUsage(() => client.generate(idea, ideaKind, context, 'reference'));
    }, value => { loadRig(value, true); setExportOpen(false); setNotice('Conception générique prête : équipements réels, intentions et réglages. Éditez-la, puis adaptez une copie à votre appareil.'); });
  }
  function adaptForDevice(destination: Target) {
    if (!ownedDevices.includes(destination)) { setError('Sélectionnez cet appareil dans Paramètres avant de créer une adaptation.'); return; }
    if (destination === 'tone3000' && !rig.toneNative) { setError('Associez d’abord un .t3kpreset source au rig.'); return; }
    const refreshResearch = canRefreshResearch && refreshAdaptationResearch;
    setRefreshAdaptationResearch(false);
    invalidateHeadRushPreview();
    void runAI(destination, `Adaptation d’une copie pour ${TARGET_LABELS[destination]}`, async () => {
      const saved = await persistCurrentRig();
      const original = saved.adaptation ? data?.rigs.find(value=>value.id===saved.adaptation!.sourceRigId) : saved;
      if(!original)throw new Error('Conception d’origine introuvable dans la bibliothèque.');
      const description = `Adapter cette conception pour ${TARGET_LABELS[destination]} en conservant son intention musicale et les ressources compatibles. ${original.description || original.name}`;
      const result=await withAIUsage(() => client.generateVariants(description,original.kind,destination==='tone3000'&&saved.toneNative?{...original,toneNative:saved.toneNative}:original,destination,refreshResearch,destination==='tone3000'||apiVariant==='both'?undefined:apiVariant));
      // Generation can observe an inventory refresh made after the renderer was opened.
      // Resolve returned resource identities from that same persisted catalogue before rendering.
      const refreshed = await client.bootstrap();
      return {...result,sourceRigId:original.id,refreshed};
    }, result => {
      setVariantFailures({sourceRigId:result.sourceRigId,target:destination,unavailable:result.unavailable});
      setData(previous => previous ? { ...previous, resources:result.refreshed.resources, equipment:result.refreshed.equipment, rigs: [...result.rigs, ...result.refreshed.rigs.filter(item => !result.rigs.some(value=>value.id===item.id))] } : previous);
      const selected=result.rigs.find(value=>value.adaptation?.variant==='nam')??result.rigs[0];
      if(selected){loadRig(selected);setTarget(destination);setTargetName(destination==='headrush'?headrushRigName(selected.name,selected.adaptation?.variant):selected.name);setTargetSlot('');setExportOpen(false);setNotice('Les variantes sont enregistrées séparément. Ouvrez une carte pour modifier la chaîne et ses réglages.');requestAnimationFrame(()=>document.getElementById('rig-adaptation')?.scrollIntoView({behavior:'smooth',block:'start'}));}
      else setError('Aucune variante utilisable. Consultez les explications sous chaque version.');
    });
  }
  function prepareManualDesign() {
    if (!idea.trim()) { setError('Décrivez le son, le genre ou indiquez le titre et l’artiste.'); return; }
    void run('Préparation du prompt de conception', async () => {
      if (manualExchange) await client.manualCancel(manualExchange.step.sessionId);
      const isDeviceVersion = inferDesignTarget(rig) !== 'reference' || !!rig.adaptation;
      const context = isDeviceVersion ? { ...adaptationDraft(await persistCurrentRig()), adaptation: undefined } : rig;
      return client.manualStart(idea, ideaKind, context, 'reference');
    }, step => receiveManualStep(step, 'design', 'reference'));
  }
  function prepareManualAdaptation(destination: Target) {
    if (!ownedDevices.includes(destination)) { setError('Sélectionnez cet appareil dans Paramètres avant de créer une adaptation.'); return; }
    if (destination === 'tone3000' && !rig.toneNative) { setError('Associez d’abord un .t3kpreset source au rig.'); return; }
    invalidateHeadRushPreview();
    void run(`Préparation du prompt pour ${TARGET_LABELS[destination]}`, async () => {
      if (manualExchange) await client.manualCancel(manualExchange.step.sessionId);
      const saved = await persistCurrentRig();
      const original = saved.adaptation ? data?.rigs.find(value=>value.id===saved.adaptation!.sourceRigId) : saved;
      if(!original)throw new Error('Conception d’origine introuvable dans la bibliothèque.');
      const description = `Adapter cette conception pour ${TARGET_LABELS[destination]} en conservant son intention musicale et les ressources compatibles. ${original.description || original.name}`;
      return client.manualStart(description, original.kind, destination==='tone3000'&&saved.toneNative?{...original,toneNative:saved.toneNative}:original, destination, destination==='tone3000'?'source':manualVariant);
    }, step => receiveManualStep(step, 'adaptation', destination));
  }
  function receiveManualStep(step: ManualStep, phase: 'design'|'adaptation', destination: DesignTarget) {
    if (step.status === 'prompt') { setManualExchange({ phase, step, target: destination }); if (!step.rejected && step.repairs?.length) setNotice(t(locale, 'Réponse à corriger : RigStudio propose ses corrections, à valider en un clic.')); else if (step.rejected || step.stage === 'correction') setError(step.rejected ?? [t(locale, 'RigStudio a refusé la réponse collée.'), step.problems?.[0], (step.problems?.length ?? 0) > 1 ? `(+${step.problems!.length - 1})` : ''].filter(Boolean).join(' ')); return; }
    setManualExchange(null);
    if (phase === 'design') {
      loadRig(step.value, true); setExportOpen(false);
      setNotice('Conception générique prête : équipements réels, intentions et réglages. Éditez-la, puis adaptez une copie à votre appareil.');
      return;
    }
    const created = step.value, target = destination as Target;
    void client.bootstrap().then(refreshed => setData(previous => previous ? { ...previous, resources: refreshed.resources, equipment: refreshed.equipment,
      rigs: [created, ...refreshed.rigs.filter(item => item.id !== created.id)] } : previous)).catch(cause => setError(message(cause)));
    loadRig(created); setTarget(target); setTargetName(target === 'headrush' ? headrushRigName(created.name, created.adaptation?.variant) : created.name);
    setTargetSlot(''); setExportOpen(false);
    setNotice('Adaptation enregistrée. Ouvrez sa carte pour modifier la chaîne et ses réglages.');
  }
  function answerManual(response?: string) {
    const current = manualExchange;
    if (!current) return;
    void run('Validation de la réponse collée', async () => {
      // A thrown answer ends the session on the main side: a new prompt has to be prepared.
      try { return await (response === undefined ? client.manualRepair(current.step.sessionId) : client.manualAnswer(current.step.sessionId, response)); }
      catch (cause) { setManualExchange(null); throw cause; }
    }, step => receiveManualStep(step, current.phase, current.target));
  }
  function cancelManual() {
    const current = manualExchange;
    setManualExchange(null);
    if (current) void client.manualCancel(current.step.sessionId).catch(() => undefined);
  }
  function manualPanel(phase: 'design'|'adaptation') {
    if (manualExchange?.phase !== phase || aiMode(phase) !== 'manual') return null;
    const step = manualExchange.step;
    return <ManualAIPanel key={`${step.sessionId}-${step.round}`} locale={locale} step={step} busy={!!busy}
      createLabel={phase === 'design' ? t(locale, 'Créer la conception') : t(locale, 'Créer le rig')} onAnswer={answerManual} onRepair={() => answerManual()} onCancel={cancelManual}/>;
  }
  function preferVariant(value:Rig) {
    void run('Enregistrement de la version préférée',async()=>{
      if(dirty)await persistCurrentRig();
      return client.setPreferredRig(value.id);
    },family=>{
      setData(previous=>previous?{...previous,rigs:[...family,...previous.rigs.filter(item=>!family.some(value=>value.id===item.id))]}:previous);
      const current=family.find(value=>value.id===rig.id);if(current){setRig(current);setDirty(false);}
    });
  }
  function duplicate() { const value = { ...structuredClone(rig), id: crypto.randomUUID(), name: t(locale, "{p0} — copie", { p0: rig.name }), revision: 0, createdAt: new Date().toISOString(),...(rig.adaptation?{adaptation:{...rig.adaptation,preferred:false}}:{}) }; guard(() => loadRig(value, true)); }
  function deleteLibraryItems(selection: LibrarySelection) {
    if (!data) return;
    guard(() => {
      const names = [...data.rigs.filter(value => selection.rigIds.includes(value.id)).map(value => value.name),
        ...data.resources.filter(value => selection.resourceIds.includes(value.id)).map(value => value.name)];
      const retainedVariants = data.rigs.filter(value => value.adaptation && selection.rigIds.includes(value.adaptation.sourceRigId) && !selection.rigIds.includes(value.id));
      setConfirm({ title: t(locale, 'Supprimer {p0} éléments ?', { p0: names.length }),
        text: [t(locale, 'Cette suppression est définitive dans la bibliothèque locale.'), ...names.map(name => `• ${name}`),
          t(locale, 'La suppression concerne uniquement la bibliothèque locale. Les fichiers audio, les exports, les appareils et les catalogues intégrés restent intacts.'),
          ...(retainedVariants.length ? [t(locale, 'Les adaptations non sélectionnées sont conservées avec leur provenance : {p0}', { p0: retainedVariants.map(value => value.name).join(', ') })] : [])].join('\n'),
        confirmLabel: t(locale, 'Supprimer définitivement'), action: () => void run('Suppression', async () => {
          await client.deleteLibraryItems(selection);
          const refreshed = await client.bootstrap();
          setData(refreshed);
          if (selection.rigIds.includes(rig.id) || rig.blocks.some(block => block.resourceId && selection.resourceIds.includes(block.resourceId))) {
            loadRig(localizedNewRig(locale), false, true); setView('library');
          } else if (dirty) {
            const saved = refreshed.rigs.find(value => value.id === rig.id);
            loadRig(saved ?? localizedNewRig(locale), false, !saved); setView('library');
          }
          invalidateHeadRushPreview(); setVariantFailures(null);
          setNotice(t(locale, 'Éléments supprimés de la bibliothèque.'));
        }) });
    });
  }
  function deleteRig(value: Rig) { deleteLibraryItems({ rigIds: [value.id], resourceIds: [] }); }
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
    const changed = resources.filter(resource => resource.kind !== 'snaptone' && resourceIsAIEnabled(resource) !== enabled);
    if (!changed.length) return;
    void run('Enregistrement des choix de conception IA', async () => {
      let saved = 0;
      for (const resource of changed) {
        try { retainResource(await client.saveResource({ ...resource, aiEnabled: enabled })); saved++; }
        catch (cause) { throw new Error(`${saved} fiche(s) enregistrée(s) sur ${changed.length}. ${message(cause)} Rechargez la bibliothèque avant de reprendre.`); }
      }
      return saved;
    }, count => setNotice(t(locale, '{p0} fiche(s) {p1} pour la conception IA. Les installations restent inchangées.', { p0: count, p1: t(locale, enabled ? 'retenue(s)' : 'écartée(s)') })));
  }
  function importLocalResources() {
    void run('Import des fichiers NAM / WAV', async () => {
      const result = await client.importLocalResources();
      if (result) setData(await client.bootstrap());
      return result;
    }, result => { if (result) setNotice(`${result.count} fichier(s) ajouté(s) à la bibliothèque locale. Précisez leur rôle puis confirmez séparément leur installation dans les appareils.`); });
  }
  function exportResourceFile(resource: ToneResource) {
    void run('Copie du fichier local', () => client.exportResourceFile(resource.id), result => setNotice(`${translateMessage(locale, result.message)}${result.path ? ` · ${result.path}` : ''}`));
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
  const fretwiseCreation = fretwiseContext?.action === 'create';
  const scopedEntries = catalogueEntries(equipment).filter(({equipment:item}) => (!item.id.startsWith('valeton:') || isValetonUsableEquipment(item)) && (catalogScope === 'all' || (catalogScope === 'native' ? item.id.startsWith('valeton:') : catalogScope === 'headrush' ? item.id.startsWith('headrush:') : catalogScope === 'tone3000' ? item.id.startsWith('tone3000:') : !/^(valeton|headrush|tone3000):/.test(item.id))));
  const scopedEquipment = scopedEntries.map(entry=>entry.equipment);
  const filteredGear = scopedEntries.filter(({equipment:item,label,collection}) => (category === 'Tous' || item.category === category) && `${label} ${collection??''} ${item.name} ${item.manufacturer} ${item.description} ${item.category} ${translateMessage(locale, item.description)} ${t(locale, item.category)}`.toLocaleLowerCase(locale).includes(gearQuery.toLocaleLowerCase(locale)));

  function GearBrowser({ modal = false }: { modal?: boolean }) {
    return <div className={modal ? 'catalog-browser' : 'page-content'}>
      {!modal && <div className="page-heading"><div><span className="eyebrow">{t(locale, "LA PALETTE SONORE")}</span><h1>{t(locale, "Équipements de référence")}</h1><p>{t(locale, "Des circuits, des amplis et des textures pour construire votre son.")}</p></div>{!headrushFiles&&<span className="count-tag">{filteredGear.length}{' '}{t(locale, "références")}</span>}</div>}
      <div className="catalog-tools">{!headrushFiles&&<label className="search"><Icon name="search"/><input aria-label={t(locale, "Chercher un équipement")} placeholder={t(locale, "Rechercher une pédale, un ampli, une marque…")} value={gearQuery} onChange={event => setGearQuery(event.target.value)}/></label>}<select aria-label={t(locale, "Catalogue cible")} value={catalogScope} onChange={event => { setCatalogScope(event.target.value); setCategory('Tous'); setHeadrushFiles(null); }}><option value="references">{t(locale, "Références musicales")}</option><option value="native">{t(locale, "Modèles natifs GP-150")}</option><option value="headrush">{t(locale, "Modèles natifs HeadRush")}</option><option value="tone3000">{t(locale, "Contrôles natifs TONE3000")}</option><option value="all">{t(locale, "Tous les modèles")}</option></select><select aria-label={t(locale, "Catégorie")} value={category} onChange={event => {setCategory(event.target.value);setHeadrushFiles(null);}}>{['Tous', ...new Set(scopedEquipment.map(item => item.category))].map(item => <option key={item} value={item}>{t(locale, item)}</option>)}</select></div>
      <p className="muted small-text">{t(locale, "Références générales : illustrations stylisées, sans équivalence matérielle implicite. HeadRush et Valeton : illustrations originales. Le modèle choisi figure sous chaque image.")}</p>
      {headrushFiles ? <HeadRushFiles listing={headrushFiles.listing} equipment={headrushFiles.entry.equipment}
        resources={data?.resources??[]} locale={locale} busy={!!busy}
        insertIssue={equipmentInsertIssue(rig,headrushFiles.entry.equipment,catalogReplaceId,data?.resources??[])}
        onBack={()=>setHeadrushFiles(null)} onAdd={resource=>{addEquipment(headrushFiles.entry,resource);setHeadrushFiles(null);}}/>
      : <><div className="gear-grid">{filteredGear.map(entry => {
        const item=entry.equipment,files=entry.kind==='files';
        const issue=files?undefined:equipmentInsertIssue(rig,item,catalogReplaceId,data?.resources??[]);
        return <article className="gear-card" key={entry.key} data-catalogue-model={entry.label}>
          <div className="gear-visual" style={{ '--gear-color': gearColor(item) } as React.CSSProperties}><PedalArt equipment={item} settings={entry.settings}/><span>{t(locale,item.category)}</span></div>
          <div className="gear-info"><span className="eyebrow">{entry.collection??item.manufacturer}</span><h3>{entry.label}</h3>
            <p>{translateMessage(locale,item.description)}</p>
            <button className="secondary" title={issue?t(locale,issue):undefined}
              disabled={!!busy || (files?client.isDemo():toneFixedChain || (!item.id.startsWith('tone3000:')&&!!issue))}
              onClick={()=>files?browseEquipmentFiles(entry):item.id.startsWith('tone3000:')?importTonePreset():addEquipment(entry)}>
              <Icon name={files?'layers':'plus'} size={15}/>{files?t(locale,'Voir les fichiers'):item.id.startsWith('tone3000:')?t(locale,'Importer un preset pour éditer'):catalogReplaceId?t(locale,'Remplacer le bloc'):t(locale,'Ajouter au rig')}
            </button>{files?<small>{t(locale,'Collection de fichiers')}</small>:issue&&<small>{t(locale,issue)}</small>}
          </div>
        </article>;
      })}</div>
      {!filteredGear.length && <div className="empty-state"><Icon name="search" size={30}/><h3>{t(locale, "Aucune référence trouvée")}</h3><p>{t(locale, "Essayez une autre marque ou catégorie.")}</p></div>}</>}
    </div>;
  }

  const connectionPanel = data && (<section className="connection-panel" aria-label={t(locale, "Connexion directe HeadRush")}>
          <div className="connection-heading"><span className="spark-box"><Icon name="device"/></span><div><h2>{t(locale, "Connexion directe au HeadRush Core")}</h2><p>{t(locale, "RigStudio communique avec le Core sur votre réseau local.")}</p></div><span className={`connection-mode ${data.headrushConnection?.allowWrite ? 'writable' : ''}`}>{data.headrushConnection?.allowWrite ? t(locale, "Écriture autorisée") : t(locale, "Lecture seule")}</span></div>
          <div className="connection-fields"><label className="field">{t(locale, "Adresse du Core")}<input aria-label={t(locale, "Adresse du HeadRush Core")} value={connection.host} onChange={event => updateConnection({ host: event.target.value })} placeholder="192.168.1.36" maxLength={259} spellCheck={false} autoCapitalize="none" autoCorrect="off"/><small>{t(locale, "Adresse IPv4 ou nom réseau, port facultatif. Sans http://, chemin ni adresse IPv6.")}</small></label><div className="connection-permission"><label className="checkbox-line"><input type="checkbox" checked={connection.allowWrite} disabled={client.isDemo()} onChange={event => updateConnection({ allowWrite: event.target.checked })}/><span>{t(locale, "Autoriser RigStudio à écrire sur ce Core")}</span></label><p>{t(locale, "Chaque création ou mise à jour demande ensuite un aperçu et une confirmation. Enregistrer ce réglage ne modifie aucun rig sur l’appareil.")}</p></div></div>
          <div className="connection-actions"><span>{connectionDirty ? t(locale, "Connexion modifiée · à enregistrer") : t(locale, "Connexion enregistrée · révision {p0}", { p0: connection.revision })}</span>{connectionDirty && <button className="text-button" disabled={!!busy} onClick={() => { invalidateHeadRushPreview(); setConnectionDraft(null); }}>{t(locale, "Annuler les modifications")}</button>}<button className="secondary" disabled={!!busy || connectionDirty || !data.headrushConnection?.host || client.isDemo()} onClick={testConnection}><Icon name="refresh" size={15}/>{t(locale, "Tester en lecture seule")}</button><button className="primary" disabled={!!busy || !connectionDirty || !connection.host.trim() || client.isDemo()} onClick={saveConnection}><Icon name="save" size={15}/>{t(locale, "Enregistrer la connexion")}</button></div>
          {data.capabilities.some(value => value.id === 'headrush' && value.recoveryRequired) && <section className="connection-recovery"><h3>{t(locale, "Résultat du précédent envoi à vérifier")}</h3><p>{t(locale, "Un envoi interrompu peut avoir modifié le Core. Vérifiez le résultat sur l’appareil avant de lever le blocage. RigStudio conserve la trace de cet incident.")}</p><button className="secondary" disabled={!!busy || connectionDirty || client.isDemo()} onClick={acknowledgeHeadRush}>{t(locale, "Vérifier le Core et lever le blocage")}</button></section>}
        </section>);

  if (!data) return <main className="startup"><div className="brand-symbol"><Icon name="sliders" size={32}/></div><h1>{'Rig'}<span>{'Studio'}</span></h1><p>{t(locale, "Votre atelier de création sonore.")}</p>{busy ? <div className="loading"><span className="spinner"/>{translateMessage(locale, busy)}</div> : <><p className="error-panel">{translateMessage(locale, error)}</p><button className="primary" onClick={() => void load()}><Icon name="refresh"/>{t(locale, "Réessayer")}</button><button className="text-button" onClick={() => { client.enableDemo(); void load(); }}>{t(locale, "Explorer une démonstration locale")}</button><p className="muted small-text">{t(locale, "Démonstration : données dans ce navigateur uniquement, sans IA ni export vers les appareils.")}</p></>}</main>;

  return <LanguageContext.Provider value={locale}>{busy && aiRunning && <AIProgressOverlay locale={locale} target={aiRunning} provider={data.settings.ai.provider} model={aiModel}/>}<fieldset className="app-controls" disabled={!!busy || reaperBusy} aria-busy={!!busy || reaperBusy}><div className="app-shell">
    {busy && !aiRunning && <div className="operation-overlay" role="status" aria-live="polite" aria-label={translateMessage(locale,busy)}><span className="spinner"/><span>{translateMessage(locale,busy)}</span></div>}
    <aside className="sidebar">
      <a className="brand" href="#" onClick={event => { event.preventDefault(); setView('rigs'); }}><span className="brand-symbol"><Icon name="sliders" size={23}/></span><span>{'Rig'}<span className="brand-light">{'Studio'}</span><small>{t(locale, "YOUR SOUND, DESIGNED.")}</small></span></a>
      <button className="primary new-rig" disabled={!!busy} onClick={() => setCreateRigOpen(true)}><Icon name="plus"/>{t(locale, "Nouveau rig")}</button>
      <span className="nav-label">{t(locale, "ATELIER")}</span>
      <nav aria-label={t(locale, "Navigation principale")}>{([['rigs', 'grid', t(locale, 'Mes rigs')], ['library', 'layers', t(locale, 'Bibliothèque')], ['equipment', 'sliders', t(locale, 'Équipements')], ['resources', 'layers', t(locale, 'NAM & IR')], ['devices', 'device', t(locale, 'Matériel & Logiciel')], ['settings', 'sliders', t(locale, 'Paramètres')]] as const).map(([id, icon, label]) => <button key={id} data-view={id} className={view === id ? 'active' : ''} onClick={() => setView(id)}><Icon name={icon}/><span>{t(locale, label)}</span>{id === 'rigs' && <span className="nav-count">{data.rigs.length}</span>}{id === 'resources' && !!data.resources.length && <span className="nav-count">{data.resources.length}</span>}</button>)}<button data-view="nam3000" className={view === 'nam3000' ? 'active' : ''} onClick={() => setView('nam3000')}><Icon name="spark"/><span>NAM3000</span></button></nav>
      <div className="sidebar-divider"/>
      <div className="library-label"><span className="nav-label">{t(locale, "BIBLIOTHÈQUE")}</span><button className="icon-button" title={t(locale, "Actualiser la bibliothèque")} aria-label={t(locale, "Actualiser la bibliothèque")} disabled={!!busy} onClick={() => void load()}><Icon name="refresh" size={14}/></button></div>
      <label className="search compact"><Icon name="search" size={15}/><input value={query} onChange={event => setQuery(event.target.value)} placeholder={t(locale, "Retrouver un rig…")} aria-label={t(locale, "Chercher dans mes rigs")}/></label>
      <div className="rig-list">{filteredRigs.map(value => <button className={`rig-list-item ${value.id === rig.id ? 'selected' : ''}`} key={value.id} onClick={() => guard(() => loadRig(value))}><span className="mini-wave"><Icon name={value.adaptation ? 'device' : 'music'} size={15}/></span><span><strong>{value.name}</strong><small>{value.adaptation ? t(locale, "{p0} · depuis {p1}", { p0: t(locale, TARGET_LABELS[value.adaptation.target]), p1: value.adaptation.sourceName }) : inferDesignTarget(value) === 'reference' ? t(locale, "Conception générique") : t(locale, "Preset importé")} · {value.blocks.length}{' '}{t(locale, "blocs")}</small></span></button>)}{!filteredRigs.length && <p className="sidebar-empty">{query ? t(locale, "Aucun rig trouvé.") : t(locale, "Vos créations apparaîtront ici.")}</p>}</div>
      <div className="sidebar-bottom"><span className="status-dot"/><div><strong>{client.isDemo() ? t(locale, "Démonstration navigateur") : t(locale, "Bibliothèque locale")}</strong><small>{client.isDemo() ? t(locale, "Stockage navigateur uniquement") : t(locale, "Rigs et ressources sur cet ordinateur")}</small></div></div>
      <small className="app-version" data-app-version={appVersion}>RigStudio · v{appVersion}</small>
    </aside>
    <main className="main">
      <header className="topbar"><div><span className="breadcrumb">{t(locale, "Votre atelier")}</span><span className="slash">/</span><strong>{t(locale, ({ library: t(locale, 'Bibliothèque'), rigs: t(locale, 'Conception de rig'), equipment: t(locale, 'Équipements'), resources: t(locale, 'NAM & IR'), devices: t(locale, 'Matériel & Logiciel'), settings: t(locale, 'Paramètres'), nam3000: 'NAM3000' })[view])}</strong></div><div className="topbar-preferences"><span className={`ai-status ${data.ai.configured || data.ai.manual ? 'ready' : ''}`}><Icon name="spark" size={14}/>{data.ai.configured ? t(locale, "IA · {p0}", { p0: aiModel || data.ai.provider }) : data.ai.manual ? t(locale, "IA manuelle (copier-coller)") : t(locale, "IA non configurée")}</span><LanguageMenu locale={locale} onChange={changeLanguage} disabled={!!busy}/></div></header>
      {client.isDemo() && <div className="demo-banner">{t(locale, "Mode démonstration explicite · aucune synchronisation avec la base de l’application.")}</div>}
      {pendingLaunch && <section className="fretwise-launch" data-fretwise-pending role="status"><div><strong>{t(locale, 'Demande FretWise en attente')}</strong><p>{[pendingLaunch.artist, pendingLaunch.title].filter(Boolean).join(' — ')}</p>{(dirty || launchIdeaDirty || resourceDirty || connectionDirty || settingsDirty) && <small>{t(locale, 'Enregistrez ou annulez vos modifications pour ouvrir cette demande.')}</small>}</div><div className="toolbar"><button className="secondary" data-action="accept-fretwise-launch" disabled={resourceDirty || connectionDirty || settingsDirty || reaperBusy} onClick={() => acceptFretwiseContext(pendingLaunch)}>{t(locale, 'Ouvrir la demande')}</button><button className="icon-button" aria-label={t(locale, 'Fermer')} onClick={() => setPendingLaunch(null)}><Icon name="close"/></button></div></section>}
      {fretwiseContext && <section className="fretwise-launch" data-fretwise-context={fretwiseContext.action}><div><span className="eyebrow">{t(locale, 'Contexte du morceau')}{' · '}{t(locale, 'FretWise')}</span><strong>{[fretwiseContext.artist, fretwiseContext.title].filter(Boolean).join(' — ') || t(locale, 'Mes rigs')}</strong>{fretwiseCreation && <p>{t(locale, 'Contexte prêt. Complétez la description, puis concevez le son.')}</p>}{fretwiseContext.action === 'search' && !filteredRigs.length && <p>{t(locale, 'Aucun rig pour cette recherche. Créez une conception pour ce morceau ou modifiez le filtre.')}</p>}</div><div className="toolbar">{fretwiseContext.action === 'search' && <><button className="secondary" data-action="create-fretwise-song" onClick={createFretwiseSong}>{t(locale, 'Créer pour ce morceau')}</button><button className="text-button" onClick={() => setQuery('')}>{t(locale, 'Afficher tous les rigs')}</button></>}<button className="icon-button" aria-label={t(locale, 'Fermer')} onClick={() => setFretwiseContext(null)}><Icon name="close"/></button></div></section>}
      {view === 'rigs' && fretwiseContext?.filename && <section className="fretwise-launch" data-fretwise-return><div><strong>{t(locale, 'Retour vers FretWise')}</strong><p>{fretwiseLink.connected && fretwiseLink.origin === fretwiseContext.origin ? t(locale, 'RigStudio connecté à cette instance. Envoyez un rig enregistré après vérification.') : t(locale, 'Associez cette instance FretWise depuis Paramètres avant l’envoi.')}</p></div><button className="secondary" data-action="send-fretwise-rig" disabled={!!busy} onClick={shareRigWithFretWise}>{t(locale, 'Envoyer le rig ouvert')}</button></section>}
      {view === 'rigs' && <AIUsageLatest action={aiUsage[0]} locale={locale} error={aiUsageError} onOpen={() => setView('settings')}/>}
      {view==='rigs'&&rigWorkspace==='design'&&<div className="current-document-context"><div><strong>{rig.name}</strong><small>{rigTarget==='reference'?variantLabel:`${TARGET_LABELS[rigTarget]} · ${variantLabel}`}{dirty?` · ${t(locale,'Modifications non enregistrées')}`:''}</small></div><a href="#rig-adaptation">{t(locale,'Comparer les versions')}</a><a href="#rig-workbench">{t(locale,'Modifier la chaîne')}</a></div>}
      {!busy && (error || notice) && <div className={`notification operation-feedback ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'} aria-live={error ? 'assertive' : 'polite'} aria-atomic="true"><Icon name={error ? 'close' : 'check'} size={17}/><span>{translateMessage(locale, error || notice)}</span><button className="icon-button" aria-label={t(locale, "Fermer le message")} onClick={() => { setError(''); setNotice(''); }}><Icon name="close" size={14}/></button></div>}
      {view === 'rigs' && <div className="rig-workspace-bar"><div className="segmented" aria-label={t(locale, 'Espace de création')}><button data-rig-workspace="design" className={rigWorkspace === 'design' ? 'active' : ''} onClick={() => setRigWorkspace('design')}>{t(locale, 'Rigs et presets')}</button><button data-rig-workspace="reaper" className={rigWorkspace === 'reaper' ? 'active' : ''} onClick={() => setRigWorkspace('reaper')}>{t(locale, 'Rigs REAPER')}</button></div><button className="primary" data-action="create-rig" onClick={() => setCreateRigOpen(true)}><Icon name="plus"/>{t(locale, 'Nouveau rig')}</button></div>}
      {view === 'rigs' && rigWorkspace === 'design' && <div className="editor-page">
        {unownedRig && <p className="info-panel">{t(locale, 'Ce rig utilise un appareil non sélectionné dans Paramètres. Il reste consultable et modifiable ; activez cet appareil pour adapter ou exporter vers lui.')}</p>}
        <label className="mobile-library field">{t(locale, "Ouvrir un rig enregistré")}<select value={data.rigs.some(value => value.id === rig.id) ? rig.id : ''} onChange={event => { const value = data.rigs.find(item => item.id === event.target.value); if (value) guard(() => loadRig(value)); }}><option value="">{t(locale, "Sélectionner dans la bibliothèque…")}</option>{data.rigs.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
        <div className="page-heading"><div><span className="eyebrow">{t(locale, "UNE CONCEPTION, PLUSIEURS VERSIONS POUR JOUER")}</span><h1>{t(locale, "Façonnez votre son")}<span className="accent">.</span></h1><p>{t(locale, "Concevez librement. Adaptez une copie. Choisissez le fichier à créer.")}</p></div><button className="secondary" onClick={importRig} disabled={!!busy}><Icon name="download"/>{t(locale, "Importer un rig / preset")}</button></div>
        <nav className="workflow-path" aria-label={t(locale, "Étapes de création")}><a href="#rig-conception" className={rig.blocks.length ? 'done' : 'active'}><b>{rig.blocks.length ? '✓' : 1}</b><span>{t(locale, "Concevoir")}<small>{t(locale, "Son et équipements réels")}</small></span></a><a href="#rig-adaptation" className={familyVariants.length ? 'done' : rig.blocks.length ? 'active' : ''}><b>{familyVariants.length ? '✓' : 2}</b><span>{t(locale, "Adapter")}<small>{t(locale, "Deux variantes éditables par appareil")}</small></span></a><a href="#rig-export" className={familyVariants.length ? 'active' : ''}><b>3</b><span>{t(locale, "Exporter")}<small>{t(locale, "Nom, format et emplacement")}</small></span></a></nav>
        <section id="rig-conception" className="idea-panel" aria-label={t(locale, "Conception générique par intelligence artificielle")}><div className="idea-heading"><span className="spark-box"><Icon name="spark"/></span><div><h2>{t(locale, "1. Concevoir le son")}</h2><p>{t(locale, "Équipements du monde réel, chaîne d’effets et réglages. Aucun appareil imposé.")}</p></div><span className="small-tag">{t(locale, "CONCEPTION GÉNÉRIQUE")}</span></div>
          <div className="idea-controls"><div className="segmented" aria-label={t(locale, "Type de demande")}>{([['sound', t(locale, 'Un son')], ['genre', t(locale, 'Un genre')], ['song', t(locale, 'Une chanson')]] as const).map(([kind, label]) => <button key={kind} className={ideaKind === kind ? 'active' : ''} onClick={() => setIdeaKind(kind)}>{t(locale, label)}</button>)}</div></div>
          <label className="sr-only" htmlFor="sound-description">{t(locale, "Description du son à créer")}</label><textarea id="sound-description" value={idea} onChange={event => setIdea(event.target.value)} placeholder={ideaKind === 'song' ? t(locale, "Titre et artiste, partie du morceau, guitare utilisée…") : ideaKind === 'genre' ? t(locale, "Un blues texan expressif, un post-rock aérien, un funk sec…") : t(locale, "Un son clair chaud et ample, un léger chorus, des répétitions discrètes. Guitare avec simples bobinages…")} rows={3}/>
          {modeSwitch('design')}
          <div className="idea-footer"><span><span className="tiny-dot"/>{inferDesignTarget(rig) !== 'reference' || rig.adaptation ? t(locale, "La version appareil ouverte sera conservée ; une nouvelle conception sera créée.") : rig.blocks.length ? t(locale, "Affiner la conception générique ouverte") : t(locale, "L’IA propose une conception musicale indépendante des appareils")}</span>{designByHand ? <button className="primary" data-action="manual-prepare-design" onClick={prepareManualDesign} disabled={!!busy || !idea.trim()}><Icon name="spark"/>{t(locale, "Préparer le prompt")}<Icon name="arrow" size={16}/></button> : <button className="primary" data-action="ai-design" onClick={generate} disabled={!!busy || !data.ai.configured || !idea.trim()}><Icon name="spark"/>{t(locale, "Concevoir le son")}<Icon name="arrow" size={16}/></button>}</div>
          {manualPanel('design')}
        </section>
        <section id="rig-workbench" className="rig-workbench" aria-label={t(locale, "Éditeur de rig")}><div className="rig-heading"><div className="rig-title"><label className="sr-only" htmlFor="rig-name">{t(locale, "Nom du rig")}</label><input id="rig-name" value={rig.name} onChange={event => updateRig({ name: event.target.value })} maxLength={120}/><span className={`save-indicator ${dirty ? 'dirty' : ''}`}>{dirty ? t(locale, "Modifications non enregistrées") : rig.revision ? t(locale, "Enregistré · r{p0}", { p0: rig.revision }) : t(locale, "Brouillon")}</span></div><div className="toolbar"><button className="icon-button" title={t(locale,'Annuler la modification')} aria-label={t(locale,'Annuler la modification')} disabled={!editHistory.past.length||!!busy} onClick={()=>travelHistory('undo')}>↶</button><button className="icon-button" title={t(locale,'Rétablir la modification')} aria-label={t(locale,'Rétablir la modification')} disabled={!editHistory.future.length||!!busy} onClick={()=>travelHistory('redo')}>↷</button><button className="icon-button" title={t(locale, "Dupliquer le rig")} aria-label={t(locale, "Dupliquer le rig")} onClick={duplicate} disabled={!!busy}><Icon name="copy"/></button><button className="secondary" disabled={!!busy} onClick={() => openExport()}><Icon name="download"/>{t(locale, "Exporter")}</button><>{rigTarget === 'valeton' && ownedDevices.includes('valeton') && <button className="secondary" data-action="send-valeton" disabled={!!busy || !rig.blocks.length} onClick={openValetonSend}><Icon name="device"/>{t(locale, "Envoyer au GP-150")}</button>}</><button className="primary" onClick={save} disabled={!!busy || (!dirty && !!rig.revision)}><Icon name="save"/>{t(locale, "Enregistrer dans la bibliothèque")}</button></div></div>
          <div className="current-version-banner"><Icon name={rigTarget==='reference'?'music':'device'}/><strong>{t(locale,'Version ouverte dans l’éditeur')} : {rigTarget==='reference'?variantLabel:`${TARGET_LABELS[rigTarget]} · ${variantLabel}`}</strong>{rig.adaptation?.preferred && <span className="preferred-badge">★ {t(locale,'Préférée')}</span>}</div>
          {toneFixedChain && <div className="info-panel toolbar reaper-handoff"><span>{t(locale, 'Jouez ce preset TONE3000 sur PC avec vos effets VST et vos scènes MIDI.')}</span><button className="primary" disabled={!!busy || !!toneIssue} onClick={() => { setPendingSourceRig(structuredClone(rig)); setRigWorkspace('reaper'); setView('rigs'); }}><Icon name="device"/>{t(locale, 'Jouer dans REAPER')}</button></div>}
          <ChainWorkspace current={rig} library={data.rigs} target={designTarget} targets={selectableTargets(ownedDevices, designTarget)} selectedId={chainSelections[`${sourceRigId}:${designTarget}`]} activeBlock={activeBlock} equipment={equipment} resources={data.resources} locale={locale} dirty={dirty}
            onTarget={selectChainTarget} onSelect={selectChain} onMove={moveChainBlock} onAdd={() => openCatalog()} canAdd={!toneFixedChain && !(rigTarget==='headrush' && rig.blocks.length>=14) && !(rigTarget==='valeton' && rig.blocks.length>=12)}
            art={(block, gear) => <PedalArt equipment={gear ? {...gear, name:nativeBlockName(block,gear)} : gear} small enabled={block.enabled} settings={block.settings} genericArtKey={block.genericArtKey}/>}/>
          {!!activeRigIssues.length && <ul className="info-panel variant-issues" role="status">{activeRigIssues.map(issue=><li key={issue}>{t(locale,issue)}</li>)}</ul>}
          {hasInheritedValetonSettings&&<div className="info-panel"><p>{t(locale,'Les valeurs récupérées proviennent des sources PRST et sont ajoutées à cette version éditable.')}</p><button className="secondary" disabled={!!busy} onClick={()=>void run('Lecture des réglages du preset donneur',()=>client.resolveValetonSettings(rig),value=>updateRig(value))}><Icon name="sliders"/>{t(locale,'Afficher les réglages hérités')}</button></div>}
          {rig.generationTrace && <div className="info-panel toolbar"><span>{rig.generationTrace.provider} · {rig.generationTrace.model} · {new Date(rig.generationTrace.createdAt).toLocaleString(locale)}</span><button className="text-button" disabled={!!busy} onClick={() => void run('Lecture des choix IA',()=>client.generationReview(rig),setGenerationReview)}><Icon name="search"/>{t(locale, "Consulter les choix IA")}</button><button className="text-button" disabled={!!busy} onClick={() => void run('Export de la trace IA',()=>client.exportGenerationTrace(rig),result=>{if(result)setNotice(result.path);})}><Icon name="download"/>{t(locale, "Exporter la trace complète")}</button></div>}
          {dirty&&rig.generationTrace&&<p className="info-panel">{t(locale,'Modifications locales : la trace IA décrit la proposition initiale.')}</p>}
          {toneFixedChain && <p className="info-panel">{t(locale, "TONE3000 : déplacez les blocs dans leur chaîne source. Contrôles généraux, séparation gauche/droite et inserts restent fixes.")}</p>}
          {!rig.blocks.length && <div className="chain-hint">{t(locale, "Votre chaîne commence ici. Ajoutez un équipement ou laissez l’IA proposer un rig.")}</div>}
          <div className="workbench-detail"><section className="block-settings">{selectedBlock ? <>
            <div className="section-heading"><div><span className="eyebrow">{selectedEquipment?.manufacturer ?? t(locale, "PARAMÈTRES IMPORTÉS")}</span><h2>{selectedBlock.name}</h2></div><div className="toolbar"><label className="toggle-label"><input type="checkbox" checked={selectedBlock.enabled} disabled={selectedBlock.equipmentId === 'tone3000:master' || (!selectedBlock.enabled && selectedBlock.equipmentId.startsWith('valeton:') && !isValetonUsableEquipment(selectedEquipment))} onChange={event => updateBlock(selectedBlock.id, { enabled: event.target.checked })}/><span className="toggle"/>{selectedBlock.enabled ? t(locale, "Actif") : t(locale, "Bypass")}</label><button className="icon-button" disabled={!canMoveBlock(rig,selectedBlock.id,-1)} title={t(locale, "Déplacer avant")} aria-label={t(locale, "Déplacer avant")} onClick={() => moveBlock(selectedBlock.id, -1)}><Icon name="up"/></button><button className="icon-button" disabled={!canMoveBlock(rig,selectedBlock.id,1)} title={t(locale, "Déplacer après")} aria-label={t(locale, "Déplacer après")} onClick={() => moveBlock(selectedBlock.id, 1)}><Icon name="down"/></button><button className="icon-button danger" disabled={toneFixedChain} title={t(locale, "Retirer le bloc")} aria-label={t(locale, "Retirer le bloc")} onClick={() => removeBlock(selectedBlock.id)}><Icon name="trash"/></button></div></div>
            <p className="muted small-text">{translateMessage(locale, selectedEquipment?.description ?? "Les paramètres natifs sont conservés avec le rig.")}</p>
            {canChooseGenericArt && selectedEquipment && <GenericArtPicker key={selectedBlock.id} equipment={selectedEquipment} selected={selectedBlock.genericArtKey} locale={locale} onChange={genericArtKey => updateBlock(selectedBlock.id, {genericArtKey})}/>}
            <div className="native-identity"><span>{t(locale,'Modèle réellement utilisé')}</span><strong>{nativeBlockName(selectedBlock,selectedEquipment)}</strong>{currentBlockResource&&<><span>{currentBlockResource.name}</span><code>{nativeResourceLocation(currentBlockResource,rigTarget)}</code></>}<button className="secondary" disabled={toneFixedChain} title={toneFixedChain?t(locale,'La chaîne TONE3000 se modifie dans le preset source du plugin.'):undefined} onClick={()=>openCatalog(selectedBlock.id)}><Icon name="refresh" size={15}/>{t(locale,'Remplacer le bloc')}</button></div>
            {selectedBlock.equipmentId.startsWith('valeton:') && <label className="field resource-select">{t(locale, "Modèle natif de ce bloc")}<select value={selectedBlock.equipmentId} onChange={event => {
              const replacement = equipment.find(item => item.id === event.target.value);
              if (replacement && isValetonUsableEquipment(replacement)) replaceValetonModel(selectedBlock,replacement);
            }}>{!isValetonUsableEquipment(selectedEquipment) && <option value={selectedBlock.equipmentId} disabled>{selectedEquipment?.valetonModel?.kind.toLowerCase() === 'none' ? t(locale, "Emplacement vide (None)") : t(locale, "Modèle source non qualifié")}{' '}{t(locale, "· choisir un modèle")}</option>}{equipment.filter(item => item.id.startsWith(`valeton:${selectedBlock.equipmentId.split(':')[1]}:`) && isValetonUsableEquipment(item)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><small>{t(locale, "Le modèle choisi doit être présent dans le PRST source ou dans les presets de la banque.")}</small></label>}
            {selectedEquipment?.modelDescriptions && <section className="info-panel" aria-label={t(locale, "Modèle sonore sélectionné")}><strong>{t(locale, "Modèle sonore sélectionné")}</strong>{Object.entries(selectedEquipment.modelDescriptions).filter(([key])=>{
              const condition=selectedEquipment.parameters.find(parameter=>parameter.key===key)?.visibleWhen;
              return !condition||condition.values.includes(selectedBlock.settings[condition.key]);
            }).map(([key, descriptions]) => {
              const value = selectedBlock.settings[key];
              const info = descriptions[String(value)];
              return <div key={key}><b>{typeof value === 'string' ? value : t(locale, "Modèle obligatoire · choisir ci-dessous")}</b>{info && <p className="small-text">{info.description}{info.source && (info.source.startsWith('https://') ? <button className="text-button" onClick={() => void run('Ouverture de la source', () => client.openExternal(info.source!))}>{t(locale, "Source")}</button> : <small> · {info.source}</small>)}</p>}</div>;
            })}</section>}
            {/^(headrush|valeton):/.test(selectedBlock.equipmentId) && <label className="checkbox-line parameter-display"><input type="checkbox" checked={showUnspecified} onChange={event=>setShowUnspecified(event.target.checked)}/>{t(locale,'Afficher les réglages non renseignés')}</label>}
            <div className="parameter-grid">{visibleBlockParameters(selectedBlock,selectedEquipment,showUnspecified)
              .filter(parameter => !selectedBlock.equipmentId.startsWith('tone3000:') || Object.hasOwn(selectedBlock.settings, parameter.key))
              .filter(parameter => !parameter.visibleWhen || parameter.visibleWhen.values.includes(selectedBlock.settings[parameter.visibleWhen.key]))
              .sort((a,b) => Number(!!b.required) - Number(!!a.required)).map(parameter => {
              if (/^(valeton|headrush|tone3000):/.test(selectedBlock.equipmentId) && !Object.hasOwn(selectedBlock.settings, parameter.key)) {
                if (parameter.required && parameter.options) return <label className="parameter required-model" key={parameter.key}><span>{parameter.label} · {t(locale, "Obligatoire")}</span><select value="" onChange={event => updateBlock(selectedBlock.id, {settings:{...selectedBlock.settings,[parameter.key]:event.target.value}})}><option value="" disabled>{t(locale, "Choisir un modèle")}</option>{parameter.options.map(option => <option key={option} value={option}>{option}</option>)}</select></label>;
                if (parameter.required && typeof parameter.default==='boolean') return <label className="parameter required-model" key={parameter.key}><span>{parameter.label} · {t(locale, "Obligatoire")}</span><select value="" onChange={event=>updateBlock(selectedBlock.id,{settings:{...selectedBlock.settings,[parameter.key]:event.target.value==='true'}})}><option value="" disabled>{t(locale, "Choisir un mode")}</option><option value="false">{parameter.booleanLabels?.[0]??t(locale,"Désactivé")}</option><option value="true">{parameter.booleanLabels?.[1]??t(locale,"Activé")}</option></select></label>;
                return <div className="parameter native-omitted" key={parameter.key}><span>{t(locale, parameter.label)}</span><small>{selectedBlock.equipmentId.startsWith('valeton:') ? t(locale, "Valeur native conservée · lecture non qualifiée") : t(locale, "Valeur non renseignée · conservée par l’appareil")}</small>{selectedBlock.equipmentId.startsWith('headrush:') && <button className="text-button" onClick={() => updateBlock(selectedBlock.id, { settings: { ...selectedBlock.settings, [parameter.key]: parameter.default } })}>{t(locale, "Définir explicitement :")}{' '}{String(parameter.default)} {parameter.unit}</button>}</div>;
              }
              return <ParameterInput key={parameter.key} parameter={parameter} value={selectedBlock.settings[parameter.key] ?? parameter.default} onChange={value => updateBlock(selectedBlock.id, { settings: { ...selectedBlock.settings, [parameter.key]: value } })}/>;
            })}</div>
            {(blockResourceKind || selectedBlock.resourceId) && <section className="block-resource-picker" aria-label={t(locale, "Choix du fichier NAM ou IR")}>
              <label className="field resource-select">{toneFixedChain ? t(locale, "Capture du preset source") : t(locale, "Fichier {p0} compatible", { p0: blockResourceKind?.toUpperCase() ?? 'associé' })}
                {!toneFixedChain && <input type="search" aria-label={t(locale, "Rechercher un fichier compatible")} value={blockResourceQuery} onChange={event => setBlockResourceQuery(event.target.value)} placeholder={t(locale, "Rechercher un nom, un rôle, un slot…")}/>}
                <select disabled={toneFixedChain} value={selectedBlock.resourceId ?? ''} onChange={event => chooseBlockResource(selectedBlock,event.target.value)}>
                  <option value="">{toneFixedChain ? t(locale, "Capture embarquée dans le preset source") : t(locale, "Aucune ressource externe")}</option>
                  {selectedBlock.resourceId && !visibleBlockResources.some(resource => resource.id === selectedBlock.resourceId) && <option value={selectedBlock.resourceId} disabled>{currentBlockResource?.name ?? t(locale, "Ressource absente")} · {compatibleBlockResources.some(resource => resource.id === selectedBlock.resourceId) ? t(locale, "hors filtre actuel") : t(locale, "affectation à vérifier")}</option>}
                  {visibleBlockResources.map(resource => <option key={resource.id} value={resource.id}>{resource.name} · {t(locale, RESOURCE_ROLE_LABELS[resourceRole(resource)])}{resourceIsAIEnabled(resource) ? '' : t(locale, " · choix manuel uniquement")}</option>)}
                </select>
              </label>
              {!toneFixedChain && <p className="small-text muted">{selectedEquipment?.id.startsWith('headrush:') || selectedEquipment?.id.startsWith('valeton:') ? t(locale, "Seulement les fichiers compatibles dont vous avez confirmé l’installation sur cet appareil.") : t(locale, "Choix manuel dans le catalogue : une installation devra être confirmée lors de l’adaptation pour un appareil.")}{' '}{t(locale, "Le choix IA reste indépendant.")}</p>}
              {currentBlockResource && <p className="small-text muted">{t(locale, RESOURCE_ROLE_LABELS[resourceRole(currentBlockResource)])}{resourceRole(currentBlockResource) === 'amp_cab' ? t(locale, " : la capture contient déjà le baffle ; aucun second baffle ou IR actif.") : resourceRole(currentBlockResource) === 'unknown' ? t(locale, " : précisez la nature sonore dans la fiche avant une nouvelle sélection IA.") : ''}</p>}
              {!toneFixedChain && <button className="text-button" onClick={() => setView('resources')}>{t(locale, "Gérer les fichiers et leurs installations")}<Icon name="arrow" size={14}/></button>}
            </section>}
          </> : <div className="settings-empty"><Icon name="sliders" size={28}/><h3>{t(locale, "Chaque détail compte")}</h3><p>{t(locale, "Sélectionnez un bloc pour régler ses paramètres, le déplacer ou lui associer un NAM / IR.")}</p></div>}</section>
          <aside className="rig-notes"><div className="section-heading"><h3>{t(locale, "Intentions & notes")}</h3><Icon name="music" size={17}/></div><label className="field">{t(locale, "Description")}<textarea rows={3} value={rig.description} onChange={event => updateRig({ description: event.target.value })} placeholder={t(locale, "Caractère, dynamique, guitare, contexte…")}/></label><label className="field">{t(locale, "Étiquettes")}<input value={rig.tags.join(', ')} onChange={event => updateRig({ tags: event.target.value.split(',').map(tag => tag.trim()) })} onBlur={() => updateRig({ tags: rig.tags.filter(Boolean) })} placeholder={t(locale, "Blues, lead, Stratocaster")}/></label><label className="field">{t(locale, "Notes de jeu & de réglage")}<textarea rows={4} value={rig.notes} onChange={event => updateRig({ notes: event.target.value })} placeholder={t(locale, "Attaque, volume guitare, points à vérifier à l’écoute…")}/></label>{rig.native && <p className="native-badge"><Icon name="device" size={15}/>{t(locale, "Source PRST GP-150 · slot")}{' '}{rig.native.slot}</p>}{rig.revision > 0 && <button className="text-button danger" disabled={!!busy} onClick={() => deleteRig(rig)}><Icon name="trash" size={14}/>{t(locale, "Supprimer de la bibliothèque")}</button>}</aside></div>
        </section>
        <section id="rig-adaptation" className="workflow-panel"><div className="section-heading"><div><span className="eyebrow">{t(locale, "UNE NOUVELLE VERSION, ORIGINAL CONSERVÉ")}</span><h2>{t(locale, "2. Adapter à votre équipement")}</h2></div><Icon name="device" size={24}/></div><p>{t(locale, "RigStudio enregistre la conception ouverte, puis crée une copie avec les modèles et réglages compatibles. Cette adaptation reste liée à son original dans la bibliothèque.")}</p>
          {modeSwitch('adaptation')}
          <div className="adaptation-actions"><label className="field">{t(locale, "Équipement cible")}<select value={designTarget} disabled={!ownedDevices.length} onChange={event => selectChainTarget(event.target.value as Target)}>{ownedDevices.map(id => <option key={id} value={id}>{t(locale, TARGET_LABELS[id])}</option>)}</select></label>{adaptationByHand ? <>{designTarget !== 'tone3000' && <label className="field">{t(locale, "Variante")}<select value={manualVariant} data-action="manual-variant" onChange={event => setManualVariant(event.target.value as 'internal'|'nam')}><option value="internal">{t(locale, "Modèles internes")}</option><option value="nam">{t(locale, "Captures NAM")}</option></select></label>}<button className="primary" data-action="manual-prepare-adaptation" disabled={!!busy || !ownedDevices.includes(designTarget) || !rig.blocks.length || (designTarget === 'tone3000' && !rig.toneNative)} onClick={() => prepareManualAdaptation(designTarget)}><Icon name="spark"/>{t(locale, "Préparer le prompt")}</button></> : <>{designTarget !== 'tone3000' && <label className="field">{t(locale, "Versions à créer")}<select value={apiVariant} data-action="api-variant" onChange={event => setApiVariant(event.target.value as 'both'|'internal'|'nam')}><option value="both">{t(locale, "Les deux, à comparer")}</option><option value="internal">{t(locale, "Modèles internes")}</option><option value="nam">{t(locale, "Captures NAM")}</option></select></label>}<button className="primary" data-action="ai-adaptation" disabled={!!busy || !ownedDevices.includes(designTarget) || !data.ai.configured || !rig.blocks.length || (designTarget === 'tone3000' && !rig.toneNative)} onClick={() => adaptForDevice(designTarget)}><Icon name="spark"/>{t(locale, designTarget==='tone3000'?'Créer la version TONE3000':apiVariant==='both'?'Créer les deux variantes':'Créer cette version')}</button></>}</div>
          {manualPanel('adaptation')}
          {canRefreshResearch && <label className="checkbox-line"><input type="checkbox" data-action="refresh-adaptation-research" checked={refreshAdaptationResearch} disabled={!!busy} onChange={event=>setRefreshAdaptationResearch(event.target.checked)}/><span>{t(locale,'Actualiser les sources musicales (coût supplémentaire)')}</span></label>}
          <AdaptationComparison locale={locale} target={designTarget} rigs={familyVariants} current={rig} equipment={equipment} resources={data.resources} unavailable={variantFailures?.sourceRigId===sourceRigId&&variantFailures.target===designTarget?variantFailures.unavailable:[]} busy={!!busy} onPreferred={preferVariant} onSelect={value=>guard(()=>{loadRig(value);requestAnimationFrame(()=>document.getElementById('rig-workbench')?.scrollIntoView({behavior:'smooth',block:'start'}));})}/>
          {!ownedDevices.length && <p className="info-panel">{t(locale, 'Sélectionnez vos appareils dans Paramètres pour créer une adaptation.')}</p>}
          {!rig.blocks.length && <p className="small-text muted">{t(locale, "Commencez par concevoir un son ou ajoutez des équipements à votre rig.")}</p>}
          {designTarget === 'valeton' && <details className="advanced-sources"><summary>{t(locale, 'Source PRST de ce rig')}</summary>{sourceControls()}</details>}{designTarget === 'tone3000' && toneSourceControls()}{designTarget === 'headrush' && <p className="small-text muted">{t(locale, "La création de la copie utilise le catalogue HeadRush. La connexion au Core et la confirmation d’envoi interviennent ensuite, séparément.")}</p>}
        </section>
        <section id="rig-export" className="workflow-panel export-stage"><div><span className="eyebrow">{t(locale, "VOTRE VERSION PRÊTE À PARTAGER OU À CHARGER")}</span><h2>{t(locale, "3. Exporter ou envoyer")}</h2><p>{t(locale, "PDF ou JSON pour toute conception. Fichier appareil depuis la version adaptée, avec son nom d’export et, pour le GP-150, le slot de preset choisi de 0 à 199.")}</p></div><div className="export-stage-actions"><button className="secondary" disabled={!!busy || !rig.blocks.length} onClick={() => openExport()}><Icon name="download"/>{t(locale, "Choisir l’export")}</button>{rigTarget === 'valeton' && ownedDevices.includes('valeton') && <button className="primary" data-action="send-valeton-stage" disabled={!!busy || !rig.blocks.length} onClick={openValetonSend}><Icon name="device"/>{t(locale, "Envoyer au GP-150")}</button>}</div></section>
        <footer className="editor-foot"><span>{t(locale, "Concevoir · Adapter · Exporter")}</span><span>{t(locale, "Les réglages sont un point de départ musical, à ajuster à votre guitare et votre écoute.")}</span></footer>
      </div>}
      {view === 'library' && <LibraryManager locale={locale} rigs={data.rigs} resources={data.resources} busy={!!busy} onDelete={deleteLibraryItems} onOpen={value => guard(() => loadRig(value))}/>}
      {view === 'equipment' && GearBrowser({})}
      {view === 'nam3000' && <div className="page-content"><Tone3000Search locale={locale} onResourcesChanged={resourcesChanged} onOpenSettings={() => setView('settings')} onBack={() => setView('resources')} onTransferBusyChange={working => setBusy(working ? 'Transfert du fichier NAM' : '')}/></div>}
      {view === 'resources' && <div className="page-content"><div className="page-heading"><div><span className="eyebrow">{t(locale, "VOTRE COLLECTION SONORE")}</span><h1>{t(locale, "Catalogue NAM & IR")}</h1><p>{t(locale, "Retrouvez vos fichiers, choisissez ceux que l’IA peut utiliser, puis indiquez où ils sont installés.")}</p></div><div className="export-stage-actions"><button className="primary" onClick={importLocalResources}><Icon name="plus"/>{t(locale, "Importer des fichiers NAM / WAV")}</button>{ownedDevices.includes('valeton') && <button className="secondary" data-action="upload-valeton-resource" disabled={!!busy} onClick={openValetonResourceUpload}><Icon name="device"/>{t(locale, "Installer un fichier sur le GP-150")}</button>}{ownedDevices.includes('valeton') && <button className="secondary danger" data-action="delete-valeton-resource" disabled={!!busy} onClick={openValetonResourceDelete}><Icon name="trash"/>{t(locale, "Supprimer un fichier du GP-150")}</button>}</div></div>
        <button className="primary" data-open-nam3000 onClick={() => setView('nam3000')}>NAM3000</button>
        <NamCalibrationPanel locale={locale} resources={data.resources} report={namCalibrationReport}
          onRefresh={refreshNamCalibration} busy={!!busy || client.isDemo()}/>
        <ResourceAuditPanel locale={locale} report={resourceAuditReport} busy={!!busy || client.isDemo()}
          onAudit={auditResourceLibrary} onOpenLibrary={client.resourceAuditOpenLibrary} onAddFolder={client.resourceAuditAddFolder}/>
        <form className="tone-import" onSubmit={event => { event.preventDefault(); void run('Lecture des métadonnées TONE3000', () => client.importTone(toneUrl), resource => { setData(previous => previous ? { ...previous, resources: [resource, ...previous.resources.filter(item => item.id !== resource.id)] } : previous); setResourceEdit(structuredClone(resource)); setToneUrl(''); }); }}><div className="spark-box"><Icon name="link"/></div><label className="field"><span>{t(locale, "Ajouter depuis TONE3000")}</span><input type="url" required value={toneUrl} onChange={event => setToneUrl(event.target.value)} placeholder={t(locale, "https://www.tone3000.com/tones/soldano-slo100-90311")}/></label><button className="primary" disabled={!!busy || !toneUrl.trim()} type="submit"><Icon name="plus"/>{t(locale, "Importer la fiche")}</button></form>
        <div className="resource-principles"><p><strong>{t(locale, "Choix IA")}</strong>{' '}{t(locale, "Autorise la ressource pour concevoir un son, un genre ou une chanson. Votre préférence sera prise en compte ; ce n’est pas une mesure de qualité sonore.")}</p><p><strong>{t(locale, "Installation confirmée")}</strong>{' '}{t(locale, "Vous avez chargé le fichier dans l’appareil et vérifié son slot ou son chemin. Importer une fiche ou un fichier ici ne l’installe pas dans un appareil.")}</p></div>
        <div className="resource-filters" aria-label={t(locale, "Filtres du catalogue NAM et IR")}>
          <label className="search"><Icon name="search"/><input type="search" aria-label={t(locale, "Rechercher dans le catalogue NAM et IR")} placeholder={t(locale, "Nom, ampli, baffle, créateur, slot, fichier…")} value={resourceFilters.query} onChange={event => setResourceFilters({ ...resourceFilters, query: event.target.value })}/></label>
          <label className="field">{t(locale, "Type")}<select value={resourceFilters.kind} onChange={event => setResourceFilters({ ...resourceFilters, kind: event.target.value as ResourceFilters['kind'] })}><option value="all">{t(locale, "Tous les types")}</option><option value="nam">{t(locale, "NAM")}</option><option value="ir">{t(locale, "IR / WAV")}</option><option value="snaptone">{'SnapTone'}</option><option value="unknown">{t(locale, "À vérifier")}</option></select></label>
          <label className="field">{t(locale, "Rôle sonore")}<select value={resourceFilters.role} onChange={event => setResourceFilters({ ...resourceFilters, role: event.target.value as ResourceFilters['role'] })}><option value="all">{t(locale, "Tous les rôles")}</option>{Object.entries(RESOURCE_ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{t(locale, label)}</option>)}</select></label>
          <label className="field">{t(locale, "Appareil")}<select value={resourceFilters.target} onChange={event => setResourceFilters({ ...resourceFilters, target: event.target.value as ResourceFilters['target'] })}><option value="all">{t(locale, "Tous les appareils")}</option>{Object.entries(TARGET_LABELS).map(([value, label]) => <option key={value} value={value}>{t(locale, label)}</option>)}</select></label>
          <label className="field">{t(locale, "Installation")}<select value={resourceFilters.installation} onChange={event => setResourceFilters({ ...resourceFilters, installation: event.target.value as ResourceFilters['installation'] })}><option value="all">{t(locale, "Tous les états")}</option><option value="confirmed">{t(locale, "Confirmée par vous")}</option><option value="unconfirmed">{t(locale, "À vérifier")}</option><option value="none">{t(locale, "Aucun emplacement")}</option></select></label>
          <label className="field">{t(locale, "Choix IA")}<select value={resourceFilters.ai} onChange={event => setResourceFilters({ ...resourceFilters, ai: event.target.value as ResourceFilters['ai'] })}><option value="all">{t(locale, "Tous les choix")}</option><option value="enabled">{t(locale, "Retenu pour l’IA")}</option><option value="disabled">{t(locale, "Écarté de l’IA")}</option></select></label>
        </div>
        <div className="resource-table-toolbar"><span>{filteredResources.length} / {data.resources.length}{' '}{t(locale, "fichiers affichés")}</span><button className="text-button" onClick={() => setResourceFilters({ ...EMPTY_RESOURCE_FILTERS })}>{t(locale, "Réinitialiser les filtres")}</button><div><button className="secondary" disabled={!filteredResources.some(resource => resource.kind !== 'snaptone' && !resourceIsAIEnabled(resource))} onClick={() => setResourcesAI(filteredResources, true)}>{t(locale, "Retenir les résultats pour l’IA")}</button><button className="secondary" disabled={!filteredResources.some(resource => resourceIsAIEnabled(resource))} onClick={() => setResourcesAI(filteredResources, false)}>{t(locale, "Écarter les résultats de l’IA")}</button></div></div>
        <div className="resource-table-scroll"><table className="resource-table"><thead><tr><th scope="col">{t(locale, "Fichier / référence")}</th><th scope="col">{t(locale, "Type & rôle")}</th><th scope="col">{t(locale, "Utiliser pour conception IA")}</th><th scope="col">{t(locale, "Installations déclarées")}</th><th scope="col"><span className="sr-only">{t(locale, "Actions")}</span></th></tr></thead><tbody>{filteredResources.map(resource => <tr key={resource.id} data-resource-id={resource.id}>
          <td><button className="resource-title" onClick={() => setResourceEdit(structuredClone(resource))}>{resource.name}</button><small>{resource.localFile ? resource.localFile.fileName : resource.creator || (resource.url ? t(locale, 'Fiche TONE3000') : t(locale, 'Inventaire enregistré'))}</small><span className="resource-origin">{resource.localFile ? t(locale, "Fichier conservé localement") : resource.url ? t(locale, "Lien TONE3000 · téléchargement manuel") : t(locale, "Référence sans fichier local")}</span></td>
          <td><span className={`resource-type ${resource.kind}`}>{resource.kind === 'unknown' ? t(locale, "À VÉRIFIER") : resource.kind.toUpperCase()}</span><small className={resourceRole(resource) === 'unknown' ? 'needs-review' : ''}>{t(locale, RESOURCE_ROLE_LABELS[resourceRole(resource)])}</small></td>
          <td><label className="checkbox-line resource-ai"><input type="checkbox" checked={resourceIsAIEnabled(resource)} disabled={resource.kind === 'snaptone'} aria-label={t(locale, "Utiliser {p0} pour conception IA", { p0: resource.name })} onChange={event => setResourcesAI([resource], event.target.checked)}/><span>{resourceIsAIEnabled(resource) ? t(locale, "Retenu pour l’IA") : t(locale, "Écarté de l’IA")}</span></label>{resourceIsAIEnabled(resource) && resourceRole(resource) === 'unknown' && <small className="needs-review">{t(locale, "Rôle à préciser avant sélection IA")}</small>}{resourceRoleIssue(resource) && <small className="needs-review">{translateMessage(locale, resourceRoleIssue(resource))}</small>}{resource.kind === 'snaptone' && <small className="needs-review">{t(locale, "SnapTone inventorié ; création de rigs avec ce format non disponible.")}</small>}</td>
          <td><div className="resource-installations">{resource.bindings.map(binding => <button key={binding.target} className={binding.confirmed ? 'confirmed' : 'unconfirmed'} onClick={() => setResourceEdit(structuredClone(resource))}><strong>{binding.confirmed ? t(locale, "✓ Confirmée") : t(locale, "À vérifier")} · {t(locale, TARGET_LABELS[binding.target])}</strong><span>{translateMessage(locale, bindingLocation(binding))}</span></button>)}{!resource.bindings.length && <span className="muted small-text">{t(locale, "Aucun emplacement déclaré")}</span>}</div></td>
          <td><button className="secondary" onClick={() => setResourceEdit(structuredClone(resource))}><Icon name="sliders" size={15}/>{t(locale, "Fiche")}</button></td>
        </tr>)}</tbody></table></div>
        {!filteredResources.length && <div className="empty-state"><Icon name="layers" size={38}/><h2>{data.resources.length ? t(locale, "Aucun fichier dans ces filtres") : t(locale, "Votre collection commence ici")}</h2><p>{data.resources.length ? t(locale, "Modifiez la recherche ou réinitialisez les filtres.") : t(locale, "Importez des fichiers NAM / WAV, collez une URL TONE3000 ou reprenez un inventaire existant.")}</p></div>}
        <details className="advanced-sources legacy-import"><summary>{t(locale, "Reprendre un ancien inventaire Studio")}</summary><p className="muted small-text">{t(locale, "Importe les fiches et emplacements déclarés. Vérifiez séparément leur installation sur vos appareils.")}</p><button className="secondary" disabled={!!busy} onClick={importLegacyResources}><Icon name="download" size={15}/>{t(locale, "Importer un inventaire Studio")}</button></details>
      </div>}
      <div hidden={view !== 'devices' && !(view === 'rigs' && rigWorkspace === 'reaper')} className="page-content hardware-page">
        <div hidden={view !== 'devices'}>
          <div className="page-heading"><div><span className="eyebrow">{t(locale, 'UNE CONCEPTION, PLUSIEURS DESTINATIONS')}</span><h1>{t(locale, 'Matériel & Logiciel')}</h1><p>{t(locale, 'Vos appareils, vos plugins et votre studio PC.')}</p></div><button className="secondary" disabled={!!busy || connectionDirty} onClick={testConnection}><Icon name="refresh"/>{t(locale, 'Actualiser')}</button></div>
          <HardwareOverview data={data} locale={locale} selected={hardwarePanel} onSelect={openHardware}/>
          <ResourceAuditPanel locale={locale} report={resourceAuditReport} busy={!!busy || client.isDemo()}
            onAudit={auditResourceLibrary} onOpenLibrary={client.resourceAuditOpenLibrary} onAddFolder={client.resourceAuditAddFolder}/>
          <section id="hardware-manager" className="hardware-manager" aria-label={t(locale, 'Gestion de la destination')}>
            <div className="section-heading"><h2>{hardwarePanel === 'reaper' ? 'REAPER' : hardwarePanel === 'headrush' ? 'HeadRush Core' : t(locale, TARGET_LABELS[hardwarePanel])}</h2><button className="text-button" onClick={() => { setView('rigs'); setRigWorkspace(hardwarePanel === 'reaper' ? 'reaper' : 'design'); }}>{t(locale, 'Retour à Mes rigs')}<Icon name="arrow"/></button></div>
            {hardwarePanel !== 'reaper' && <div className="hardware-tabs" aria-label={t(locale, 'Gestion de la destination')}>{(['content', 'connection', 'transfer'] as const).map(section => <button key={section} data-device-section={section} className="secondary" aria-pressed={hardwareSection === section} onClick={() => setHardwareSection(section)}>{t(locale, section === 'content' ? 'Contenu' : section === 'connection' ? hardwarePanel === 'tone3000' ? 'Configuration' : 'Connexion' : hardwarePanel === 'tone3000' ? 'Export' : 'Transfert')}</button>)}</div>}
            {(hardwarePanel === 'headrush' && hardwareSection === 'connection' ? (['headrush'] as Target[]) : ownedDevices).filter(id => id === hardwarePanel).map(id => {
          const capability = data.capabilities.find(item => item.id === id);
          const files = deviceResources(data.resources, id);
          const fileList = (entries: typeof files.confirmed) => <ul className="device-file-list">{entries.map(({ resource, binding }) => <li key={resource.id}><button onClick={() => setResourceEdit(structuredClone(resource))}><strong>{resource.name}</strong><span>{resource.kind.toUpperCase()} · {t(locale, RESOURCE_ROLE_LABELS[resourceRole(resource)])}</span><small>{translateMessage(locale, bindingLocation(binding))}</small><small>{resourceIsAIEnabled(resource) ? t(locale, "Retenu pour l’IA") : t(locale, "Écarté de l’IA")}</small></button></li>)}</ul>;

          const fileSection = (<section className="device-files"><h3>{t(locale, "Installations confirmées")}{' '}<span>{files.confirmed.length}</span></h3><p>{t(locale, id === 'valeton' ? "Déclarées par vous ou relevées sur le GP-150. Actualisez sa connexion pour vérifier les installations." : "Déclarées et confirmées par vous. La connexion ne détecte pas automatiquement ces fichiers.")}</p>{files.confirmed.length ? fileList(files.confirmed) : <p className="muted">{t(locale, "Aucun fichier confirmé pour cet appareil.")}</p>}
              <details><summary>{t(locale, "À vérifier ·")}{' '}{files.unconfirmed.length}</summary>{files.unconfirmed.length ? fileList(files.unconfirmed) : <p className="muted">{t(locale, "Aucun emplacement en attente.")}</p>}</details>
              {id === 'tone3000' && <p>{t(locale, "Les captures d’un preset source restent intégrées au preset. Cette liste documente votre bibliothèque ; leur remplacement automatique n’est pas disponible.")}</p>}
              <button className="text-button" onClick={() => { setResourceFilters({ ...EMPTY_RESOURCE_FILTERS, target: id }); setView('resources'); }}>{t(locale, "Gérer les fichiers de cet appareil")}<Icon name="arrow" size={14}/></button>
            </section>);
              return <div key={id} data-device-id={id} className="hardware-detail">
                {id !== 'valeton' && <p className="small-text muted">{translateMessage(locale, capability?.detail ?? 'Disponibilité à vérifier sur cet ordinateur.')}</p>}
                {hardwareSection === 'content' && <>
                  {id !== 'valeton' && <div className="export-stage-actions"><button className="secondary" onClick={() => openExport(id)}>{t(locale, 'Préparer le rig ouvert')}<Icon name="arrow" size={16}/></button>{id === 'tone3000' && <button className="primary" onClick={importTonePreset}>{t(locale, 'Importer un preset .t3kpreset')}</button>}</div>}
                  {id === 'tone3000' && <div className="hardware-preset-list">{data.rigs.filter(value => value.toneNative).map(value => <button className="secondary" key={value.id} onClick={() => guard(() => loadRig(value))}>{value.name}<Icon name="arrow" size={14}/></button>)}</div>}
                  {id === 'valeton' ? <details className="advanced-sources"><summary>{t(locale, 'Installations confirmées')} · {files.confirmed.length}</summary>{fileSection}</details> : fileSection}
                </>}
                {hardwareSection === 'connection' && id === 'headrush' && connectionPanel}
                {hardwareSection === 'connection' && id === 'tone3000' && <div className="export-stage-actions"><button className="secondary" onClick={testConnection}>{t(locale, 'Actualiser')}</button><button className="secondary" onClick={importTonePreset}>{t(locale, 'Importer un preset .t3kpreset')}</button></div>}
                {hardwareSection === 'connection' && id === 'valeton' && valetonReferencePanel()}
                {hardwareSection === 'transfer' && id !== 'valeton' && <><p>{t(locale, 'Rig ouvert : {p0}', { p0: rig.name })}</p><button className="primary" onClick={() => openExport(id)}>{t(locale, 'Préparer le rig ouvert')}<Icon name="arrow" size={16}/></button></>}
              </div>;
            })}
          </section>
        </div>
        {ownedDevices.includes('valeton') && <div hidden={view !== 'devices' || hardwarePanel !== 'valeton'} className="hardware-native-panel" data-valeton-send-workflow>
        <ValetonBluetoothPanel section={hardwareSection === 'connection' ? 'connection' : hardwareSection === 'transfer' ? 'transfer' : 'content'} locale={locale} busy={!!busy} rig={rig} initialInventory={data.valetonInventory}
          onSynced={(resources, inventory) => setData(previous => previous ? { ...previous, resources, valetonInventory: inventory } : previous)}
          testIssue={rigTarget !== 'valeton' ? t(locale, 'Ouvrez une adaptation GP-150 avant de tester son envoi.') : valetonIssue || activeRigIssues[0]}
          run={run} guard={guard} confirm={setConfirm} onOpen={async value => { loadRig(value, true); }}/>
        </div>}
        <div hidden={!((view === 'devices' && hardwarePanel === 'reaper') || (view === 'rigs' && rigWorkspace === 'reaper'))} className="hardware-reaper-panel"><ReaperWorkspace locale={locale} active={(view === 'devices' && hardwarePanel === 'reaper') || (view === 'rigs' && rigWorkspace === 'reaper')} toneRigs={data.rigs} pendingSourceRig={pendingSourceRig} onSourceConsumed={() => setPendingSourceRig(null)} onImportTonePreset={importTonePresetForReaper} mode={view === 'devices' ? 'equipment' : 'rigs'} onOpenEquipment={() => openHardware('reaper', 'connection')} onOpenRigs={() => { setRigWorkspace('reaper'); setView('rigs'); }} onPendingChange={setReaperBusy}/></div>
      </div>
      <div hidden={view !== 'settings'}><SettingsPage locale={locale} settings={data.settings} credentials={data.aiCredentials} onSave={saveSettings} onLanguage={changeLanguage} onCredentials={credentialsChanged} onDirty={setSettingsDirty} onResourcesChanged={resourcesChanged} fretwiseLink={fretwiseLink} onFretwiseConnect={connectFretWise} onFretwiseDisconnect={disconnectFretWise} suggestedFretwiseOrigin={fretwiseContext?.origin || pendingLaunch?.origin || ''} connection={<button className="secondary" onClick={() => openHardware('headrush', 'connection')}>{t(locale, 'Connexion directe au HeadRush Core')}<Icon name="arrow"/></button>} usage={<AIUsagePanel actions={aiUsage} locale={locale} error={aiUsageError} onRefresh={refreshAIUsage} disabled={!!busy || usageRefreshing}/>}/></div>
    </main>
    {createRigOpen && <Modal title={t(locale, 'Créer un rig')} onClose={() => setCreateRigOpen(false)}><div className="modal-body rig-create-choices">
      <button className="export-choice" data-create-rig="reference" onClick={() => { setCreateRigOpen(false); guard(() => loadRig(localizedNewRig(locale), true, true)); }}><Icon name="music"/><span><strong>{t(locale, 'Conception et rig appareil')}</strong><small>{t(locale, 'Concevoir un son, puis adapter à votre équipement.')}</small></span><Icon name="arrow"/></button>
      <button className="export-choice" data-create-rig="reaper" onClick={() => { setCreateRigOpen(false); setRigWorkspace('reaper'); setView('rigs'); }}><Icon name="device"/><span><strong>{t(locale, 'Créer un rig REAPER')}</strong><small>{t(locale, 'Projet PC, plugins, scènes et sauvegarde locale.')}</small></span><Icon name="arrow"/></button>
      <button className="export-choice" data-create-rig="tone3000" onClick={() => { setCreateRigOpen(false); importTonePreset(); }}><Icon name="sliders"/><span><strong>{t(locale, 'Créer un rig TONE3000')}</strong><small>{t(locale, 'Partir d’un preset .t3kpreset et conserver ses captures.')}</small></span><Icon name="arrow"/></button>
    </div></Modal>}
    {catalogOpen && <Modal title={t(locale, catalogReplaceId?'Remplacer le bloc':'Ajouter un équipement')} wide onClose={() => {setCatalogOpen(false);setCatalogReplaceId(undefined);}}>{GearBrowser({ modal: true })}</Modal>}
    {exportOpen && <Modal title={t(locale, "3. Créer le fichier d’export")} onClose={() => { invalidateHeadRushPreview(); setExportOpen(false); }}>
      <div className="modal-body">
        <p className="muted">« {rig.name} » · {rig.blocks.length}{' '}{t(locale, "blocs. L’export utilise les réglages actuellement ouverts")}{dirty ? t(locale, ", même non enregistrés") : ''}.</p>
        <RigExportSummary rig={rig} equipment={equipment} resources={data.resources} locale={locale}/>{rigTarget === 'valeton' && ownedDevices.includes('valeton') && <button className="primary full-width" data-action="send-valeton-export" disabled={!!busy} onClick={openValetonSend}><Icon name="device"/>{t(locale, "Envoyer au GP-150 en Bluetooth")}</button>}
        <ExportHistoryPanel rig={rig} locale={locale} refreshKey={exportHistoryKey}/>
        <div className="export-options">
          <button className="export-choice" disabled={!!busy} onClick={() => { invalidateHeadRushPreview(); void run('Export PDF', () => client.exportPdf(rig), result => { if (result){setNotice(result.message??`PDF exporté : ${result.path}`);setExportHistoryKey(value=>value+1);} }); }}><Icon name="download"/><span><strong>{t(locale, "Fiche PDF")}</strong><small>{t(locale, "Description, chaîne et tous les réglages")}</small></span><Icon name="arrow"/></button>
          <button className="export-choice" disabled={!!busy} onClick={() => { invalidateHeadRushPreview(); void run('Export JSON', () => client.exportJson(rig), result => { if (result){setNotice(result.message??`Rig exporté : ${result.path}`);setExportHistoryKey(value=>value+1);} }); }}><Icon name="layers"/><span><strong>{t(locale, "RigStudio JSON")}</strong><small>{rig.toneNative ? t(locale, "Référence locale · captures exclues du JSON") : t(locale, "Fichier éditable et réimportable")}</small></span><Icon name="arrow"/></button>
        </div>
        <div className="divider"/><h3>{t(locale, "Fichier pour un appareil")}</h3>
        <label className="field">{t(locale, "Destination")}<select value={target} onChange={event => { invalidateHeadRushPreview(); setTarget(event.target.value as Target); setTargetSlot(''); if(event.target.value==='valeton')setTargetName(valetonPresetName(rig.name,rig.adaptation?.variant)); else if (event.target.value === 'headrush') setTargetName(headrushRigName(rig.name,rig.adaptation?.variant)); else if (target === 'headrush') setTargetName(event.target.value === 'tone3000' ? t(locale, "{p0} - copie", { p0: rig.name.slice(0, 110) }) : rig.name); else if (event.target.value === 'tone3000' && targetName === rig.name) setTargetName(t(locale, "{p0} - copie", { p0: rig.name.slice(0, 110) })); }}>{selectableTargets(ownedDevices, target).map(id => <option key={id} value={id} disabled={!ownedDevices.includes(id)}>{t(locale, TARGET_LABELS[id])}{!ownedDevices.includes(id) ? ` · ${t(locale, 'Non possédé')}` : ''}</option>)}</select></label>
        {!ownedDevices.includes(target) && <p className="info-panel">{t(locale, 'Activez cet appareil dans Paramètres pour créer un fichier destiné à cet équipement. Les exports PDF et JSON restent disponibles.')}</p>}
        <label className="field">{t(locale, "Format de préparation")}<select value={deviceFormat} onChange={event => { invalidateHeadRushPreview(); setDeviceFormat(event.target.value as 'native' | 'transfer'); }}><option value="native">{target === 'tone3000' ? t(locale, "Preset TONE3000 (.t3kpreset)") : t(locale, "Fichier natif — modèles compatibles requis")}</option><option value="transfer">{target === 'tone3000' ? t(locale, "Fiche PDF de réglages") : t(locale, "Fiche de transfert manuel — tous les rigs")}</option></select></label>
        <label className="field">{t(locale, "Nom du rig exporté")}<input value={targetName} onChange={event => { invalidateHeadRushPreview(); setTargetName(event.target.value); }} maxLength={valetonNativeExport ? 8 : 120}/>{valetonNativeExport && <small>{t(locale, "1 à 8 caractères sans accent. Le nom du rig dans la bibliothèque reste inchangé.")}</small>}{target === 'headrush' && <small>{t(locale, "Nom sur le Core :")}{' '}<strong>{headrushRigName(targetName)}</strong>{' '}{t(locale, "· 32 caractères maximum, préfixe #RS inclus. Le titre de la bibliothèque reste inchangé.")}</small>}</label>
        {valetonNativeExport && <label className="field">{t(locale, "Slot de preset GP-150 (0 à 199) · obligatoire")}<input type="number" required min="0" max="199" step="1" placeholder={t(locale, "Choisir un slot, par exemple 105")} value={targetSlot} onChange={event => setTargetSlot(event.target.value)}/><small>{t(locale, "Emplacement où enregistrer le nouveau rig lors du chargement du PRST. Ce choix est distinct des références de modèles et des slots NAM / IR.")}</small></label>}
        {valetonNativeExport && <>{sourceControls()}{valetonIssue && <div className="source-required"><p>{translateMessage(locale, valetonIssue)}</p><button className="secondary full-width" disabled={!!busy} onClick={() => showAdaptation('valeton')}><Icon name="arrow" size={15}/>{t(locale, "Étape 2 · adapter au GP-150")}</button></div>}</>}
        {toneNativeExport && <>{toneIssue && <div className="source-required"><p>{translateMessage(locale, toneIssue)}</p><button className="secondary full-width" disabled={!!busy} onClick={() => showAdaptation('tone3000')}><Icon name="arrow" size={15}/>{t(locale, "Étape 2 · adapter à TONE3000")}</button></div>}<p className="small-text muted">{t(locale, "Export sous un nouveau nom, sans écraser un preset existant. Le fichier créé contient les captures de la source.")}</p></>}
        {target === 'tone3000' && deviceFormat === 'transfer' && <p className="info-panel">{t(locale, "La fiche PDF décrit les réglages à reporter dans le plugin ; ce document ne s’importe pas comme preset.")}</p>}
        <p className="info-panel">{translateMessage(locale, data.capabilities.find(item => item.id === target)?.detail ?? "Un fichier natif est produit lorsque la conversion est établie. Sinon, une fiche de transfert explicite les réglages à reporter.")}</p>
        {nativeExportMismatch&&<p className="source-required">{t(locale,'Adaptez ce rig à l’appareil choisi avant son export natif.')} <button className="text-button" onClick={()=>showAdaptation(target)}>{t(locale,'2. Adapter à votre équipement')}</button></p>}
        {deviceFormat==='native'&&activeRigIssues.length>0&&<ul className="error-panel">{activeRigIssues.map(issue=><li key={issue}>{t(locale,issue)}</li>)}</ul>}
        <p className="export-destination">{t(locale,'Destination {p0} · nom {p1}',{p0:TARGET_LABELS[target],p1:target==='headrush'?headrushRigName(targetName):targetName})}{valetonNativeExport&&selectedPresetSlot!==undefined&&<> · {t(locale,'Slot de preset GP-150 (0 à 199) · obligatoire')} : {selectedPresetSlot}</>}</p>
        <button className="primary full-width" disabled={!!busy || !ownedDevices.includes(target) || !targetName.trim() || nativeExportMismatch || (deviceFormat==='native'&&activeRigIssues.length>0) || (toneNativeExport && !!toneIssue) || (valetonNativeExport && (!!valetonIssue || !validValetonName || selectedPresetSlot === undefined))} onClick={() => {
          invalidateHeadRushPreview();
          if (valetonNativeExport && selectedPresetSlot === undefined) { setError('Choisissez explicitement un slot de preset entre 0 et 199.'); return; }
          void run('Création du fichier d’export', () => client.exportDevice(rig, target, { format: deviceFormat, name: targetName.trim(), ...(valetonNativeExport ? { slot: selectedPresetSlot } : {}) }), result => {setNotice(`${translateMessage(locale, result.message)}${result.path ? ` · ${result.path}` : ''}`);setExportHistoryKey(value=>value+1);});
        }}><Icon name="download"/>{toneNativeExport ? t(locale, "Créer le fichier .t3kpreset") : valetonNativeExport ? t(locale, "Créer le fichier .prst") : target === 'tone3000' ? t(locale, "Exporter la fiche PDF") : t(locale, "Créer le fichier")}</button>
        <p className="small-text muted">{toneNativeExport ? t(locale, "Placez le fichier directement dans le dossier Presets de TONE3000, puis rouvrez le plugin : Your Presets. Windows : %APPDATA%\\TONE3000\\Presets. Dans le plugin : Settings → Plugin Settings → Presets → Open presets folder. La session ouverte reste intacte.") : t(locale, "Cette préparation de fichier ne transfère rien vers l’appareil. Les ressources NAM / IR doivent être installées et leurs emplacements déclarés.")}</p>
        {target === 'headrush' && ownedDevices.includes('headrush') && <section className="headrush-live">
          <div className="divider"/><h3>{t(locale, "Envoyer au HeadRush Core")}</h3>
          {inferDesignTarget(rig) !== 'headrush' && <div className="source-required"><p>{t(locale, "Adaptez les équipements de référence au catalogue du Core avant de préparer l’envoi.")}</p><button className="secondary full-width" disabled={!!busy} onClick={() => showAdaptation('headrush')}><Icon name="arrow" size={15}/>{t(locale, "Étape 2 · adapter au HeadRush")}</button></div>}
          <p className="small-text muted">{t(locale, "Connexion directe :")}{' '}{data.headrushConnection?.host || t(locale, "adresse à configurer")} · {data.headrushConnection?.allowWrite ? t(locale, "écriture autorisée après confirmation") : t(locale, "lecture seule")}</p>
          {(!data.headrushConnection?.allowWrite || connectionDirty) && <div className="connection-required"><p>{connectionDirty ? t(locale, "Les modifications de connexion doivent être enregistrées avant un nouvel aperçu.") : t(locale, "Activez l’autorisation d’écriture dans Paramètres pour envoyer ce rig au Core.")}</p><button className="text-button" onClick={() => { invalidateHeadRushPreview(); setExportOpen(false); setView('settings'); }}>{t(locale, "Configurer la connexion")}<Icon name="arrow" size={14}/></button></div>}
          <p className="small-text muted">{t(locale, "Préparez un aperçu des blocs, des paramètres et des fichiers à utiliser. La création sur l’appareil nécessite ensuite votre confirmation.")}</p>
          <button className="secondary full-width" disabled={!!busy || rigTarget!=='headrush' || activeRigIssues.length>0 || !targetName.trim() || connectionDirty || !data.headrushConnection?.host} onClick={prepareHeadRush}><Icon name="device"/>{t(locale, "Préparer l’envoi au Core")}</button>
          {headrushPreview && <div className="headrush-preview">
            <div className="preview-heading"><strong>{t(locale, "Aperçu ·")}{' '}{translateMessage(locale, headrushOperation(headrushPreview.preview) || "Opération inconnue")} · {headrushPreviewName(headrushPreview.preview, headrushPreview.exportName)}</strong><small>{t(locale, "Valable jusqu’à")}{' '}{new Date(headrushPreview.expiresAt).toLocaleTimeString(locale)}</small></div>
            {headrushWarnings(headrushPreview.preview).length > 0 && <div className="info-panel" role="status"><strong>{t(locale, "À vérifier avant l’envoi")}</strong><ul>{headrushWarnings(headrushPreview.preview).map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul></div>}
            <p className="small-text muted">{t(locale, "Chaîne série prévue sur le Core · ordre conservé")}</p>
            <ol>{headrushPreviewRows(headrushPreview.preview, headrushPreview.rig).map(({slot,module,block}) => <li key={block.id}><strong>{t(locale, "Emplacement {p0}", {p0:slot})} · {module} · {block.name}</strong><span>{block.enabled ? t(locale, "Actif") : t(locale, "Bypass")} · {Object.entries(block.settings).map(([key, value]) => `${key} : ${String(value)}`).join(' · ') || t(locale, "Valeurs non renseignées · comportement natif conservé")}</span></li>)}</ol>
            <details className="metadata-details"><summary>{t(locale, "Détails de la préparation HeadRush")}</summary><pre>{JSON.stringify(headrushPreview.preview, null, 2)}</pre></details>
            <label className="checkbox-line hardware-confirmation"><input type="checkbox" checked={headrushConfirmed} disabled={!headrushOperation(headrushPreview.preview) || data.headrushConnection?.allowWrite !== true || connectionDirty} onChange={event => setHeadrushConfirmed(event.target.checked)}/><span>{t(locale, "J’autorise cette opération :")}{' '}{translateMessage(locale, headrushOperation(headrushPreview.preview) || "opération inconnue")}{' '}{t(locale, "du rig «")}{' '}{headrushPreviewName(headrushPreview.preview, headrushPreview.exportName)}{' '}{t(locale, "» sur le HeadRush Core à")}{' '}{data.headrushConnection?.host}{t(locale, ", avec les réglages de cet aperçu.")}</span></label>
            <button className="primary full-width" disabled={!!busy || !headrushConfirmed || !headrushOperation(headrushPreview.preview) || data.headrushConnection?.allowWrite !== true || connectionDirty} onClick={applyHeadRush}><Icon name="device"/>{headrushOperation(headrushPreview.preview) === 'création' ? t(locale, "Créer sur le Core") : t(locale, "Appliquer sur le Core")}</button>
            <p className="small-text muted">{t(locale, "Ce bouton écrit réellement sur l’appareil. Toute modification du rig ou des emplacements nécessite un nouvel aperçu.")}</p>
          </div>}
        </section>}
        {(error || notice || busy) && <div className={`modal-result ${error ? 'error' : ''}`} role="status">{translateMessage(locale, busy || error || notice)}</div>}
      </div>
    </Modal>}
    {resourceEdit && <Modal title={t(locale, "Fiche du fichier & installations")} wide onClose={closeResourceEditor}><div className="modal-body resource-editor"><div>
      <span className="eyebrow">{resourceEdit.localFile ? t(locale, "FICHIER LOCAL CONSERVÉ") : resourceEdit.url ? t(locale, "FICHE TONE3000") : t(locale, "INVENTAIRE ENREGISTRÉ")}</span>
      <label className="field">{t(locale, "Nom")}<input value={resourceEdit.name} onChange={event => setResourceEdit({ ...resourceEdit, name: event.target.value })}/></label>
      <div className="resource-kind-role"><label className="field">{t(locale, "Type de fichier")}<select value={resourceEdit.kind} disabled={!!resourceEdit.localFile || resourceEdit.kind === 'snaptone'} onChange={event => setResourceEdit({ ...resourceEdit, kind: event.target.value as ToneResource['kind'], role: 'unknown', bindings: resourceEdit.bindings.map(binding => ({ ...binding, confirmed: false })) })}><option value="unknown">{t(locale, "À vérifier")}</option><option value="nam">{t(locale, "Capture NAM")}</option><option value="ir">{t(locale, "IR / WAV")}</option><option value="snaptone">{'SnapTone'}</option></select></label>
      <label className="field">{t(locale, "Rôle sonore")}<select value={resourceRole(resourceEdit)} onChange={event => setResourceEdit({ ...resourceEdit, role: event.target.value as ResourceRole })}>{Object.entries(RESOURCE_ROLE_LABELS).map(([value, label]) => <option key={value} value={value} disabled={resourceEdit.kind === 'ir' && value !== 'cab' && value !== 'unknown'}>{t(locale, label)}{resourceEdit.kind === 'ir' && value !== 'cab' && value !== 'unknown' ? t(locale, " · incompatible avec IR") : ''}</option>)}</select></label></div>
      {resourceRoleIssue(resourceEdit) && <p className="error-panel">{translateMessage(locale, resourceRoleIssue(resourceEdit))}</p>}
      <label className="checkbox-line"><input type="checkbox" checked={resourceEdit.metadata.roleUserConfirmed===true} onChange={event=>setResourceEdit({...resourceEdit,metadata:{...resourceEdit.metadata,roleUserConfirmed:event.target.checked}})}/>{t(locale, "Rôle confirmé manuellement")}</label>
      {resourceEdit.metadata.enrichment!==undefined && <ResourceEvidence resource={resourceEdit}/>}
      <p className="small-text muted">{resourceRole(resourceEdit) === 'amp_cab' ? t(locale, "La capture contient déjà ampli et baffle. RigStudio évitera un second baffle / IR actif.") : resourceRole(resourceEdit) === 'unknown' ? t(locale, "Précisez ampli, baffle ou ampli + baffle pour permettre une nouvelle sélection par l’IA. Aucun rôle n’est déduit du nom ou de l’audio.") : t(locale, "Le rôle décrit ce que le fichier contient, indépendamment du format NAM ou WAV.")}</p>
      <label className="checkbox-line resource-ai-choice"><input type="checkbox" checked={resourceIsAIEnabled(resourceEdit)} disabled={resourceEdit.kind === 'snaptone'} onChange={event => setResourceEdit({ ...resourceEdit, aiEnabled: event.target.checked })}/><span><strong>{t(locale, "Utiliser pour conception IA")}</strong><small>{t(locale, "Votre préférence pour les sons, genres et chansons. L’installation sur chaque appareil se confirme séparément.")}</small></span></label>
      {resourceEdit.kind === 'snaptone' && <p className="info-panel">{t(locale, "SnapTone inventorié ; création de rigs avec ce format non disponible.")}</p>}<label className="field">{t(locale, "Description")}<textarea rows={4} value={resourceEdit.description} onChange={event => setResourceEdit({ ...resourceEdit, description: event.target.value })}/></label>
      <dl className="metadata-list">{resourceEdit.localFile && <><dt>{t(locale, "Fichier local")}</dt><dd>{resourceEdit.localFile.fileName}</dd><dt>{t(locale, "Taille")}</dt><dd>{(resourceEdit.localFile.byteLength / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 2 })}{' '}{t(locale, "Mio")}</dd></>}<dt>{t(locale, "Créateur")}</dt><dd>{resourceEdit.creator || t(locale, "Non renseigné")}</dd><dt>{t(locale, "Licence")}</dt><dd>{resourceEdit.license || t(locale, "Non renseignée")}</dd><dt>{t(locale, "Ajoutée le")}</dt><dd>{new Date(resourceEdit.retrievedAt).toLocaleString(locale)}</dd></dl>
      {resourceEdit.localFile && <button className="secondary" onClick={() => exportResourceFile(resourceEdit)}><Icon name="download" size={15}/>{t(locale, "Récupérer une copie du fichier")}</button>}
      {resourceSourceUrl && <button className="text-button" onClick={() => void run('Ouverture', () => client.openExternal(resourceSourceUrl))}><Icon name="link" size={15}/>{t(locale, "Consulter la source TONE3000")}</button>}
      {resourceEdit.localFile && resourceEdit.metadata.localAssets !== undefined && <button className="secondary" onClick={() => void run('Copie du fichier local', () => client.exportToneResourceBundle(resourceEdit.id), result => setNotice(`${translateMessage(locale, result.message)}${result.path ? ` · ${result.path}` : ''}`))}>{t(locale, 'Exporter fichier, fiche et image')}</button>}
      <NamCalibrationFacts resource={resourceEdit} locale={locale}/>
      <details className="metadata-details"><summary>{t(locale, "Métadonnées conservées")}</summary><pre>{JSON.stringify(resourceEdit.metadata, null, 2)}</pre></details>
    </div><div>{resourceEdit.localFile && resourceEdit.kind === 'nam' && <ResourceTargetTransfer
      locale={locale} resourceId={resourceEdit.id} resourceName={resourceEdit.name} kind={resourceEdit.kind}
      disabled={!!busy || resourceDirty}
      preview={(destination, id, name) => client.resourceTargetPreview(destination, id, name)}
      apply={(destination, previewId) => client.resourceTargetApply(destination, resourceEdit.id, previewId)}
      recover={(destination, id) => client.resourceTargetRecover(destination, id)}
      onTransferred={() => { void resourceTransferred().catch(cause => setError(message(cause))); }}
      onBusyChange={working => setBusy(working ? 'Transfert du fichier NAM' : '')}/>}<span className="eyebrow">{t(locale, "INSTALLATIONS CONFIRMÉES PAR VOUS")}</span><p className="small-text muted">{t(locale, "Les transferts vérifiés renseignent leur emplacement automatiquement. Pour une copie manuelle, confirmez le slot ou le chemin après vérification sur la cible.")}</p>{(['valeton', 'headrush', 'tone3000'] as Target[]).filter(id => resourceEdit.kind !== 'snaptone' || id === 'valeton').map(id => {
      const binding = resourceEdit.bindings.find(value => value.target === id);
      const update = (patch: Partial<Binding>) => { const next: Binding = { target: id, confirmed: false, ...binding, ...patch }; setResourceEdit({ ...resourceEdit, bindings: [...resourceEdit.bindings.filter(value => value.target !== id), next] }); };
      return <section className="binding-editor" key={id} data-binding-target={id}><h3><Icon name="device" size={17}/>{t(locale, TARGET_LABELS[id])}<span className={binding?.confirmed ? 'confirmed-label' : 'needs-review'}>{binding?.confirmed ? t(locale, "Confirmée") : t(locale, "À vérifier")}</span></h3>
        <div className="binding-fields">{id === 'valeton' && <label className="field">{t(locale, "Slot")}{' '}{resourceEdit.kind === 'unknown' ? t(locale, "NAM / IR") : resourceEdit.kind.toUpperCase()}<input type="number" min="1" max={resourceEdit.kind === 'snaptone' ? 100 : 20} step="1" value={binding?.slot ?? ''} onChange={event => update({ slot: event.target.value === '' ? undefined : Number(event.target.value), confirmed: false })} placeholder={t(locale, resourceEdit.kind === 'snaptone' ? "1 à 100" : "1 à 20")}/></label>}<label className="field">{id === 'headrush' ? t(locale, "Chemin dans la bibliothèque HeadRush") : t(locale, "Nom exact du fichier")}<input value={binding?.fileName ?? ''} onChange={event => update({ fileName: event.target.value, confirmed: false })} placeholder={id === 'headrush' ? resourceEdit.kind === 'ir' ? t(locale, "Impulse Responses/User/MonBaffle.wav") : t(locale, "Neural Amp Modeler/User/MonAmpli.nam") : resourceEdit.kind === 'ir' ? t(locale, "MonBaffle.wav") : t(locale, "MonAmpli.nam")}/></label></div>
        {id === 'valeton' && <p className="binding-help">{t(locale, resourceEdit.kind === 'snaptone' ? "Slots SnapTone : 1 à 100. Distincts des presets et des fichiers NAM / IR." : "Slots de fichiers NAM / IR : 1 à 20. Différents du slot de preset 0 à 199.")}</p>}
        <label className="checkbox-line"><input type="checkbox" checked={binding?.confirmed ?? false} disabled={!binding?.confirmed && !canConfirmBinding(resourceEdit, binding)} onChange={event => update({ confirmed: event.target.checked })}/>{t(locale, "Installation confirmée sur cet appareil")}</label>
        {id === 'headrush' && binding?.fileName && !canConfirmBinding(resourceEdit, binding) && <p className="binding-help">{t(locale, "Chemin requis :")}{' '}{resourceEdit.kind === 'ir' ? t(locale, "Impulse Responses/…/Nom.wav") : t(locale, "Neural Amp Modeler/User/…/Nom.nam ou Neural Amp Modeler/Tone 3000/…/Nom.nam")}{t(locale, ", avec des /.")}</p>}
        {resourceEdit.kind === 'unknown' && <p className="binding-help">{t(locale, "Précisez d’abord le type NAM ou IR.")}</p>}
        {id === 'tone3000' && <p className="binding-help">{t(locale, "Information conservée. Les captures du preset source restent inchangées lors de l’export TONE3000.")}</p>}
        {binding && <button className="text-button danger" onClick={() => setResourceEdit({ ...resourceEdit, bindings: resourceEdit.bindings.filter(value => value.target !== id) })}>{t(locale, "Retirer cet emplacement")}</button>}
      </section>;
    })}</div><div className="resource-save"><p className="small-text muted">{t(locale, "Choix IA et installations enregistrés indépendamment, réutilisables pour vos prochains rigs.")}</p><button className="primary" disabled={!!busy || !resourceEdit.name.trim() || resourceEdit.bindings.some(binding => binding.target === 'valeton' && binding.slot !== undefined && (!Number.isInteger(binding.slot) || binding.slot < 1 || binding.slot > (resourceEdit.kind === 'snaptone' ? 100 : 20)))} onClick={saveResource}><Icon name="save"/>{t(locale, "Enregistrer la fiche")}</button>{(error || notice || busy) && <p className={error ? 'error-panel' : 'modal-result'} role="status">{translateMessage(locale, busy || error || notice)}</p>}</div></div></Modal>}
    {generationReview && <Modal title={t(locale, "Choix de conception")} wide onClose={()=>setGenerationReview(null)}><div className="modal-body generation-review">
      <p>{generationReview.summary.provider} · {generationReview.summary.model} · {new Date(generationReview.summary.createdAt).toLocaleString(locale)}</p>
      {!generationReview.matchesCurrentRig && <p className="info-panel">{t(locale, "Ce rig a été modifié après la génération. La trace décrit la proposition initiale.")}</p>}
      {generationReview.blocks.map((block,index)=><section className="info-panel" key={index}><h3>{index+1}. {block.name}</h3><p><strong>{block.model}</strong>{block.resource && <> · {block.resource}</>}</p><p>{block.reason}</p>{!!block.inheritedSettings?.length&&<p className="small-text muted">{t(locale,'Réglages hérités de la source ou du preset donneur : {p0}',{p0:block.inheritedSettings.join(', ')})}</p>}{block.alternatives.length>0&&<details><summary>{t(locale, "Alternatives examinées")}</summary><ul>{block.alternatives.map((alternative,i)=><li key={i}>{alternative}</li>)}</ul></details>}</section>)}
      <p>{t(locale, "Ressources proposées à l’IA")} : {generationReview.offeredResources}</p>
      {generationReview.excludedResources.length>0&&<details><summary>{t(locale, "Ressources exclues")} ({generationReview.excludedResources.length})</summary><ul>{generationReview.excludedResources.map((resource,index)=><li key={index}>{resource.name} · {resource.reasons.map(reason=>translateMessage(locale,reason)).join(', ')}</li>)}</ul></details>}
      {generationReview.sources.map(url=><p key={url}><button className="text-button" onClick={()=>void run('Ouverture de la source',()=>client.openExternal(url))}>{url}</button></p>)}
    </div></Modal>}
    {confirm && <Modal title={translateMessage(locale, confirm.title)} onClose={() => setConfirm(null)}><div className="modal-body"><p style={{whiteSpace: 'pre-line'}}>{translateMessage(locale, confirm.text)}</p><div className="modal-actions"><button className="secondary" onClick={() => setConfirm(null)}>{t(locale, "Annuler")}</button><button className="primary" onClick={() => { const action = confirm.action; setConfirm(null); action(); }}>{translateMessage(locale, confirm.confirmLabel ?? "Continuer")}</button></div></div></Modal>}
  </div></fieldset></LanguageContext.Provider>;
}

/** Same words as `cancelledError` in the main process; errors are only translated when displayed. */
const AI_CANCELLED = 'Conception annulée. Rien n’a été modifié.';
function message(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause); }
function ResourceEvidence({resource}:{resource:ToneResource}) {
  const locale=useContext(LanguageContext);
  const enrichment=resource.metadata.enrichment;
  if(!enrichment||typeof enrichment!=='object')return null;
  const value=enrichment as Record<string,unknown>,classification=value.classification;
  if(!classification||typeof classification!=='object')return null;
  const evidence=(classification as Record<string,unknown>).evidence;
  return <details className="info-panel"><summary>{t(locale, "Origine de la qualification")}</summary>{Array.isArray(value.warnings)&&value.warnings.filter(item=>typeof item==='string').map((warning,index)=><p key={index}>{warning}</p>)}<ul>{(Array.isArray(evidence)?evidence:[]).map((item,index)=>{
    if(!item||typeof item!=='object')return null;
    const row=item as Record<string,unknown>;
    return <li key={index}>{[row.source,row.reference,row.field,row.value].filter(part=>typeof part==='string').join(' · ')}</li>;
  })}</ul></details>;
}
function localizedNewRig(locale: Locale): Rig { return { ...newRig(), name: t(locale, 'Nouveau rig') }; }
function headrushWarnings(preview: unknown): string[] {
  if (!preview || typeof preview !== 'object' || !('warnings' in preview) || !Array.isArray(preview.warnings)) return [];
  return preview.warnings.filter((value): value is string => typeof value === 'string');
}
function headrushOperation(preview: unknown): string {
  if (!preview || typeof preview !== 'object' || !('mode' in preview)) return '';
  return ({ create: 'création', update: 'mise à jour', unchanged: 'vérification sans changement', program_change: 'affectation de programme' } as Record<string, string>)[String(preview.mode)] ?? '';
}
function ParameterInput({ parameter, value, onChange }: { parameter: Parameter; value: number | string | boolean; onChange: (value: number | string | boolean) => void }) {
  const locale = useContext(LanguageContext);
  const label = translateMessage(locale, parameter.label);
  if (parameter.options) return <label className={`parameter ${parameter.required ? 'required-model' : ''}`}><span>{label}{parameter.required && <> · {t(locale, "Obligatoire")}</>}</span><select value={String(value)} onChange={event => onChange(event.target.value)}>{parameter.options.map(option => <option key={option} value={option}>{t(locale, option)}</option>)}</select>{parameter.description && <small>{translateMessage(locale,parameter.description)}</small>}</label>;
  if (typeof parameter.default === 'boolean') return <label className="parameter"><span>{label}</span><span className="checkbox-line"><input type="checkbox" checked={Boolean(value)} onChange={event => onChange(event.target.checked)}/>{parameter.booleanLabels?.[value ? 1 : 0] ?? (value ? t(locale, "Activé") : t(locale, "Désactivé"))}</span></label>;
  if (typeof parameter.default === 'number') return <label className="parameter"><span>{label}<span className="parameter-value"><input aria-label={label} type="number" min={parameter.min} max={parameter.max} step={parameter.step ?? 'any'} value={Number(value)} onChange={event => { const number = event.target.valueAsNumber; if (Number.isFinite(number)) onChange(Math.max(parameter.min ?? -Infinity, Math.min(parameter.max ?? Infinity, number))); }}/><small>{t(locale, parameter.unit ?? '')}</small></span></span>{parameter.min !== undefined && parameter.max !== undefined && <input aria-label={t(locale, "{p0} curseur", { p0: label })} type="range" min={parameter.min} max={parameter.max} step={parameter.step ?? 0.1} value={Number(value)} onChange={event => onChange(event.target.valueAsNumber)}/>}</label>;
  return <label className="parameter"><span>{label}</span><input value={String(value)} onChange={event => onChange(event.target.value)}/></label>;
}
