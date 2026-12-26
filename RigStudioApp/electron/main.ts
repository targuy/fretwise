import { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, shell } from 'electron';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat, lstat } from 'node:fs/promises';
import { resolve, dirname, extname, join, basename, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Store, validateRig, validateResource, object } from './store.js';
import { AIRuns } from './ai-run.js';
import { generateRig, generateRigVariants, generateRigManually, adaptationDraft, extractCandidateJson, aiRunDescription, aiStatus, configureAISettings, listAIModels, parseProviderResponse, type GenerationInput } from './ai.js';
import { ManualSessions } from './ai-manual-session.js';
import { recoverResearchEvidence } from './research-provenance.js';
import { configureGenerationTracing } from './ai.js';
import { GenerationTraceVault } from './generation-trace.js';
import { AIUsageLedger } from './ai-usage.js';
import { ExportHistoryVault, exportRecord } from './export-history.js';
import type { RigExportRecord } from '../src/export-history.js';
import { reviewGeneration } from './generation-review.js';
import { enrichResources } from './resource-enrichment.js';
import { migrateResourceEvidence } from './resource-migration.js';
import { NamCalibrationService, backupNamLibrary } from './nam-calibration-service.js';
import { applyNamRigCalibration } from '../src/nam-rig-calibration.js';
import { inspectEmbeddedNamCalibration } from './tone-nam-calibration.js';
import { ResourceLibraryAudit } from './resource-audit.js';
import { scanResourceFiles } from './resource-audit-scan.js';
import { auditHeadRushFiles } from './resource-audit-headrush.js';
import { auditValetonFiles, isValetonAuditComplete, recoverValetonUploadSources } from './resource-audit-valeton.js';
import { recoverToneAuditResource } from './resource-audit-tone.js';
import { CredentialStore, SettingsStore } from './settings.js';
import { importTone, inspectToneAccess, readToneAuthor } from './tone3000.js';
import { Tone3000Auth } from './tone3000-auth.js';
import { retainToneModel } from './tone3000-library.js';
import { searchWithToneSession } from './tone-session-search.js';
import { toneSessionSmokeTransport } from './tone-session-ui-fixture.js';
import { dispatchToneSearchFixture } from './tone3000-search-ui-fixture.js';
import { Tone3000AssetVault } from './tone3000-assets.js';
import { exportToneBundle } from './tone3000-bundle.js';
import { HeadRushResourceUploader } from './headrush-resource-upload.js';
import { Tone3000LocalTransfers } from './tone3000-local-transfer.js';
import { ResourceTargetTransfers } from './resource-target-transfer.js';
import { probeDevices, exportDevice, importValetonPrst, decodeValetonPrst, localDeviceEquipment,
  previewHeadrush, applyHeadrush, importValetonDonors, valetonDonorEquipmentIds,
  hydrateValetonRig, type ValetonDonor } from './devices.js';
import { loadDonors, persistDonors } from './donor-bank.js';
import { loadValetonReferences } from './valeton-reference.js';
import { mergeValetonLibraries, withAutomaticValetonSource, restoreValetonReferences,
  writeNewValetonPreset, assertOutsideValetonReferences } from './valeton-library.js';
import { importLegacyResources, legacyImportDefaultPath } from './legacy-resources.js';
import { HeadrushConnectionStore, legacyHeadrushHost } from './headrush-connection.js';
import { HeadrushWorker, configureHeadrushRuntime, requestHeadrush } from './headrush-runtime.js';
import { invalidateHeadrushPreviews, isHeadrushWriting } from './headrush.js';
import { ValetonBluetooth } from './valeton-bluetooth.js';
import { ValetonResourceUploads, valetonDeletionUpdates } from './valeton-resource-upload.js';
import { createValetonResourceUploadSmokeDispatch, createValetonResourceUploadSmokeRequest, runValetonResourceUploadUiSmoke } from './valeton-resource-upload-ui-smoke.js';
import { createValetonResourceDeleteSmokeDispatch, createValetonResourceDeleteSmokeRequest, runValetonResourceDeleteUiSmoke } from './valeton-resource-delete-ui-smoke.js';
import { ReaperService } from './reaper.js';
import { createToneRigInReaper } from './tone-reaper.js';
import { createValetonBluetoothSmokeRequest, runValetonBluetoothUiSmoke } from './valeton-bluetooth-ui-smoke.js';
import { rigHtml } from './pdf.js';
import { ToneSourceVault, readBoundedToneFile, writeNewTonePreset } from './tone-source-vault.js';
import { ResourceFileVault, mergeToneRefresh } from './resource-files.js';
import { runResourceUiSmoke } from './resource-ui-smoke.js';
import { runSettingsUiSmoke } from './settings-ui-smoke.js';
import { runChoiceUiSmoke } from './choice-ui-smoke.js';
import { runWorkbenchUiSmoke } from './workbench-ui-smoke.js';
import { runLaunchUiSmoke } from './launch-ui-smoke.js';
import { openSplash, type Splash } from './splash.js';
import { configureAdaptationActionsProvider,runAdaptationActionsUiSmoke } from './adaptation-actions-ui-smoke.js';
import { tonePresetEquipment, decodeTonePresetRig, composeTonePresetRig, hydrateToneOrderGroups } from './tone-native.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { browseHeadRushFilesFlat } from './headrush-file-browser.js';
import { inferDesignTarget, withValetonSource, withToneSource } from '../src/rig-workflow.js';
import { LaunchContextQueue } from '../src/launch-context.js';
import { translate, translateMessage } from '../src/i18n.js';
import type { Rig, Equipment, Target, DesignTarget } from '../src/domain.js';
import { FretWiseLinkStore } from './fretwise-link.js';

const base = dirname(fileURLToPath(import.meta.url));
// Stable across packaged/development names, with an isolated location for verification.
app.setPath('userData',process.env.RIGSTUDIO_DATA_DIR || join(app.getPath('appData'),'RigStudio'));
const dev = process.argv.includes('--serve-dev') && !app.isPackaged;
const smoke = process.argv.includes('--smoke') && !app.isPackaged;
const resourceSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'resources';
const settingsSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'languages';
const choicesSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'choices';
const workbenchSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'workbench';
const launchSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'fretwise-launch';
const adaptationActionsSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'adaptation-actions';
const valetonBluetoothSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'valeton-bluetooth';
const valetonResourceUploadSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'valeton-resource-upload';
const valetonResourceDeleteSmoke = smoke && process.env.RIGSTUDIO_SMOKE_VIEW === 'valeton-resource-delete';
const isolatedSmoke = resourceSmoke || settingsSmoke || choicesSmoke || workbenchSmoke || launchSmoke || adaptationActionsSmoke || valetonBluetoothSmoke || valetonResourceUploadSmoke || valetonResourceDeleteSmoke;
const launchContexts = new LaunchContextQueue();
let window: BrowserWindow;
let splash: Splash | undefined;
let store: Store;
let fretwiseLink: FretWiseLinkStore;
let equipment: Equipment[];
let donors: ValetonDonor[] = [];
let userDonors: ValetonDonor[] = [];
let valetonReferences: Awaited<ReturnType<typeof loadValetonReferences>>;
let referenceResourcesRestored = 0;
let donorPath: string;
let headrushSettings: HeadrushConnectionStore;
let headrushWorker: HeadrushWorker;
let valetonBluetooth: ValetonBluetooth;
let valetonResourceUploads: ValetonResourceUploads;
let valetonResourceSmokeDispatch: ReturnType<typeof createValetonResourceUploadSmokeDispatch> | undefined;
let valetonResourceDeleteSmokeDispatch: ReturnType<typeof createValetonResourceDeleteSmokeDispatch> | undefined;
let reaper: ReaperService;
let toneSources: ToneSourceVault;
let resourceFiles: ResourceFileVault;
let appSettings: SettingsStore;
let credentials: CredentialStore;
let tone3000Auth: Tone3000Auth;
let namCalibration: NamCalibrationService;
let resourceAudit: ResourceLibraryAudit;
let extraAuditRoots: { path: string; allowWav: boolean }[] = [];
let tone3000Maintenance: ReturnType<typeof setInterval> | undefined;
let tone3000Assets: Tone3000AssetVault;
let headrushResourceUploader: HeadRushResourceUploader;
let resourceTargetTransfers: ResourceTargetTransfers;
let generationTraces: GenerationTraceVault;
let aiUsage: AIUsageLedger;
// Copy-paste generations: one parked session at a time, like provider generations.
const aiRuns = new AIRuns();
const manualSessions = new ManualSessions<Rig>(text => { extractCandidateJson(text); });
let exportHistory: ExportHistoryVault;
const referenceInfo = () => ({version:valetonReferences.version,manifestSha256:valetonReferences.manifestSha256,
  coverage:valetonReferences.coverage,referenceCount:valetonReferences.donors.length,
  autoSourceName:decodeValetonPrst(valetonReferences.template).name,inventoryCount:valetonReferences.inventory.length});
