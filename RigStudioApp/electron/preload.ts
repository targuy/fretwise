import { contextBridge, ipcRenderer } from 'electron';
const actions = new Set(['tone3000Status','tone3000Verify','tone3000SaveClientId','tone3000SetToken','tone3000Disconnect','tone3000Start','tone3000Poll','tone3000Cancel','tone3000OpenLogin','tone3000Inspect','tone3000Download','bootstrap','aiUsage','saveSettings','setLanguage','setAIKey','saveRig','deleteRig','deleteLibraryItems','importTone','saveResource','generate','generateVariants','manualStart','manualAnswer','manualRepair','manualCancel','setPreferredRig','exportHistory','resolveValetonSettings',
  'resourceTargetPreview','resourceTargetApply','resourceTargetRecover','exportToneResourceBundle','tone3000Search','reaperStatus','reaperLaunch','reaperCatalog','reaperCreate','reaperCreateFromToneRig','reaperCommand','reaperSave','reaperOpen','reaperShowBridge',
  'exportPdf','exportJson','importRig','exportDevice','probeDevices','openExternal',
  'previewHeadrush','applyHeadrush','importValetonDonors','attachValetonSource','importTonePreset','attachToneSource','importLegacyResources','importLocalResources','exportResourceFile',
  'saveHeadrushConnection','acknowledgeHeadrush','generationReview','exportGenerationTrace','browseHeadRushFiles',
  'valetonBleScan','valetonBleInventory','valetonBleReadPreset','valetonBleTestRig','valetonBleSaveRig',
  'valetonBlePickResource','valetonBlePreviewResource','valetonBleUploadResource',
  'valeton.resource.delete.preview','valeton.resource.delete.apply',
  'fretwiseLinkStatus','fretwiseConnect','fretwiseDisconnect','pushRigToFretwise']);
for (const action of ['aiModels', 'aiProgress', 'aiCancel']) actions.add(action);
actions.add('consumeLaunchContext');
actions.add('namCalibrationStatus');
for (const action of ['resourceAuditStatus', 'resourceAuditRun', 'resourceAuditOpenLibrary', 'resourceAuditAddFolder']) actions.add(action);
actions.add('namCalibrationRefresh');
contextBridge.exposeInMainWorld('rigStudio', {call: (action: string, payload?: unknown) => {
  if (!actions.has(action)) return Promise.reject(new Error('Action inconnue.'));
  return ipcRenderer.invoke('rigstudio', action, payload);
}});
