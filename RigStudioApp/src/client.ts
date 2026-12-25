import type { AIModelInfo, AIProgress, AIProviderId, AICredentialStatus, AIKeyAction, AdaptationVariant, AppSettings, ManualStep, Bootstrap, Capability, DesignTarget, ExportResult, FretWiseAssociationReceipt, FretWiseLinkStatus, FretWisePushInput, GeneratedVariants, GenerationReview, HeadRushApplyResult, HeadRushConnection, HeadRushPreview, IdeaKind, Locale, Rig, Target, ToneResource, ValetonDonors } from './domain';
import { REFERENCE_CATALOG } from './catalog';
import { AI_PROVIDER_IDS } from './ai-providers';
import type { AIUsageAction } from './ai-usage-domain';
import { applicationErrorMessage } from './rig-workflow';
import type { RigExportRecord } from './export-history';
import type { HeadRushFileListing } from './domain';
import type { ValetonBleScanResult, ValetonBleInventorySyncResult, ValetonBleReadResult, ValetonBleTestResult, ValetonBleSaveResult, ValetonBleResourcePicked, ValetonBleResourcePreview, ValetonBleResourceUploadResult, ValetonBleResourceDeletePreview, ValetonBleResourceDeleteResult } from './domain';
import type { ReaperPlugin, ReaperSnapshot, ReaperStatus, ReaperUserCommand } from './reaper-domain';
import type { Tone3000AccessReport, Tone3000AuthStatus, Tone3000DeviceGrant, Tone3000SearchInput, Tone3000SearchReport } from './tone3000-domain';
import type { ResourceTransferTarget, ResourceTargetPreview, ResourceTargetReceipt } from './resource-transfer-domain';
import type { NamCalibrationReport } from './nam-calibration-report';
import type { ResourceAuditReport } from './resource-audit-domain';

declare global {
  interface Window { rigStudio?: { call(action: string, payload?: unknown): Promise<unknown> } }
}

let demo = false;
const noCredentials = (): AICredentialStatus =>
  Object.fromEntries(AI_PROVIDER_IDS.map(id => [id, { configured: false, source: 'none' }])) as unknown as AICredentialStatus;
const DEMO_KEY = 'rigstudio-explicit-demo-v1';
interface DemoData { rigs: Rig[]; resources: ToneResource[]; settings?:AppSettings }
const demoSettings=():AppSettings=>({language:'fr',ownedDevices:['headrush','valeton','tone3000'],revision:0,
  ai:{provider:'manual',openaiModel:'gpt-5.6-terra',anthropicModel:'claude-sonnet-4-6',webSearch:true}});
function demoData(): DemoData {
  const raw = localStorage.getItem(DEMO_KEY);
  return raw ? JSON.parse(raw) as DemoData : { rigs: [], resources: [] };
}
function saveDemo(value: DemoData): void { localStorage.setItem(DEMO_KEY, JSON.stringify(value)); }