const donorInfo = () => ({count:donors.length,modelIds:valetonDonorEquipmentIds(donors),
  referenceCount:valetonReferences.donors.length,userCount:userDonors.length,autoSourceName:referenceInfo().autoSourceName,
  sources:donors.map(donor=>({sha256:donor.sha256,fileName:donor.fileName,slot:Buffer.from(donor.dataBase64,'base64').readUInt16LE(4),
    protected:valetonReferences.donors.some(reference=>reference.sha256===donor.sha256)}))});
const safeName = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,70)||'rig';
const t=(source:string)=>translate(appSettings?.get().language??'fr',source);
let bluetoothCloseNotice = false;
function preventBluetoothTestShutdown(event: { preventDefault(): void }): void {
  if (!valetonBluetooth?.isWriting() && !isHeadrushWriting() && !resourceTargetTransfers?.isWriting()) return;
  event.preventDefault();
  window?.show();
  if (bluetoothCloseNotice) return;
  bluetoothCloseNotice = true;
  void dialog.showMessageBox(window, { type:'warning', title: valetonBluetooth?.isWriting() ? t('Communication Bluetooth GP-150 en cours') : t('Transfert du fichier NAM'),
    message:t('Attendez la fin de l’enregistrement ou de la restauration avant de quitter RigStudio.'),
    buttons:[t('Rester dans RigStudio')],noLink:true }).finally(()=>{bluetoothCloseNotice=false;});
}

async function rememberExport(value:Rig,outcome:Pick<RigExportRecord,'target'|'mode'|'exportName'|'presetSlot'|'filePath'> & {bytes?:Uint8Array}):Promise<string|undefined> {
  try {await exportHistory.append(exportRecord(value,equipment,store.listResources(),outcome));return undefined;}
  catch(error) {
    console.error('Export journal:',error instanceof Error?error.message:'unavailable');
    // The export already succeeded. Never turn a journal failure into a retryable device error.
    return t('Export réussi, mais l’historique n’a pas pu être enregistré.');
  }
}

async function saveFile(name: string, bytes: Uint8Array|string): Promise<{path:string}|null> {
  const result = await dialog.showSaveDialog(window,{title:t('Enregistrer une copie'),buttonLabel:t('Enregistrer'),defaultPath:join(app.getPath('documents'),name)});
  if(result.canceled || !result.filePath) return null;
  await assertOutsideValetonReferences(result.filePath,[dirname(valetonReferences.directory)]);
  await writeFile(result.filePath,bytes);
  return {path:result.filePath};
}

async function saveValetonPreset(name:string,bytes:Uint8Array):Promise<{path:string}|null> {
  const chosen=await dialog.showSaveDialog(window,{defaultPath:join(app.getPath('documents'),name),
    title:t('Enregistrer une copie'),buttonLabel:t('Enregistrer'),filters:[{name:t('Nouveau preset GP-150'),extensions:['prst']}]});
  if(chosen.canceled||!chosen.filePath)return null;
  await writeNewValetonPreset(chosen.filePath,bytes,[dirname(valetonReferences.directory)]);
  return {path:chosen.filePath};
}

async function readToneRig(path: string): Promise<Rig> {
  const bytes = await readBoundedToneFile(path);
  const value = decodeTonePresetRig(bytes);
  return { ...value, toneNative: await toneSources.retain(bytes, basename(path)) };
}

async function chooseToneRig(): Promise<Rig|null> {
  const factory = join(process.env.ProgramData ?? 'C:/ProgramData', 'TONE3000', 'Presets', 'Factory');
  const defaultPath = process.platform === 'win32' && await stat(factory).then(value => value.isDirectory(), () => false)
    ? factory : join(app.getPath('appData'), 'TONE3000', 'Presets');
  const chosen = await dialog.showOpenDialog(window,{properties:['openFile'],
    defaultPath,
    title:t('Importer'),buttonLabel:t('Importer'),filters:[{name:t('Preset TONE3000'),extensions:['t3kpreset']}]});
  return chosen.canceled || !chosen.filePaths[0] ? null : readToneRig(chosen.filePaths[0]);
}

async function saveTonePreset(rig:Rig, name:string, bytes:Uint8Array):Promise<{path:string}|null> {
  const fileName=name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(0,120);
  if(!fileName || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(fileName)) throw new Error('Choisissez un autre nom de preset TONE3000.');
  const selected=await dialog.showSaveDialog(window,{title:t('Enregistrer une copie'),buttonLabel:t('Enregistrer'),defaultPath:join(app.getPath('documents'),fileName+'.t3kpreset'),filters:[{name:t('Preset TONE3000'),extensions:['t3kpreset']}]});
  if(selected.canceled||!selected.filePath)return null;
  const path=resolve(selected.filePath);
  const inside=relative(resolve(toneSources.directory),path);
  if(!inside || (inside!=='..'&&!inside.startsWith('..'+sep)&&!isAbsolute(inside)) || basename(path).toLowerCase()===rig.toneNative!.fileName.toLowerCase()) throw new Error('Exportez sous un autre nom : le fichier source TONE3000 doit rester intact.');
  if(extname(path).toLowerCase()!=='.t3kpreset') throw new Error('Conservez l’extension .t3kpreset pour le fichier exporté.');
  await assertOutsideValetonReferences(path,[dirname(valetonReferences.directory)]);
  await writeNewTonePreset(path,bytes);
  return {path};
}