async function call<T>(action: string, payload?: unknown): Promise<T> {
  if (demo) {
    const data = demoData();
    let result: unknown;
    if (action === 'bootstrap') result = { ...data, settings:data.settings??demoSettings(),aiCredentials:noCredentials(), equipment: REFERENCE_CATALOG, capabilities: [], ai: { provider: 'manual', configured: false, manual: true }, headrushConnection: { host: '', allowWrite: false, revision: 0 } } satisfies Bootstrap;
    else if(action==='aiUsage') result=[];
    else if(action==='saveSettings'||action==='setLanguage') {
      const current=data.settings??demoSettings(),input=payload as AppSettings;
      if(input.revision!==current.revision)throw new Error('Paramètres modifiés ailleurs. Rechargez avant d’enregistrer.');
      data.settings={...(action==='saveSettings'?input:{...current,language:input.language}),revision:current.revision+1};saveDemo(data);result=data.settings;
    }
    else if (action === 'saveRig') {
      const rig = payload as Rig;
      const old = data.rigs.find(item => item.id === rig.id);
      if (old && old.revision !== rig.revision) throw new Error('Ce rig a été modifié ailleurs. Rechargez la bibliothèque.');
      const saved = { ...rig, revision: (old?.revision ?? 0) + 1, updatedAt: new Date().toISOString() };
      data.rigs = [saved, ...data.rigs.filter(item => item.id !== saved.id)]; saveDemo(data); result = saved;
    } else if (action === 'deleteRig') {
      data.rigs = data.rigs.filter(item => item.id !== (payload as { id: string }).id); saveDemo(data);
    } else if (action === 'deleteLibraryItems') {
      const selection = payload as { rigIds: string[]; resourceIds: string[] };
      const survivors = data.rigs.filter(rig => !selection.rigIds.includes(rig.id));
      if (survivors.some(rig => rig.blocks.some(block => block.resourceId && selection.resourceIds.includes(block.resourceId)))) throw new Error('Ressource utilisée par un rig conservé.');
      data.rigs = survivors;
      data.resources = data.resources.filter(resource => !selection.resourceIds.includes(resource.id));
      saveDemo(data);
    } else if (action === 'saveResource') {
      const resource = payload as ToneResource;
      data.resources = [resource, ...data.resources.filter(item => item.id !== resource.id)]; saveDemo(data); result = resource;
    } else if (action === 'probeDevices') result = [];
    else if (action === 'fretwiseLinkStatus') result = { connected: false, origin: '', deviceId: '', secureStorageAvailable: false } satisfies FretWiseLinkStatus;
    else throw new Error('Fonction disponible dans l’application installée ou le serveur local. La démonstration reste dans ce navigateur.');
    return result as T;
  }
  if (window.rigStudio) {
    try { return await window.rigStudio.call(action, payload) as T; }
    catch (cause) { throw new Error(applicationErrorMessage(cause)); }
  }
  let response: Response;
  try {
    response = await fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, payload }) });
  } catch { throw new Error('Service RigStudio indisponible. Lancez l’application ou son serveur de développement.'); }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) throw new Error('Service RigStudio indisponible. Lancez l’application ou son serveur de développement.');
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = typeof result === 'object' && result !== null && 'error' in result ? String(result.error) : `Erreur du service (${response.status})`;
    throw new Error(message);
  }
  return result as T;
}