async function pdfBytes(rig: Rig, target?: 'tone3000'): Promise<Buffer> {
  const print = new BrowserWindow({show:false, webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  try {
    await print.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(rigHtml(rig,equipment,store.listResources(),target,appSettings.get().language)));
    return await print.webContents.printToPDF({pageSize:'A4',printBackground:true,displayHeaderFooter:true,
      headerTemplate:'<span></span>',footerTemplate:'<div style="font-size:8px;text-align:center;width:100%">RigStudio · <span class="pageNumber"></span> / <span class="totalPages"></span></div>'});
  } finally {print.destroy();}
}

async function dispatch(action: string, payload: unknown): Promise<unknown> {
  if (valetonResourceSmokeDispatch) {
    const result = await valetonResourceSmokeDispatch(action, object(payload ?? {}));
    if (result.handled) return result.value;
  }
  if (valetonResourceDeleteSmokeDispatch) {
    const result = await valetonResourceDeleteSmokeDispatch(action, object(payload ?? {}));
    if (result.handled) return result.value;
  }
  const input = payload === undefined ? {} : object(payload);
  if (resourceAudit?.isBusy() && !['resourceAuditStatus', 'resourceAuditRun', 'resourceAuditOpenLibrary', 'bootstrap', 'consumeLaunchContext', 'tone3000Status', 'tone3000Verify', 'aiUsage', 'reaperStatus'].includes(action)) {
    throw new Error('Audit des fichiers en cours. Attendez son résultat.');
  }
  if (settingsSmoke) {
    const fixture = await dispatchToneSearchFixture(action, input, {
      vault: resourceFiles, resources: () => store.listResources(),
      saveResources: rows => store.saveResources(rows), temporaryRoot: app.getPath('userData'),
    });
    if (fixture.handled) return fixture.value;
  }
  const rig = () => validateRig(input.rig,equipment,store.listResources());
  if (resourceTargetTransfers?.isBusy() && (['saveResource', 'deleteLibraryItems', 'importLocalResources', 'importLegacyResources',
    'importTone', 'saveHeadrushConnection', 'acknowledgeHeadrush', 'previewHeadrush', 'applyHeadrush', 'tone3000Download'].includes(action) ||
    action.startsWith('valetonBle') || action.startsWith('valeton.resource.'))) {
    throw new Error('Un transfert est déjà en cours. Attendez son résultat.');
  }
  switch(action) {
    case 'consumeLaunchContext': return launchContexts.consume();
    case 'resourceAuditStatus': return resourceAudit.status() ?? null;
    case 'resourceAuditRun': {
      if (resourceTargetTransfers?.isBusy() || isHeadrushWriting() || valetonBluetooth?.isWriting()) throw new Error('Un transfert est déjà en cours. Attendez son résultat.');
      return resourceAudit.run();
    }
    case 'resourceAuditOpenLibrary': {
      await mkdir(resourceFiles.directory, { recursive: true });
      const error = await shell.openPath(resourceFiles.directory); if (error) throw new Error('Ouverture de la bibliothèque locale impossible.');
      return null;
    }
    case 'resourceAuditAddFolder': {
      const selected = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      if (selected.canceled || !selected.filePaths[0]) return null;
      const path = selected.filePaths[0];
      if (!extraAuditRoots.some(root => root.path.toLowerCase() === path.toLowerCase())) extraAuditRoots.push({ path, allowWav: true });
      if (extraAuditRoots.length > 20) throw new Error('Maximum de 20 dossiers source atteint.');
      await writeFile(join(app.getPath('userData'), 'resource-audit-roots.json'), JSON.stringify({ schema: 1, roots: extraAuditRoots }, null, 2));
      return { count: extraAuditRoots.length };
    }
    case 'namCalibrationStatus': return namCalibration.status() ?? null;
    case 'namCalibrationRefresh': {
      if (resourceTargetTransfers?.isBusy() || isHeadrushWriting() || valetonBluetooth?.isWriting()) throw new Error('Un transfert est déjà en cours. Attendez son résultat.');
      const excluded = input.excludeRigIds;
      if (excluded !== undefined && (!Array.isArray(excluded) || excluded.length > 1000 || excluded.some(id => typeof id !== 'string' || id.length > 160))) throw new Error('Sélection de rigs invalide.');
      return namCalibration.run(!isolatedSmoke, { excludeRigIds: excluded as string[] | undefined });
    }
    case 'resourceTargetPreview': {
      if (isolatedSmoke) throw new Error('Vérification UI isolée : connexion matériel désactivée.');
      return resourceTargetTransfers.preview({ target: input.target, resourceId: input.resourceId, name: input.name });
    }
    case 'resourceTargetApply': {
      if (isolatedSmoke) throw new Error('Vérification UI isolée : connexion matériel désactivée.');
      return resourceTargetTransfers.apply({ target: input.target, resourceId: input.resourceId, previewId: input.previewId, confirm: input.confirm });
    }
    case 'resourceTargetRecover': {
      if (isolatedSmoke) throw new Error('Vérification UI isolée : connexion matériel désactivée.');
      return resourceTargetTransfers.recover({ target: input.target, resourceId: input.resourceId });
    }
    case 'tone3000Status': return tone3000Auth.ensureConnected();
    case 'tone3000Verify': return tone3000Auth.ensureConnected({ force: true });
    case 'tone3000SaveClientId': return tone3000Auth.saveClientId(input.clientId);
    case 'tone3000SetToken': {
      tone3000Auth.setToken(input.token);
      return tone3000Auth.ensureConnected({ force: true });
    }
    case 'tone3000Disconnect': return tone3000Auth.clear();
    case 'tone3000Start': {
      if (isolatedSmoke) throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
      const current = await tone3000Auth.ensureConnected();
      if (current.state === 'connected') throw new Error('Compte TONE3000 déjà connecté. Aucune nouvelle autorisation nécessaire.');
      if (current.state === 'offline') throw new Error(current.error ?? 'Vérification TONE3000 indisponible. Votre session enregistrée est conservée.');
      return tone3000Auth.start(appSettings.get().language);
    }
    case 'tone3000Poll': {
      if (isolatedSmoke) throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
      const result = await tone3000Auth.poll();
      if (result.state !== 'connected') return result;
      const status = await tone3000Auth.ensureConnected({ force: true });
      return { state: status.state === 'connected' ? 'connected' : 'unverified', status };
    }
    case 'tone3000Cancel': return tone3000Auth.cancel();
    case 'tone3000OpenLogin': {
      if (isolatedSmoke) throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
      const pending = tone3000Auth.status().pending;
      if (!pending) throw new Error('Connexion TONE3000 expirée. Recommencez.');
      await shell.openExternal(pending.verificationUri); return null;
    }
    case 'tone3000Inspect': {
      if (isolatedSmoke) throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
      return inspectToneAccess(String(input.url), {
        accessToken: () => tone3000Auth.accessToken(),
        refreshAccessToken: () => tone3000Auth.accessToken({ forceRefresh: true }),
      });
    }
    case 'tone3000Search': {
      if (isolatedSmoke) throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
      return searchWithToneSession(tone3000Auth, { query: input.query as string, format: input.format as 'nam' | 'ir', page: input.page as number | undefined,
        gear: input.gear as 'amp' | 'amp-cab' | 'cab' | undefined,
        sort: input.sort as 'best-match' | 'trending' | 'newest' | 'oldest' | 'downloads-all-time' | undefined });
    }
    case 'tone3000Download': {
      if (isolatedSmoke) throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.');
      const resources = await retainToneModel(String(input.url), String(input.modelId), resourceFiles,
        store.listResources(), app.getPath('temp'), {
          accessToken: () => tone3000Auth.accessToken(),
          refreshAccessToken: () => tone3000Auth.accessToken({ forceRefresh: true }),
        }, undefined, tone3000Assets);
      const saved = store.saveResources(resources);
      const maintenanceWarning = await maintainNamCalibrationAfterImport();
      const assetWarning = [typeof saved[0]?.metadata.assetWarning === 'string' ? saved[0].metadata.assetWarning : '', maintenanceWarning].filter(Boolean).join(' ');
      return { count: saved.length, resourceId: saved[0]?.id,
        ...(assetWarning ? { assetWarning } : {}) };
    }
    case 'exportToneResourceBundle': {
      const resource = store.listResources().find(row => row.id === input.id);
      if (!resource?.localFile) throw new Error('Fiche TONE3000 locale absente. Téléchargez à nouveau le modèle.');
      const chosen = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], title: t('Exporter fichier, fiche et image') });
      if (chosen.canceled || !chosen.filePaths[0]) return { message: 'Export annulé.' };
      await assertOutsideValetonReferences(chosen.filePaths[0], [app.getPath('userData'), dirname(valetonReferences.directory)]);
      const exported = await exportToneBundle(resource, resourceFiles, tone3000Assets, chosen.filePaths[0]);
      return { path: exported.path, message: exported.imageExported ? 'Fichier, fiche et image exportés.' : 'Fichier et fiche exportés. Aucune image locale disponible.' };
    }
    case 'browseHeadRushFiles': {
      if(typeof input.equipmentId!=='string'||typeof input.selector!=='string'||
        input.path!==undefined&&typeof input.path!=='string')throw new Error('Collection HeadRush invalide.');
      if(workbenchSmoke) return {equipmentId:input.equipmentId,selector:input.selector,
        host:'qa-offline.invalid',root:'Impulse Responses',path:'Impulse Responses',observedAt:new Date().toISOString(),
        entries:[{name:'QA Cabinet.wav',path:'Impulse Responses/QA/QA Cabinet.wav',kind:'file'}]};
      return browseHeadRushFilesFlat(headrushSettings.get().host,
        {equipmentId:input.equipmentId,selector:input.selector,path:input.path as string|undefined},equipment);
    }
    case 'reaperStatus': return reaper.status();
    case 'reaperLaunch': return reaper.launch();
    case 'reaperCatalog': return reaper.catalog();
    case 'reaperCreate': return reaper.create(input.name, input.starter);
    case 'reaperCreateFromToneRig': return createToneRigInReaper(reaper, toneSources, rig(), join(app.getPath('appData'), 'TONE3000', 'Presets'));
    case 'reaperCommand': return reaper.command(payload);
    case 'reaperSave': return reaper.save();
    case 'reaperOpen': return reaper.open(input.id);
    case 'reaperShowBridge': {
      await reaper.prepare();
      shell.showItemInFolder(reaper.scriptPath);
      return { path: reaper.scriptPath };
    }
    case 'bootstrap': return {rigs:await Promise.all(store.listRigs().map(async value=>{
      if(!value.toneNative)return value;
      try{return hydrateToneOrderGroups(value,await toneSources.read(value.toneNative));}
      catch(error){console.warn('TONE3000 routing metadata unavailable',value.id,error instanceof Error?error.message:String(error));return {...value,blocks:value.blocks.map(({toneOrderGroup:_group,...block})=>block)};}
    })),resources:store.listResources(),equipment,
      capabilities:await probeDevices(appSettings.get().language),ai:aiStatus(),valetonDonors:donorInfo(),
      settings:appSettings.get(),aiCredentials:credentials.status(),
      headrushConnection:headrushSettings.get(),valetonInventory:store.lastValetonInventory(),
      ...await aiUsageSnapshot()};
    case 'aiUsage': return aiUsage.list();
    case 'aiModels': return listAIModels(input);
    case 'aiProgress': return aiRuns.snapshot();
    case 'aiCancel': return aiRuns.cancel();
    case 'fretwiseLinkStatus': return fretwiseLink.status();
    case 'fretwiseConnect': return fretwiseLink.connect(input.origin, input.code);
    case 'fretwiseDisconnect': return fretwiseLink.disconnect();
    case 'pushRigToFretwise': {
      if (Object.keys(input).some(key => !['rigId', 'localRevision', 'filename', 'expectedRevision', 'operationId'].includes(key))
        || typeof input.rigId !== 'string' || !input.rigId || input.rigId.length > 160) {
        throw new Error('Sélection de rig FretWise invalide.');
      }
      const savedRig = store.listRigs().find(value => value.id === input.rigId);
      if (!savedRig) throw new Error('Enregistrez le rig dans la bibliothèque RigStudio avant de l’envoyer à FretWise.');
      if (!Number.isSafeInteger(input.localRevision) || savedRig.revision !== input.localRevision) {
        throw new Error('Le rig a changé depuis son ouverture. Rechargez-le avant de l’envoyer à FretWise.');
      }
      if (typeof input.filename !== 'string' || !Number.isSafeInteger(input.expectedRevision)
        || typeof input.operationId !== 'string') throw new Error('Association FretWise invalide.');
      return fretwiseLink.push({ rigId: input.rigId, localRevision: input.localRevision as number, filename: input.filename,
        expectedRevision: input.expectedRevision as number, operationId: input.operationId }, savedRig);
    }
    case 'saveSettings': return appSettings.save(payload);
    case 'setLanguage': return appSettings.setLanguage(input.language,input.revision);
    case 'setAIKey': return credentials.configure(payload);
    case 'saveHeadrushConnection': {
      if(isHeadrushWriting()) throw new Error('Un envoi HeadRush est en cours. Attendre son résultat avant de modifier la connexion.');
      const saved=headrushSettings.save(payload);
      invalidateHeadrushPreviews();
      resourceTargetTransfers.invalidate();
      return saved;
    }
    case 'acknowledgeHeadrush': {
      if(isHeadrushWriting()) throw new Error('Un envoi HeadRush est en cours.');
      if(input.confirm!==true) throw new Error('Confirmation de vérification du Core requise.');
      invalidateHeadrushPreviews();
      return requestHeadrush('acknowledge',{confirm:true});
    }
    case 'saveRig': {
      const checked = validateRig(payload, equipment, store.listResources());
      return store.saveRig(applyNamRigCalibration(checked, store.listResources(), equipment).rig);
    }
    case 'setPreferredRig': return store.setPreferredRig(String(input.id));
    case 'generationReview': {
      const current=rig();
      if(!current.generationTrace) throw new Error('Aucune trace disponible pour cette ancienne génération.');
      return reviewGeneration(await generationTraces.read(current.generationTrace.id),current);
    }
    case 'exportGenerationTrace': {
      const current=rig();
      if(!current.generationTrace) throw new Error('Aucune trace disponible pour cette ancienne génération.');
      const trace=await generationTraces.read(current.generationTrace.id);
      return saveFile(`${safeName(current.name)}-generation.json`,JSON.stringify(trace,null,2));
    }
    case 'deleteRig': store.deleteRig(String(input.id)); return null;
    case 'deleteLibraryItems': store.deleteLibraryItems(payload); return null;
    case 'saveResource': {
      const validated=validateResource(payload),file=validated.localFile;
      const previousResource=store.listResources().find(item=>item.id===validated.id);
      if(previousResource && validated.role!==previousResource.role) validated.metadata.roleUserConfirmed=true;
      if(previousResource && validated.description!==previousResource.description) validated.metadata.descriptionUserConfirmed=true;
      if(file) {
        const previous=store.listResources().find(item=>item.id===validated.id)?.localFile;
        if(!previous||file.sha256!==previous.sha256||file.format!==previous.format||file.byteLength!==previous.byteLength)await resourceFiles.read(file);
      }
      return store.saveResource(validated);
    }
    case 'importLocalResources': {
      const chosen=await dialog.showOpenDialog(window,{properties:['openFile','multiSelections'],
        title:t('Importer'),buttonLabel:t('Importer'),filters:[{name:t('Fichiers NAM et réponses impulsionnelles WAV'),extensions:['nam','wav']}]});
      if(chosen.canceled||!chosen.filePaths.length)return null;
      const imported=await resourceFiles.importFiles(chosen.filePaths,store.listResources());
      const saved = store.saveResources(enrichResources(imported).resources);
      const maintenanceWarning = await maintainNamCalibrationAfterImport();
      return {count:saved.length, ...(maintenanceWarning ? { maintenanceWarning } : {})};
    }
    case 'exportResourceFile': {
      const resource=store.listResources().find(item=>item.id===input.id);
      if(!resource?.localFile)throw new Error('Cette ressource ne possède pas de fichier conservé localement.');
      const file=resource.localFile,bytes=await resourceFiles.read(file);
      const chosen=await dialog.showSaveDialog(window,{defaultPath:join(app.getPath('documents'),file.fileName),
        title:t('Enregistrer une copie'),buttonLabel:t('Enregistrer'),filters:[{name:t('Copie du fichier local'),extensions:[file.format]}]});
      if(chosen.canceled||!chosen.filePath)return {message:'Export annulé.'};
      if(extname(chosen.filePath).toLowerCase()!=='.'+file.format)throw new Error(`Conservez l’extension .${file.format} du fichier original.`);
      await assertOutsideValetonReferences(chosen.filePath,[dirname(valetonReferences.directory),resourceFiles.directory]);
      await writeNewTonePreset(chosen.filePath,bytes);
      return {path:chosen.filePath,message:'Copie du fichier créée. Le catalogue et les appareils restent inchangés.'};
    }
    case 'importLegacyResources': {
      const chosen=await dialog.showOpenDialog(window,{properties:['openFile'],
        title:t('Importer'),buttonLabel:t('Importer'),defaultPath:legacyImportDefaultPath(),filters:[{name:t('Inventaire Studio'),extensions:['json']}]});
      if(chosen.canceled||!chosen.filePaths[0]) return null;
      const imported=await importLegacyResources(chosen.filePaths[0],store.listResources());
      return {count:store.saveResources(enrichResources(imported).resources).length};
    }
    case 'importTone': {
      const tone = await importTone(String(input.url), {
        accessToken: () => tone3000Auth.accessToken(),
        refreshAccessToken: () => tone3000Auth.accessToken({ forceRefresh: true }),
      });
      const existing = store.listResources().find(item=>item.id===tone.id);
      return store.saveResource(enrichResources([mergeToneRefresh(tone,existing)]).resources[0]);
    }
    case 'manualAnswer': return manualSessions.answer(String(input.sessionId ?? ''), String(input.response ?? ''));
    case 'manualRepair': return manualSessions.acceptRepair(String(input.sessionId ?? ''));
    case 'manualCancel': return manualSessions.cancel(String(input.sessionId ?? ''));
    case 'manualStart':
    case 'generate':
    case 'generateVariants': {
      // Reference regeneration validates a musical projection in generateRig;
      // removed resources from an old adaptation must not block that projection.
      let candidate=input.rig&&input.target!=='reference'?rig():undefined;
      const destination=input.target ?? (candidate?inferDesignTarget(candidate):'reference');
      if(destination==='valeton') {
        candidate=validateRig(withAutomaticValetonSource(candidate,valetonReferences.template),equipment,store.listResources());
        input.rig=candidate;
      }
      const toneBytes=destination==='tone3000'&&candidate?.toneNative?await toneSources.read(candidate.toneNative):undefined;
      const toneTemplate=toneBytes?decodeTonePresetRig(toneBytes):undefined;
      // Compilation belongs to the generation transaction: a failure is archived as rejected.
      const validateCandidate=async(generated:Rig)=>{
        if(generated.blocks.length && inferDesignTarget(generated)==='valeton') await exportDevice(generated,'valeton',{
          resources:store.listResources(),donors,
        });
        else if(generated.blocks.length && inferDesignTarget(generated)==='headrush') await exportDevice(generated,'headrush',{
          resources:store.listResources(),
        });
        else if(generated.blocks.length && inferDesignTarget(generated)==='tone3000') {
          if(!generated.toneNative)throw new Error('Source TONE3000 absente. Réimportez un .t3kpreset.');
          composeTonePresetRig(generated,toneBytes??await toneSources.read(generated.toneNative),{name:generated.name});
        }
      };
      if(action==='manualStart') {
        if(destination==='reference')return manualSessions.start(transport=>
          generateRigManually(input as unknown as GenerationInput,store.listResources(),equipment,toneTemplate,donors,validateCandidate,transport));
        if(!candidate||!['headrush','valeton','tone3000'].includes(String(destination)))throw new Error('Choisissez une conception et un appareil pour créer son adaptation.');
        const variant=destination==='tone3000'?'source':input.variant;
        if(variant!=='internal'&&variant!=='nam'&&variant!=='source')throw new Error('Choisissez la variante : modèles internes ou captures NAM.');
        const source=candidate,target=destination as Target;
        return manualSessions.start(async transport=>{
          const generated=await generateRigManually({...input,rig:adaptationDraft(source,target,variant),target,variant} as unknown as GenerationInput,
            store.listResources(),equipment,toneTemplate,donors,validateCandidate,transport,source);
          return store.saveRig(applyNamRigCalibration(generated,store.listResources(),equipment).rig);
        });
      }
      // A copy-paste exchange may stay open meanwhile: the two modes are independent.
      const startRun=<T>(parts:number,work:()=>Promise<T>)=>aiRuns.start({...aiRunDescription(),target:destination as DesignTarget,parts},work);
      if(action==='generateVariants') {
        if(!candidate||!['headrush','valeton','tone3000'].includes(String(destination)))throw new Error('Choisissez une conception et un appareil pour créer ses adaptations.');
        if(input.variant!==undefined&&input.variant!=='internal'&&input.variant!=='nam')throw new Error('Choisissez la variante : modèles internes ou captures NAM.');
        const parts=destination==='tone3000'||input.variant?1:2;
        return startRun(parts,()=>aiUsage.runAction({kind:'adaptation',target:destination as Target},()=>
          generateRigVariants({...input,rig:candidate,target:destination} as GenerationInput & {rig:Rig;target:Target},store.listResources(),equipment,donorInfo().modelIds,toneTemplate,donors,validateCandidate,generated=>store.saveRig(applyNamRigCalibration(generated,store.listResources(),equipment).rig)),
          result=>!result.rigs.length?'failed':result.unavailable.length?'partial':'completed'));
      }
      if(!['reference','headrush','valeton','tone3000'].includes(String(destination)))throw new Error('Cible de génération inconnue.');
      return startRun(1,()=>aiUsage.runAction({kind:destination==='reference'?'generation':'adaptation',target:destination as DesignTarget},()=>
        generateRig(input as unknown as GenerationInput,store.listResources(),equipment,donorInfo().modelIds,toneTemplate,donors,validateCandidate)));
    }
    case 'probeDevices': return probeDevices(appSettings.get().language);
    case 'valetonBleScan': return valetonBluetooth.scan();
    case 'valetonBlePickResource': {
      const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], title: t('Importer'), buttonLabel: t('Importer'),
        filters: [{ name: 'GP-150 NAM / IR / SnapTone', extensions: ['nam', 'namb', 'wav', 'clo', 'vtsi'] }] });
      return selected.canceled || !selected.filePaths[0] ? null : valetonResourceUploads.pick(selected.filePaths[0]);
    }
    case 'valetonBlePreviewResource': return valetonResourceUploads.preview({ fileId: input.fileId, address: input.address, slot: input.slot, name: input.name,
      backupFileId: input.backupFileId, backupOriginalConfirmed: input.backupOriginalConfirmed });
    case 'valeton.resource.delete.preview': return valetonResourceUploads.deletePreview({ address: input.address, kind: input.kind, slot: input.slot,
      backupFileId: input.backupFileId, backupOriginalConfirmed: input.backupOriginalConfirmed });
    case 'valeton.resource.delete.apply': {
      const { result, deletedTarget } = await valetonResourceUploads.deleteApply({ previewId: input.previewId, confirmed: input.confirmed, acknowledgementUsed: input.acknowledgementUsed });
      if (deletedTarget) {
        // Release this installation before another Bluetooth read, retaining all
        // descriptions, rig references, local files and other-device bindings.
        try {
          const changed = valetonDeletionUpdates(store.listResources(), deletedTarget, new Date().toISOString());
          if (changed.length) store.saveResources(changed);
          result.resources = store.listResources();
        } catch (error) {
          result.warnings = [...result.warnings ?? [], 'Le fichier est supprimé du GP-150, mais la bibliothèque locale doit être actualisée.'];
          console.warn('GP-150 resource deletion persistence', error instanceof Error ? error.message : String(error));
        }
        try {
          const synced = store.syncValetonInventory(await valetonBluetooth.inventory(deletedTarget.address));
          result.inventory = synced.inventory; result.resources = synced.resources; result.sync = synced.summary;
        } catch (error) {
          result.warnings = [...result.warnings ?? [], 'Le fichier est supprimé du GP-150, mais la liste des fichiers doit être actualisée.'];
          console.warn('GP-150 inventory after deletion receipt', error instanceof Error ? error.message : String(error));
        }
      }
      return result;
    }
    case 'valetonBleUploadResource': {
      const outcome = await valetonResourceUploads.apply({ previewId: input.previewId, confirmed: input.confirmed, acknowledgementOccupied: input.acknowledgementOccupied });
      const { result, association } = outcome;
      if (association && result.uploaded && result.verified && !result.recoveryRequired) try {
        const synced = store.syncValetonInventory(await valetonBluetooth.inventory(association.address));
        const current = store.listResources(); let proposed = association.resource;
        const previous = current.find(resource => resource.id === proposed.id);
        if (previous) proposed = { ...previous, kind: proposed.kind, revision: previous.revision,
          metadata: { ...previous.metadata, valetonUpload: proposed.metadata.valetonUpload, valetonObservation: proposed.metadata.valetonObservation },
          bindings: [...previous.bindings.filter(binding => binding.target !== 'valeton'), ...proposed.bindings.filter(binding => binding.target === 'valeton')] };
        const replaced = current.filter(resource => resource.id !== proposed.id && resource.kind === association.kind
          && resource.bindings.some(binding => binding.target === 'valeton' && binding.slot === association.slot && binding.confirmed))
          .map(resource => ({ ...resource, bindings: resource.bindings.map(binding => binding.target === 'valeton' ? { ...binding, confirmed: false } : binding),
            metadata: { ...resource.metadata, valetonObservation: { ...(resource.metadata.valetonObservation as Record<string, unknown> ?? {}),
              present: false, status: 'replaced-by-upload' } } }));
        store.saveResources([...replaced, proposed]);
        result.inventory = synced.inventory; result.resources = store.listResources(); result.sync = synced.summary;
      } catch (error) {
        result.warnings = [...result.warnings ?? [], 'Le fichier a été envoyé au GP-150, mais sa fiche locale doit être actualisée.'];
        console.warn('GP-150 resource persistence after upload receipt', error instanceof Error ? error.message : String(error));
      }
      return result;
    }
    case 'valetonBleInventory': {
      const synced=store.syncValetonInventory(await valetonBluetooth.inventory(input.address));
      return {...synced.inventory,resources:synced.resources,sync:synced.summary};
    }
    case 'valetonBleReadPreset': {
      const synced=store.syncValetonInventory(await valetonBluetooth.inventory(input.address));
      return {...await valetonBluetooth.readPreset(input.address,input.slot),
        inventory:synced.inventory,resources:synced.resources,sync:synced.summary};
    }
    case 'valetonBleTestRig': {
      const synced=store.syncValetonInventory(await valetonBluetooth.inventory(input.address));
      return {...await valetonBluetooth.testRig(input.address,input.slot,rig(),input.confirmed),
        inventory:synced.inventory,resources:synced.resources,sync:synced.summary};
    }
    case 'valetonBleSaveRig': {
      // Refresh installations before compilation: a stale slot declaration must
      // not silently select a newly replaced capture on the pedalboard.
      const synced=store.syncValetonInventory(await valetonBluetooth.inventory(input.address));
      const result=await valetonBluetooth.saveRig(input.address,input.slot,rig(),input.name,input.confirmed);
      let inventory=synced.inventory;
      if(result.saved&&result.verified)try {
        store.recordValetonSavedPreset(String(input.address),result.slot,result.name);
        inventory=store.lastValetonInventory()??inventory;
      }catch(error) {
        // Hardware success is already proven. A library error must never erase
        // its receipt or encourage another upload of the same rig.
        result.warnings=[...(result.warnings??[]),'Le rig est enregistré sur le GP-150, mais la liste locale des presets doit être actualisée.'];
        console.warn('GP-150 inventory persistence after verified save',error instanceof Error?error.message:String(error));
      }
      return {...result,inventory,resources:synced.resources,sync:synced.summary};
    }
    case 'previewHeadrush': return previewHeadrush(rig(),store.listResources(),typeof input.name==='string'?input.name:undefined);
    case 'exportHistory': return exportHistory.list(String(input.rigId));
    case 'resolveValetonSettings': {
      const value=validateRig(withAutomaticValetonSource(rig(),valetonReferences.template),equipment,store.listResources());
      return validateRig(hydrateValetonRig(value,donors,store.listResources()).rig,equipment,store.listResources());
    }
    case 'applyHeadrush': {
      const value=rig(),result=await applyHeadrush(value,store.listResources(),{previewId:String(input.previewId),confirm:input.confirm===true,exportName:typeof input.name==='string'?input.name:undefined});
      const warning=await rememberExport(value,{target:'headrush',mode:'device',exportName:String(result.rigName??value.name)});
      return warning?{...result,notes:[...(Array.isArray(result.notes)?result.notes:[]),warning]}:result;
    }
    case 'exportPdf':
    case 'exportJson': {
      const value=rig(),pdf=action==='exportPdf',bytes=pdf?await pdfBytes(value):Buffer.from(JSON.stringify(value,null,2));
      const saved=await saveFile(safeName(value.name)+(pdf?'.pdf':'.rig.json'),bytes);
      if(!saved)return null;
      const warning=await rememberExport(value,{target:pdf?'pdf':'json',mode:'file',exportName:value.name,filePath:saved.path,bytes});
      return {...saved,...(warning?{message:warning}:{})};
    }
    case 'importRig': {
      const chosen = await dialog.showOpenDialog(window,{title:t('Importer'),buttonLabel:t('Importer'),properties:['openFile'],filters:[{name:t('Rigs et presets'),extensions:['json','prst','t3kpreset']}]});
      if(chosen.canceled||!chosen.filePaths[0]) return null;
      const path=chosen.filePaths[0];
      let value: Rig;
      if(extname(path).toLowerCase()==='.prst') {
        value=await importValetonPrst(path);
      } else if(extname(path).toLowerCase()==='.t3kpreset') {
        value=await readToneRig(path);
      } else {
        if((await stat(path)).size>512*1024) throw new Error('Fichier trop volumineux.');
        const bytes=await readFile(path);
        if(bytes.byteLength>512*1024) throw new Error('Fichier trop volumineux.');
        value=validateRig(JSON.parse(bytes.toString('utf8')),equipment,store.listResources());
        if(value.toneNative)await toneSources.read(value.toneNative);
      }
      return store.saveRig({...value,id:randomUUID(),revision:0});
    }
    case 'importTonePreset': {
      const value=await chooseToneRig();
      return value?store.saveRig({...value,id:randomUUID(),revision:0}):null;
    }
    case 'attachToneSource': {
      const value=rig(),source=await chooseToneRig();
      return source?validateRig(withToneSource(value,source),equipment,store.listResources()):null;
    }
    case 'attachValetonSource': {
      const value=rig();
      let source:Rig;
      if(input.donorSha256!==undefined) {
        const donor=donors.find(item=>item.sha256===input.donorSha256);
        if(!donor) throw new Error('Preset source absent de la banque. Actualisez la bibliothèque.');
        source=decodeValetonPrst(Buffer.from(donor.dataBase64,'base64'));
      } else {
        const chosen=await dialog.showOpenDialog(window,{title:t('Importer'),buttonLabel:t('Importer'),properties:['openFile'],filters:[{name:t('Source GP-150'),extensions:['prst']}]});
        if(chosen.canceled||!chosen.filePaths[0]) return null;
        source=await importValetonPrst(chosen.filePaths[0]);
      }
      return validateRig(withValetonSource(value,source),equipment,store.listResources());
    }
    case 'importValetonDonors': {
      const chosen=await dialog.showOpenDialog(window,{properties:['openFile','multiSelections'],
        title:t('Importer'),buttonLabel:t('Importer'),filters:[{name:t('Presets sources GP-150'),extensions:['prst']}]});
      if(chosen.canceled||!chosen.filePaths.length) return null;
      const imported=await importValetonDonors(chosen.filePaths);
      userDonors=await persistDonors(donorPath,userDonors,imported);
      donors=mergeValetonLibraries(userDonors,valetonReferences.donors);
      return donorInfo();
    }
    case 'exportDevice': {
      let value=rig();
      if(!['headrush','valeton','tone3000'].includes(String(input.target))) throw new Error('Appareil inconnu.');
      const requested=input.options?object(input.options):{};
      if(input.target==='valeton'&&requested.format!=='transfer') {
        if(!Number.isInteger(requested.slot)||Number(requested.slot)<0||Number(requested.slot)>199) throw new Error('Choisissez explicitement le slot GP-150 du nouveau preset, de 0 à 199.');
        value=validateRig(withAutomaticValetonSource(value,valetonReferences.template),equipment,store.listResources());
      }
      if(input.target==='tone3000' && requested.format==='transfer') {
        const bytes=await pdfBytes(value,'tone3000'),saved=await saveFile(safeName(value.name)+'-tone3000-fiche.pdf',bytes);
        if(!saved)return {message:'Export annulé.'};
        const warning=await rememberExport(value,{target:'tone3000',mode:'file',exportName:value.name,filePath:saved.path,bytes});
        return {...saved,message:['Fiche PDF créée. Reproduire les réglages puis sauvegarder dans TONE3000 ; ce PDF ne s’importe pas dans le plugin.',warning].filter(Boolean).join(' ')};
      }
      if(input.target==='tone3000') {
        if(!value.toneNative)throw new Error('Associez un .t3kpreset source avant de créer un preset TONE3000.');
        const source=await toneSources.read(value.toneNative);
        const name=typeof requested.name==='string'?requested.name:value.name;
        const bytes=composeTonePresetRig(value,source,{name});
        const saved=await saveTonePreset(value,name,bytes);
        if(!saved)return {message:'Export annulé.'};
        const warning=await rememberExport(value,{target:'tone3000',mode:'file',exportName:name,filePath:saved.path,bytes});
        return {...saved,message:[`Preset .t3kpreset créé sous un autre nom. Captures et routage source conservés. Placez le fichier directement dans ${join(app.getPath('appData'),'TONE3000','Presets')}, puis rouvrez TONE3000 : Your Presets. Dossier accessible dans Settings → Plugin Settings → Presets → Open presets folder. Réglages à vérifier à l’écoute.`,warning].filter(Boolean).join(' ')};
      }
      const options={
        name:typeof requested.name==='string'?requested.name:undefined,
        slot:typeof requested.slot==='number'?requested.slot:undefined,
        format:requested.format==='transfer'?'transfer' as const:'native' as const,
        resources:store.listResources(),donors,
      };
      const result=await exportDevice(value,input.target as Target,options);
      if(result.data && result.fileName) {
        const actualName=input.target==='headrush'&&options.format==='native'
          ?String((JSON.parse(Buffer.from(result.data).toString('utf8')) as {rig:{name:string}}).rig.name)
          :options.name??value.name;
        const saved=input.target==='valeton'&&options.format==='native'
          ?await saveValetonPreset(result.fileName,result.data):await saveFile(result.fileName,result.data);
        if(!saved)return {message:'Export annulé.'};
        const warning=await rememberExport(value,{target:input.target as Target,mode:'file',exportName:actualName,presetSlot:input.target==='valeton'&&options.format==='native'?options.slot:undefined,filePath:saved.path,bytes:result.data});
        return {...saved,message:[result.message,warning].filter(Boolean).join(' ')};
      }
      return {message:result.message};
    }
    case 'openExternal': {
      const url=new URL(String(input.url));
      if(url.protocol!=='https:'||url.username||url.password) throw new Error('Lien HTTPS attendu.');
      await shell.openExternal(url.href);return null;
    }
    default: throw new Error('Action inconnue.');
  }
}