export const client = {
  resourceAuditStatus: () => call<ResourceAuditReport | null>('resourceAuditStatus'),
  resourceAuditRun: () => call<ResourceAuditReport>('resourceAuditRun'),
  resourceAuditOpenLibrary: () => call<unknown>('resourceAuditOpenLibrary'),
  resourceAuditAddFolder: () => call<unknown>('resourceAuditAddFolder'),
  namCalibrationStatus: () => call<NamCalibrationReport | null>('namCalibrationStatus'),
  namCalibrationRefresh: (excludeRigIds: string[] = []) => call<NamCalibrationReport>('namCalibrationRefresh', { excludeRigIds }),
  resourceTargetPreview: (target: ResourceTransferTarget, resourceId: string, name: string) =>
    call<ResourceTargetPreview>('resourceTargetPreview', { target, resourceId, name }),
  resourceTargetApply: (target: ResourceTransferTarget, resourceId: string, previewId: string) =>
    call<ResourceTargetReceipt>('resourceTargetApply', { target, resourceId, previewId, confirm: true }),
  resourceTargetRecover: (target: ResourceTransferTarget, resourceId: string) =>
    call<ResourceTargetReceipt>('resourceTargetRecover', { target, resourceId }),
  tone3000Status: () => call<Tone3000AuthStatus>('tone3000Status'),
  tone3000Verify: () => call<Tone3000AuthStatus>('tone3000Verify'),
  tone3000Search: (input: Tone3000SearchInput) => call<Tone3000SearchReport>('tone3000Search', input),
  tone3000SaveClientId: (clientId: string) => call<Tone3000AuthStatus>('tone3000SaveClientId', { clientId }),
  tone3000SetToken: (token: string) => call<Tone3000AuthStatus>('tone3000SetToken', { token }),
  tone3000Disconnect: () => call<Tone3000AuthStatus>('tone3000Disconnect'),
  tone3000Start: () => call<Tone3000DeviceGrant>('tone3000Start'),
  tone3000Poll: () => call<{ state: 'pending' | 'connected' | 'unverified'; status: Tone3000AuthStatus }>('tone3000Poll'),
  tone3000Cancel: () => call<Tone3000AuthStatus>('tone3000Cancel'),
  tone3000OpenLogin: () => call<void>('tone3000OpenLogin'),
  tone3000Inspect: (url: string) => call<Tone3000AccessReport>('tone3000Inspect', { url }),
  tone3000Download: (url: string, modelId: string | number) => call<{ count: number; resourceId?: string; assetWarning?: string }>('tone3000Download', { url, modelId }),
  exportToneResourceBundle: (id: string) => call<{ path?: string; message: string }>('exportToneResourceBundle', { id }),
  browseHeadRushFiles: (equipmentId:string,selector:string,path?:string) =>
    call<HeadRushFileListing>('browseHeadRushFiles',{equipmentId,selector,path}),
  reaperStatus: () => call<ReaperStatus>('reaperStatus'),
  reaperLaunch: () => call<ReaperStatus>('reaperLaunch'),
  reaperCatalog: () => call<ReaperPlugin[]>('reaperCatalog'),
  reaperCreate: (name: string, starter: boolean) => call<ReaperSnapshot>('reaperCreate', { name, starter }),
  reaperCreateFromToneRig: (rig: Rig) => call<ReaperSnapshot>('reaperCreateFromToneRig', { rig }),
  reaperCommand: (command: ReaperUserCommand) => call<ReaperSnapshot>('reaperCommand', command),
  reaperSave: () => call<ReaperStatus>('reaperSave'),
  reaperOpen: (id: string) => call<ReaperStatus>('reaperOpen', { id }),
  reaperShowBridge: () => call<{ path: string }>('reaperShowBridge'),
  enableDemo(): void { demo = true; },
  isDemo(): boolean { return demo; },
  bootstrap: () => call<Bootstrap>('bootstrap'),
  aiUsage: () => call<AIUsageAction[]>('aiUsage'),
  saveSettings: (settings:AppSettings) => call<AppSettings>('saveSettings',settings),
  setLanguage: (language:Locale,revision:number) => call<AppSettings>('setLanguage',{language,revision}),
  /** Reads the list published by the service: no generation, nothing billed. */
  aiModels: (provider: AIProviderId, baseUrl?: string) => call<AIModelInfo[]>('aiModels', { provider, baseUrl }),
  aiProgress: () => call<AIProgress | null>('aiProgress'),
  aiCancel: () => call<boolean>('aiCancel'),
  setAIKey: (action:AIKeyAction) => call<AICredentialStatus>('setAIKey',action),
  fretwiseLinkStatus: () => call<FretWiseLinkStatus>('fretwiseLinkStatus'),
  fretwiseConnect: (origin:string, code:string) => call<FretWiseLinkStatus>('fretwiseConnect',{origin,code}),
  fretwiseDisconnect: () => call<FretWiseLinkStatus>('fretwiseDisconnect'),
  pushRigToFretwise: (input:FretWisePushInput) => call<FretWiseAssociationReceipt>('pushRigToFretwise',input),
  saveRig: (rig: Rig) => call<Rig>('saveRig', rig),
  deleteRig: (id: string) => call<void>('deleteRig', { id }),
  deleteLibraryItems: (selection: { rigIds: string[]; resourceIds: string[] }) => call<void>('deleteLibraryItems', selection),
  importTone: (url: string) => call<ToneResource>('importTone', { url }),
  saveResource: (resource: ToneResource) => call<ToneResource>('saveResource', resource),
  generate: (description: string, kind: IdeaKind, rig?: Rig, target?: DesignTarget, variant?: AdaptationVariant) => call<Rig>('generate', { description, kind, rig, target, variant }),
  generateVariants: (description: string, kind: IdeaKind, rig: Rig, target: Target, refreshResearch?: boolean, variant?: 'internal' | 'nam') => call<GeneratedVariants>('generateVariants', { description, kind, rig, target, refreshResearch, variant }),
  manualStart: (description: string, kind: IdeaKind, rig: Rig | undefined, target: DesignTarget, variant?: AdaptationVariant) => call<ManualStep>('manualStart', { description, kind, rig, target, variant }),
  manualAnswer: (sessionId: string, response: string) => call<ManualStep>('manualAnswer', { sessionId, response }),
  manualRepair: (sessionId: string) => call<ManualStep>('manualRepair', { sessionId }),
  manualCancel: (sessionId: string) => call<void>('manualCancel', { sessionId }),
  setPreferredRig: (id: string) => call<Rig[]>('setPreferredRig', { id }),
  exportPdf: (rig: Rig) => call<{ path: string; message?: string } | null>('exportPdf', { rig }),
  exportJson: (rig: Rig) => call<{ path: string; message?: string } | null>('exportJson', { rig }),
  exportHistory: (rigId:string) => call<RigExportRecord[]>('exportHistory',{rigId}),
  resolveValetonSettings: (rig:Rig) => call<Rig>('resolveValetonSettings',{rig}),
  generationReview: (rig: Rig) => call<GenerationReview>('generationReview', { rig }),
  exportGenerationTrace: (rig: Rig) => call<{ path: string } | null>('exportGenerationTrace', { rig }),
  importRig: () => call<Rig | null>('importRig'),
  attachValetonSource: (rig: Rig, donorSha256?: string) => call<Rig | null>('attachValetonSource', { rig, donorSha256 }),
  importTonePreset: () => call<Rig | null>('importTonePreset'),
  attachToneSource: (rig: Rig) => call<Rig | null>('attachToneSource', { rig }),
  importValetonDonors: () => call<ValetonDonors | null>('importValetonDonors'),
  importLegacyResources: () => call<{ count: number } | null>('importLegacyResources'),
  importLocalResources: () => call<{ count: number } | null>('importLocalResources'),
  exportResourceFile: (id: string) => call<ExportResult>('exportResourceFile', { id }),
  exportDevice: (rig: Rig, target: Target, options?: Record<string, unknown>) => call<ExportResult>('exportDevice', { rig, target, options }),
  previewHeadrush: (rig: Rig, name?:string) => call<HeadRushPreview>('previewHeadrush', { rig, name }),
  applyHeadrush: (rig: Rig, previewId: string, name?:string) => call<HeadRushApplyResult>('applyHeadrush', { rig, previewId, name, confirm: true }),
  probeDevices: () => call<Capability[]>('probeDevices'),
  saveHeadrushConnection: (value: HeadRushConnection) => call<HeadRushConnection>('saveHeadrushConnection', value),
  // The main process guards the lift with the same explicit confirmation as a send;
  // calling without it only raises « Confirmation de vérification du Core requise. ».
  acknowledgeHeadrush: () => call<{ message?: string }>('acknowledgeHeadrush', { confirm: true }),
  valetonBleScan: () => call<ValetonBleScanResult>('valetonBleScan'),
  valetonBleInventory: (address: string) => call<ValetonBleInventorySyncResult>('valetonBleInventory', { address }),
  valetonBleReadPreset: (address: string, slot: number) => call<ValetonBleReadResult>('valetonBleReadPreset', { address, slot }),
  valetonBleTestRig: (address: string, slot: number, rig: Rig, confirmed: true) => call<ValetonBleTestResult>('valetonBleTestRig', { address, slot, rig, confirmed }),
  valetonBleSaveRig: (address: string, slot: number, rig: Rig, name: string, confirmed: true) => call<ValetonBleSaveResult>('valetonBleSaveRig', { address, slot, rig, name, confirmed }),
  valetonBlePickResource: () => call<ValetonBleResourcePicked | null>('valetonBlePickResource'),
  valetonBlePreviewResource: (value: { fileId: string; address: string; slot: number; name: string; backupFileId?: string; backupOriginalConfirmed?: boolean }) => call<ValetonBleResourcePreview>('valetonBlePreviewResource', value),
  valetonBleUploadResource: (value: { previewId: string; confirmed: true; acknowledgementOccupied: boolean }) => call<ValetonBleResourceUploadResult>('valetonBleUploadResource', value),
  valetonBleDeleteResourcePreview: (value: { address: string; kind: 'nam' | 'ir' | 'snaptone'; slot: number; backupFileId?: string; backupOriginalConfirmed?: boolean }) => call<ValetonBleResourceDeletePreview>('valeton.resource.delete.preview', value),
  valetonBleDeleteResourceApply: (value: { previewId: string; confirmed: true; acknowledgementUsed: boolean }) => call<ValetonBleResourceDeleteResult>('valeton.resource.delete.apply', value),
  openExternal: (url: string) => call<void>('openExternal', { url }),
};