/** Accounting failures remain visible without hiding the user's local library. */
async function aiUsageSnapshot() {
  try { return {aiUsage:await aiUsage.list(),aiUsageError:''}; }
  catch { return {aiUsage:[],aiUsageError:'Historique des coûts indisponible. Actualisez pour réessayer.'}; }
}

/** A retained download must not be advertised as failed when later library maintenance is unavailable. */
async function maintainNamCalibrationAfterImport(): Promise<string | undefined> {
  try { await namCalibration.run(false, { applyRigs: false }); return undefined; }
  catch { return 'Fichier conservé ; correction NAM différée. Consultez le rapport des niveaux.'; }
}

async function start(): Promise<void> {
  equipment=[...REFERENCE_CATALOG,...await localDeviceEquipment(),...tonePresetEquipment()];
  const directory=app.getPath('userData');
  reaper = new ReaperService(join(directory, 'reaper'), {
    templatePath: app.isPackaged ? join(process.resourcesPath, 'reaper', 'bridge.lua') : resolve(base, '../resources/reaper/bridge.lua'),
  });
  appSettings=new SettingsStore(join(directory,'settings.json'));
  fretwiseLink=new FretWiseLinkStore(join(directory,'fretwise-link.json'),{
    available:()=>safeStorage.isEncryptionAvailable()&&(process.platform!=='linux'||safeStorage.getSelectedStorageBackend()!=='basic_text'),
    encrypt:value=>safeStorage.encryptString(value),decrypt:value=>safeStorage.decryptString(Buffer.from(value)),
  });
  credentials=new CredentialStore(join(directory,'ai-credentials.json'),{
    available:()=>safeStorage.isEncryptionAvailable()&&(process.platform!=='linux'||safeStorage.getSelectedStorageBackend()!=='basic_text'),
    encrypt:value=>safeStorage.encryptString(value),decrypt:value=>safeStorage.decryptString(Buffer.from(value)),
  });
  tone3000Auth = new Tone3000Auth(join(directory, 'tone3000-connection.json'), {
    available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(Buffer.from(value)),
  }, settingsSmoke ? { fetch: toneSessionSmokeTransport() } : isolatedSmoke ? { fetch: async () => { throw new Error('Vérification isolée : accès réseau TONE3000 désactivé.'); } } : {});
  configureAISettings({settings:()=>appSettings.get(),key:provider=>credentials.key(provider),
    research:rig=>recoverResearchEvidence(rig,id=>generationTraces.read(id),parseProviderResponse)});
  if(adaptationActionsSmoke)configureAdaptationActionsProvider(()=>appSettings.get());
  generationTraces=new GenerationTraceVault(join(directory,'generation-traces'));
  aiUsage=new AIUsageLedger(join(directory,'ai-usage'));
  exportHistory=new ExportHistoryVault(join(directory,'export-history'));
  configureGenerationTracing(async trace=>{
    // Account for a paid attempt even when its larger evidence archive cannot be written.
    let archiveError:unknown;
    try { await generationTraces.save(trace); } catch(error) { archiveError=error; }
    // A pasted answer costs nothing here and runs outside any usage action: archive only.
    // So does RigStudio's own repair of an answer already paid for.
    if(trace.provider==='manual'||trace.request.payload.mode==='local-repair') { if(archiveError)throw archiveError; return; }
    try { await aiUsage.recordTrace(trace); }
    catch(error) { aiUsage.markIncomplete(); throw error; }
    if(archiveError)throw archiveError;
  },{required:true});
  if(isolatedSmoke) {
    const inside=relative(resolve(base,'../artifacts'),resolve(directory));
    if(!process.env.RIGSTUDIO_DATA_DIR||!inside||inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside))throw new Error('Le smoke NAM/IR exige une bibliothèque isolée dans artifacts.');
  }
  toneSources=new ToneSourceVault(join(directory,'tone3000-sources'));
  const legacyResourceFiles = new ResourceFileVault(join(directory, 'resource-files'));
  resourceFiles=new ResourceFileVault(isolatedSmoke ? join(directory, 'local-library') : join(app.getPath('documents'), 'RigStudio', 'Bibliotheque'));
  await mkdir(resourceFiles.directory, { recursive: true });
  tone3000Assets=new Tone3000AssetVault(join(directory,'tone3000-assets'));
  headrushSettings=new HeadrushConnectionStore(join(directory,'headrush-connection.json'),isolatedSmoke?'qa-offline.invalid':legacyHeadrushHost);
  if(headrushSettings.get().revision===0) headrushSettings.save(headrushSettings.get());
  const nativeRoot=app.isPackaged?join(process.resourcesPath,'native'):resolve(base,'../native-dist/headrush-worker');
  headrushWorker=new HeadrushWorker(join(nativeRoot,process.platform==='win32'?'headrush-worker.exe':'headrush-worker'));
  configureHeadrushRuntime({request:isolatedSmoke?async(action,payload)=>{
    if(adaptationActionsSmoke&&action==='validate')return headrushWorker.request(action,payload);
    throw new Error('Vérification UI isolée : connexion matériel désactivée.');
  }:headrushWorker.request,connection:()=>headrushSettings.get(),
    dataDirectory:join(directory,'headrush')});
  donorPath=join(directory,'valeton-donors.json');
  userDonors=await loadDonors(donorPath);
  const referencesRoot=app.isPackaged?join(process.resourcesPath,'references','valeton-gp150','v1'):resolve(base,'../resources/valeton-gp150/v1');
  valetonReferences=await loadValetonReferences(referencesRoot);
  donors=mergeValetonLibraries(userDonors,valetonReferences.donors);
  store=new Store(join(directory,'library.sqlite'),equipment);
  await store.initialize();
  if (!isolatedSmoke) {
    const maintainSession = () => { void tone3000Auth.ensureConnected().catch(() => console.warn('Vérification TONE3000 indisponible. Votre session enregistrée est conservée.')); };
    maintainSession();
    tone3000Maintenance = setInterval(maintainSession, 60_000);
    tone3000Maintenance.unref();
    app.on('browser-window-focus', maintainSession);
    powerMonitor.on('resume', maintainSession);
    app.once('will-quit', () => {
      app.removeListener('browser-window-focus', maintainSession);
      powerMonitor.removeListener('resume', maintainSession);
    });
  }
  headrushResourceUploader = new HeadRushResourceUploader({ vault: resourceFiles,
    connection: () => headrushSettings.get(), journalDirectory: join(directory, 'headrush-resource-imports'),
    accessToken: () => tone3000Auth.accessToken(),
    ...(isolatedSmoke ? { fetch: async () => { throw new Error('Vérification UI isolée : connexion matériel désactivée.'); } } : {}),
  });
  const toneLocalTransfers = new Tone3000LocalTransfers({ vault: resourceFiles, assets: tone3000Assets,
    appDataDirectory: isolatedSmoke ? join(directory, 'local-software', 'TONE3000') : join(app.getPath('appData'), 'TONE3000') });
  resourceTargetTransfers = new ResourceTargetTransfers({
    resource: id => store.listResources().find(resource => resource.id === id),
    save: resource => store.saveResource(resource), headrush: headrushResourceUploader, local: toneLocalTransfers,
    hardwareBusy: () => isHeadrushWriting() || valetonBluetooth?.isWriting() === true,
    invalidateRigPreviews: invalidateHeadrushPreviews,
  });
  const bluetoothEvidenceDirectory=join(directory,'valeton-bluetooth');
  valetonBluetooth=new ValetonBluetooth({request:valetonBluetoothSmoke
    ?createValetonBluetoothSmokeRequest(bluetoothEvidenceDirectory,valetonReferences.template)
    :valetonResourceUploadSmoke?createValetonResourceUploadSmokeRequest()
    :valetonResourceDeleteSmoke?createValetonResourceDeleteSmokeRequest()
    :isolatedSmoke?async()=>{throw new Error('Vérification UI isolée : connexion matériel désactivée.');}:headrushWorker.request,
    evidenceDirectory:bluetoothEvidenceDirectory,template:valetonReferences.template,
    donors:()=>donors,resources:()=>store.listResources()});
  valetonResourceUploads = new ValetonResourceUploads({ bluetooth: valetonBluetooth, directory: join(directory, 'valeton-resource-files'),
    resources: () => store.listResources(), rigs: () => store.listRigs() });
  if (valetonResourceUploadSmoke) valetonResourceSmokeDispatch = createValetonResourceUploadSmokeDispatch(bluetoothEvidenceDirectory);
  if (valetonResourceDeleteSmoke) valetonResourceDeleteSmokeDispatch = createValetonResourceDeleteSmokeDispatch(bluetoothEvidenceDirectory);
  const deletedResources=new Set(store.deletedResourceIds());
  referenceResourcesRestored=await restoreValetonReferences(join(directory,'reference-restores'),valetonReferences.manifestSha256,
    valetonReferences.inventory.filter(resource=>!deletedResources.has(resource.id)),()=>store.listResources(),resources=>store.saveResources(resources));
  await migrateResourceEvidence(store,join(directory,'library.sqlite'));
  for (const resource of store.listResources().filter(value => value.localFile)) {
    try { await resourceFiles.read(resource.localFile!); }
    catch {
      try { await resourceFiles.importBytes(await legacyResourceFiles.read(resource.localFile!), resource.localFile!.fileName, store.listResources()); }
      catch { console.warn('Copie locale manquante ; audit de bibliothèque disponible.'); }
    }
  }
  try {
    const saved: unknown = JSON.parse(await readFile(join(directory, 'resource-audit-roots.json'), 'utf8'));
    const roots = object(saved).roots;
    if (object(saved).schema === 1 && Array.isArray(roots) && roots.length <= 20) extraAuditRoots = roots.flatMap(value => {
      const row = object(value);
      return typeof row.path === 'string' && isAbsolute(row.path) && typeof row.allowWav === 'boolean' ? [{ path: row.path, allowWav: row.allowWav }] : [];
    });
  } catch { extraAuditRoots = []; }
  resourceAudit = new ResourceLibraryAudit({ store, vault: resourceFiles,
    backup: () => backupNamLibrary(join(directory, 'library.sqlite')),
    scan: async accept => {
      const roots: { path: string; target: 'disk' | 'tone3000' | 'reaper'; allowWav?: boolean }[] = isolatedSmoke ? [] : [
        { path: app.getPath('downloads'), target: 'disk' },
        { path: app.getPath('documents'), target: 'disk' },
        { path: join(app.getPath('appData'), 'TONE3000'), target: 'tone3000', allowWav: true },
        ...(process.platform === 'win32' ? [{ path: join(process.env.ProgramData || 'C:/ProgramData', 'TONE3000', 'Presets'), target: 'tone3000' as const, allowWav: true }] : []),
        { path: join(app.getPath('appData'), 'REAPER'), target: 'reaper' },
        { path: join(app.getPath('documents'), 'REAPER Media'), target: 'reaper' },
        { path: join(directory, 'reaper'), target: 'reaper' },
        { path: join(directory, 'tone3000-sources'), target: 'disk' },
        { path: legacyResourceFiles.directory, target: 'disk', allowWav: true },
        ...extraAuditRoots.map(root => ({ ...root, target: 'disk' as const })),
      ];
      const uniqueRoots = new Map<string, typeof roots[number]>();
      for (const root of roots) {
        const key = `${root.target}:${resolve(root.path).toLowerCase()}`, previous = uniqueRoots.get(key);
        uniqueRoots.set(key, { ...root, allowWav: root.allowWav || previous?.allowWav });
      }
      // Explicit software and musical roots must finish before a broad Documents fallback
      // can consume the bounded traversal budget or claim a project as a generic disk file.
      const priority = (root: typeof roots[number]) => root.target === 'tone3000' ? 0 : root.target === 'reaper' ? 1 : root.allowWav ? 2 : 3;
      const ordered = [...uniqueRoots.values()].sort((a, b) => priority(a) - priority(b));
      const result = await scanResourceFiles(ordered, accept, { exclude: [resourceFiles.directory] });
      if (!isolatedSmoke) {
        const recovered = await recoverValetonUploadSources(join(directory, 'valeton-bluetooth'), accept);
        result.scanned += recovered.scanned; result.warnings.push(...recovered.warnings);
      }
      return result;
    },
    ...(!isolatedSmoke ? {
      checkSoftware: async resource => {
        const binding = resource.bindings.find(value => value.target === 'tone3000');
        if (!binding?.fileName) return undefined;
        const root = resolve(app.getPath('appData'), 'TONE3000', 'Presets');
        const installation = object(resource.metadata.tone3000LocalInstallation ?? {});
        const expected = typeof installation.presetPath === 'string' ? resolve(installation.presetPath) : join(root, binding.fileName);
        if (!expected.toLowerCase().startsWith((root + sep).toLowerCase()) || basename(expected) !== binding.fileName) return { location: expected, presence: 'unreachable' as const };
        try { const info = await lstat(expected); return { location: expected, presence: info.isFile() && !info.isSymbolicLink() ? 'present' as const : 'unreachable' as const }; }
        catch (error) { return { location: expected, presence: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' as const : 'unreachable' as const }; }
      },
      headrush: async () => auditHeadRushFiles(headrushSettings.get().host),
      valeton: async () => {
        let address = store.lastValetonInventory()?.device.id;
        let inventory;
        if (address) try { inventory = await valetonBluetooth.inventory(address); } catch { console.warn('Adresse GP-150 précédente indisponible ; nouvelle détection.'); }
        if (!inventory) {
          const scanned = await valetonBluetooth.scan();
          const devices = scanned.devices.filter(device => /GP.?150/i.test(device.name));
          if (devices.length !== 1) throw new Error('GP-150 non identifié.');
          address = devices[0].id;
          inventory = await valetonBluetooth.inventory(address);
        }
        const complete = isValetonAuditComplete(inventory);
        if (complete) store.syncValetonInventory(inventory);
        return { files: auditValetonFiles(inventory), complete, warnings: [
          'GP-150 : noms et slots relus ; export binaire non pris en charge.',
          ...(!complete ? ['GP-150 : certains noms NAM/IR sont illisibles ; inventaire partiel, aucune absence ni affectation déduite.'] : []),
        ] };
      },
      recover: resource => recoverToneAuditResource(resource, { accessToken: () => tone3000Auth.accessToken(), refreshAccessToken: () => tone3000Auth.accessToken({ forceRefresh: true }) }),
    } : {}),
    persistReport: async report => {
      const index = { schema: 1, checkedAt: report.checkedAt, files: report.entries.filter(entry => entry.local === 'present' && entry.sha256)
        .map(entry => ({ sha256: entry.sha256, file: `${entry.sha256}.${entry.kind === 'nam' ? 'nam' : 'wav'}`, name: entry.name, kind: entry.kind, locations: entry.locations })) };
      try { await writeFile(join(resourceFiles.directory, 'library.index.json'), JSON.stringify(index, null, 2)); }
      catch { report.warnings.push('Index du dossier non enregistré ; fichiers et catalogue conservés.'); }
      try { await writeFile(join(directory, 'resource-audit-report.json'), JSON.stringify(report, null, 2)); }
      catch { report.warnings.push('Rapport non enregistré sur disque ; fichiers et catalogue conservés.'); }
    },
  });
  try {
    const path = join(directory, 'resource-audit-report.json'), info = await stat(path);
    if (info.isFile() && info.size < 16 * 1024 * 1024) resourceAudit.restore(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Ancien rapport d’audit illisible ; une nouvelle vérification est disponible.'); }
  namCalibration = new NamCalibrationService({ store, equipment, read: file => resourceFiles.read(file),
    minAuthorIntervalMs: 750,
    backup: () => backupNamLibrary(join(directory, 'library.sqlite')),
    embedded: async rig => rig.toneNative ? inspectEmbeddedNamCalibration(await toneSources.read(rig.toneNative)) : [],
    ...(!isolatedSmoke ? { author: async (url: string) => {
      const source = await readToneAuthor(url, { accessToken: () => tone3000Auth.accessToken(),
        refreshAccessToken: () => tone3000Auth.accessToken({ forceRefresh: true }) });
      const facts = object(source.metadata.publicFacts ?? {});
      return { description: source.description, url: source.url,
        ...(typeof facts.modelsCount === 'number' ? { modelsCount: facts.modelsCount } : {}) };
    } } : {}),
  });
  await namCalibration.run().catch(() => console.warn('Correction NAM différée. Bibliothèque ouverte ; consultez le rapport des niveaux.'));
  ipcMain.handle('rigstudio',async(event,action:unknown,payload:unknown)=>{
    if(event.sender!==window.webContents || event.senderFrame!==window.webContents.mainFrame || typeof action!=='string') throw new Error('Origine IPC refusée.');
    try {return await dispatch(action,payload);}
    catch(error) {throw new Error(translateMessage(appSettings.get().language,error instanceof Error?error.message:'Échec.'));}
  });
  window=new BrowserWindow({width:1440,height:960,minWidth:800,minHeight:600,title:'RigStudio',
    backgroundColor:'#101315',show:false,webPreferences:{preload:join(base,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  window.removeMenu();window.setMenuBarVisibility(false);
  window.on('close',preventBluetoothTestShutdown);
  window.on('query-session-end',preventBluetoothTestShutdown);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.on('will-prevent-unload',event=>{
    // Verification deliberately leaves an unsaved QA draft to prove transfer preservation.
    // This isolated renderer owns no personal data and may close after writing its proof.
    if (isolatedSmoke) { event.preventDefault(); return; }
    const choice=dialog.showMessageBoxSync(window,{type:'question',title:t('Modifications non enregistrées'),
      message:t('Quitter RigStudio sans enregistrer les modifications ?'),
      buttons:[t('Rester dans RigStudio'),t('Quitter sans enregistrer')],defaultId:0,cancelId:0,noLink:true});
    if(choice===1) event.preventDefault();
  });
  if(dev) {
    createServer(async(req,res)=>{
      const origin=req.headers.origin;
      if(req.headers.host!=='127.0.0.1:5179' || (origin && origin!=='http://127.0.0.1:5178') || req.method!=='POST' || req.url!=='/rpc') {
        res.writeHead(403).end();return;
      }
      try {
        let size=0;const chunks:Buffer[]=[];
        for await(const chunk of req){size+=chunk.length;if(size>600*1024)throw new Error('Requête trop volumineuse.');chunks.push(chunk);}
        const body=object(JSON.parse(Buffer.concat(chunks).toString()));
        if(body.action==='setAIKey'||String(body.action).startsWith('tone3000')||String(body.action).startsWith('namCalibration')||String(body.action).startsWith('resourceAudit')||String(body.action).startsWith('resourceTarget'))throw new Error('Gestion des clés disponible uniquement dans l’application installée.');
        const data=await dispatch(String(body.action),body.payload);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data??null));
      }catch(error){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:translateMessage(appSettings.get().language,error instanceof Error?error.message:'Échec.')}));}
    }).listen(5179,'127.0.0.1');
  }
  await window.loadFile(resolve(base,'../dist/index.html'));
  await splash?.seen();
  window.show();
  splash?.close();
  if(smoke) {
    const now=new Date().toISOString();
    const rig:Rig={id:randomUUID(),name:'Validation RigStudio',kind:'sound',description:'Son clair avec délai, contrôle de persistance et PDF.',tags:['validation'],notes:'Test logiciel hors appareil.',revision:0,createdAt:now,updatedAt:now,
      blocks:REFERENCE_CATALOG.slice(0,3).map(e=>({id:randomUUID(),equipmentId:e.id,name:e.name,enabled:true,settings:Object.fromEntries(e.parameters.map(p=>[p.key,p.default]))}))};
    const saved=store.saveRig(rig);
    const out=resolve(base,'../artifacts');await mkdir(out,{recursive:true});
    await writeFile(join(out,'smoke.pdf'),await pdfBytes(saved));
    await writeFile(join(out,'smoke.json'),JSON.stringify({saved:store.listRigs().some(r=>r.id===saved.id),equipment:equipment.length,ai:aiStatus(),capabilities:await probeDevices(appSettings.get().language),
      references:referenceInfo(),resources:store.listResources().length,namIRSeeded:referenceResourcesRestored,valetonDonors:{count:donors.length,userCount:userDonors.length,referenceCount:valetonReferences.donors.length}},null,2));
    if(resourceSmoke)await runResourceUiSmoke(window,out);
    if(settingsSmoke)await runSettingsUiSmoke(window,out);
    if(choicesSmoke)await runChoiceUiSmoke(window,out);
    if(workbenchSmoke)await runWorkbenchUiSmoke(window,out);
    if(launchSmoke)await runLaunchUiSmoke(window,app.getPath('userData'),url=>launchContexts.acceptUrl(url));
    if(adaptationActionsSmoke)await runAdaptationActionsUiSmoke(window,out);
    if(valetonBluetoothSmoke)await runValetonBluetoothUiSmoke(window,out);
    if(valetonResourceUploadSmoke)await runValetonResourceUploadUiSmoke(window,out);
    if(valetonResourceDeleteSmoke)await runValetonResourceDeleteUiSmoke(window,out);
    await writeFile(join(out,'desktop.png'),(await window.webContents.capturePage()).toPNG());
    app.quit();
  }
}

if(!app.requestSingleInstanceLock()) app.quit();
else {
  launchContexts.acceptArguments(process.argv);
  app.on('before-quit',preventBluetoothTestShutdown);
  app.on('second-instance',(_event,argv)=>{
    launchContexts.acceptArguments(argv);
    if(window&&!window.isDestroyed()) {if(window.isMinimized())window.restore();window.show();window.focus();}
  });
  app.on('open-url',(event,url)=>{
    event.preventDefault();
    if(launchContexts.acceptUrl(url)&&window&&!window.isDestroyed()) {if(window.isMinimized())window.restore();window.show();window.focus();}
  });
  app.whenReady().then(async()=>{
    // Installers declare this protocol too. Development never changes OS associations.
    if(app.isPackaged)app.setAsDefaultProtocolClient('rigstudio');
    // Automated screens measure the application itself.
    if(!smoke)splash=await openSplash(resolve(base,'../dist/splash.html'));
    await start();
  }).catch(error=>{splash?.close();if(smoke)console.error(error);else dialog.showErrorBox('RigStudio',String(error instanceof Error?error.message:error));app.exit(1);});
  // The splash screen can close before the main window exists: that is not a request to quit.
  app.on('window-all-closed',()=>{if(window)app.quit();});
  app.on('will-quit',()=>{if(tone3000Maintenance)clearInterval(tone3000Maintenance);headrushWorker?.close();store?.close();});
}
