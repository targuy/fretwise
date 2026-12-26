/** Real renderer/preload with isolated simulated resource IPC. No hardware or personal profile. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { ToneResource, ValetonBleInventory, ValetonBleResourceDeletePreview, ValetonBleResourcePicked } from '../src/domain.js';

const device = { id: 'AA:BB:CC:DD:EE:FF', name: 'GP-150 DELETE QA', firmware: 'QA 1.0' };
const fixture = Buffer.from('Isolated original file, not playable.');
const sha256 = createHash('sha256').update(fixture).digest('hex');
const original: ValetonBleResourcePicked = { fileId: 'qa-original', suggestedName: 'QA NAM 8',
  source: { fileName: 'qa-original.namb', kind: 'nam', format: 'namb', byteLength: fixture.length, sha256 } };
const state = { deletes: 0, picks: 0, previews: [] as string[], nativeCalls: [] as string[],
  resources: [] as ToneResource[], active: null as ValetonBleResourceDeletePreview | null, irDeleted: false };
function inventory(): ValetonBleInventory {
  return { device, observedAt: new Date().toISOString(),
    presets: Array.from({ length: 200 }, (_, slot) => ({ slot, name: `QA PRESET ${slot}` })),
    nams: Array.from({ length: 101 }, (_, slot) => ({ slot, name: slot === 0 ? 'None' : slot <= 20 ? `QA NAM ${slot}` : '', empty: slot === 0 || slot > 20 })),
    irs: Array.from({ length: 20 }, (_, slot) => ({ slot, name: slot === 0 && state.irDeleted || slot === 2 ? '' : slot === 1 ? 'Nom illisible (slot 1)' : `QA IR ${slot + 1}`,
      empty: slot === 0 && state.irDeleted, ...(slot === 1 ? { invalidName: true, rawNameEscaped: '\\u0001BAD' } : {}) })),
    snaptones: Array.from({ length: 101 }, (_, slot) => ({ slot, name: slot === 0 ? 'None' : slot <= 50 ? `QA SnapTone ${slot}` : '', empty: slot === 0 || slot > 50 })) };
}
export function createValetonResourceDeleteSmokeRequest() {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'valeton-resource-delete');
  return async (action: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    state.nativeCalls.push(action); await new Promise(resolveDelay => setTimeout(resolveDelay, 180));
    if (action === 'gp150.scan') return { devices: [device] };
    assert.equal(action, 'gp150.inventory'); assert.equal(payload.address, device.id);
    // Exercise bridge sanitization of the raw corrupt name before the UI sees it.
    const snapshot = inventory(); snapshot.irs[1] = { slot: 1, name: '\u0001BAD', empty: false };
    return { ...snapshot };
  };
}
export function createValetonResourceDeleteSmokeDispatch(directory: string) {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'valeton-resource-delete');
  assert.ok(process.env.RIGSTUDIO_DATA_DIR);
  return async (action: string, payload: Record<string, unknown>): Promise<{ handled: boolean; value?: unknown }> => {
    if (!['valetonBlePickResource', 'valeton.resource.delete.preview', 'valeton.resource.delete.apply'].includes(action)) return { handled: false };
    await new Promise(resolveDelay => setTimeout(resolveDelay, 180));
    if (action === 'valetonBlePickResource') {
      state.picks++;
      return { handled: true, value: state.picks === 1 ? { ...original, source: { ...original.source, kind: 'ir', format: 'wav', fileName: 'wrong-type.wav' } } : original };
    }
    if (action === 'valeton.resource.delete.preview') {
      assert.equal(payload.address, device.id);
      assert.ok(['nam:8', 'nam:9', 'ir:1', 'snaptone:2', 'snaptone:3'].includes(`${payload.kind}:${payload.slot}`));
      state.previews.push(`${payload.kind}:${payload.slot}`);
      const supplied = payload.backupFileId === original.fileId;
      if (supplied) { assert.equal(payload.backupOriginalConfirmed, true); assert.equal(payload.kind, 'nam'); assert.equal(payload.slot, 8); }
      else { assert.equal(payload.backupFileId, undefined); assert.equal(payload.backupOriginalConfirmed, undefined); }
      const protectedSlot = payload.kind === 'nam' && payload.slot === 8;
      const allowed = !protectedSlot || supplied;
      const name = payload.kind === 'snaptone' ? `QA SnapTone ${payload.slot}` : `QA ${String(payload.kind).toUpperCase()} ${payload.slot}`;
      const value: ValetonBleResourceDeletePreview = {
        id: `delete-${state.previews.length}`, expiresAt: new Date(Date.now() + 60000).toISOString(), device,
        kind: payload.kind as ValetonBleResourceDeletePreview['kind'], slot: Number(payload.slot), displaySlot: Number(payload.slot), name,
        occupied: true, allowed, backupAvailable: allowed, verificationLevel: 'empty-slot', presetsScanned: 200,
        backupProvenance: supplied ? 'user-supplied-original' : allowed ? 'previous-rigstudio-upload' : 'unavailable',
        ...(supplied ? { backupSource: original.source } : {}), ...(allowed ? { backupSha256: sha256, backupRestoreName: name } : {}),
        dependentPresets: [{ slot: 4, name: 'QA ACTIVE', enabled: true }, { slot: 8, name: 'QA BYPASS', enabled: false }],
        dependentLibraryRigs: [{ id: 'qa-linked', name: 'QA LIBRARY BYPASS', revision: 2, enabled: false }], warnings: [],
        ...(!allowed ? { blockedReason: 'Aucune copie récupérable du fichier. Suppression interdite.' } : {}),
      };
      state.active = value; return { handled: true, value };
    }
    assert.equal(payload.previewId, state.active?.id); assert.equal(state.active?.allowed, true);
    assert.equal(payload.confirmed, true); assert.equal(payload.acknowledgementUsed, true);
    state.deletes++;
    const success = state.deletes === 1, restored = state.deletes === 2, uncertain = state.deletes === 3;
    if (success) { assert.equal(state.active?.kind, 'ir'); assert.equal(state.active?.slot, 1); state.irDeleted = true; }
    if (restored) { assert.equal(state.active?.kind, 'nam'); assert.equal(state.active?.slot, 9); }
    if (uncertain) { assert.equal(state.active?.kind, 'snaptone'); assert.equal(state.active?.slot, 3); }
    await mkdir(directory, { recursive: true });
    const sourcePath = join(directory, 'qa-retained-original.bin'), reportPath = join(directory, `delete-${state.deletes}.json`), pendingPath = join(directory, 'delete-pending.json');
    if (state.deletes === 1) await writeFile(sourcePath, fixture, { flag: 'wx' });
    await writeFile(reportPath, JSON.stringify({ simulated: true, success, restored, uncertain, hardwareWrites: 0 }), { flag: 'wx' });
    if (uncertain) await writeFile(pendingPath, JSON.stringify({ simulated: true, uncertain }), { flag: 'wx' });
    if (success) state.resources = state.resources.map(resource => resource.kind !== 'ir' ? resource : { ...resource,
      bindings: resource.bindings.map(binding => binding.target === 'valeton' && binding.slot === 1 ? { ...binding, confirmed: false } : binding) });
    return { handled: true, value: { ok: success, deleted: success, verified: success, restored, writeStarted: true,
      verificationLevel: success ? 'empty-slot' : 'none', recoveryRequired: uncertain, sourcePath, backupPath: directory, reportPath,
      ...(uncertain ? { pendingPath } : { inventory: inventory(), resources: state.resources }),
      message: success ? 'Fichier supprimé · slot vide vérifié' : restored ? 'Suppression échouée · fichier restauré' : 'Suppression non confirmée' } };
  };
}

export async function runValetonResourceDeleteUiSmoke(window: BrowserWindow, _outputDirectory: string): Promise<void> {
  const directory = await realpath(process.env.RIGSTUDIO_DATA_DIR!);
  const artifacts = await realpath(resolve('artifacts')), inside = relative(artifacts, directory);
  assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
  const report: Record<string, unknown> = { hardwareWrites: 0, personalDatabaseUsed: false, resourceIpc: 'simulated', realRenderer: true, realPreload: true };
  window.webContents.setBackgroundThrottling(false);
  const evaluate = <T>(body: string): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const wait=async(fn,label)=>{for(let n=0;n<500;n++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,25));}throw new Error('Delete UI: '+label+'; '+document.querySelector('.operation-feedback')?.textContent);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const busy=()=>wait(()=>document.querySelector('.operation-overlay')&&document.querySelector('.app-controls').disabled,'busy');
    const change=(element,value)=>{Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const button=action=>document.querySelector('[data-ble-delete-action="'+action+'"]');
    const kind=()=>document.querySelector('[data-ble-delete-kind]'),slot=()=>document.querySelector('[data-ble-delete-slot]');
    ${body}
  })()`);
  const screenshot = async (name: string) => writeFile(join(directory, name), (await window.webContents.capturePage()).toPNG(), { flag: 'wx' });
  try {
    await evaluate(`await ready();const data=await window.rigStudio.call('bootstrap');await window.rigStudio.call('saveSettings',{...data.settings,language:'fr',ownedDevices:['valeton']});`);
    await new Promise<void>(resolveLoaded => { window.webContents.once('did-finish-load', () => resolveLoaded()); window.webContents.reload(); });
    report.selection = await evaluate(`
      await ready();change(document.querySelector('#rig-name'),'QA UNSAVED DRAFT');await frames();
      document.querySelector('nav button[data-view=resources]').click();await frames();document.querySelector('[data-action="delete-valeton-resource"]').click();await frames();
      if(!document.querySelector('nav button[data-view=devices].active'))throw new Error('Catalog entry point missing');
      if(kind().value!==''||slot().value!==''||!slot().disabled||!button('preview').disabled)throw new Error('Implicit destination');
      change(kind(),'nam');await frames();if(!slot().disabled)throw new Error('Offline deletion possible');
      document.querySelector('[data-device-section=connection]').click();await frames();
      document.querySelector('[data-ble-action=scan]').click();await busy();await ready();document.querySelector('[data-ble-action=inventory]').click();await busy();await ready();await frames();
      document.querySelector('[data-device-section=content]').click();await frames();
      if(slot().value!==''||slot().options.length!==21||!slot().querySelector('option[value="8"]').textContent.includes('QA NAM 8'))throw new Error('NAM slots wrong');
      change(kind(),'ir');await frames();if(slot().value!==''||slot().options.length!==21||!slot().querySelector('option[value="1"]').textContent.includes('QA IR 1'))throw new Error('IR indexing wrong');
      if(slot().querySelector('option[value="2"]').disabled||!slot().querySelector('option[value="2"]').textContent.includes('Nom illisible'))throw new Error('Corrupt occupied IR mislabeled empty');
      if(slot().querySelector('option[value="3"]').disabled||!slot().querySelector('option[value="3"]').textContent.includes('Nom illisible'))throw new Error('Empty name overrides occupied flag');
      change(kind(),'snaptone');await frames();if(slot().options.length!==101||!slot().querySelector('option[value="51"]').disabled)throw new Error('SnapTone empty slots selectable');
      change(kind(),'nam');await frames();change(slot(),'8');await frames();if(!button('original')||button('original').disabled)throw new Error('Original picker unavailable before preview');button('preview').click();await busy();await ready();await frames();
      const preview=document.querySelector('[data-ble-delete-preview]');for(const text of ['QA NAM 8','QA ACTIVE','QA BYPASS','QA LIBRARY BYPASS','200','Suppression interdite'])if(!preview.textContent.includes(text))throw new Error('Preview missing '+text);
      if(!button('apply').disabled)throw new Error('Unbacked deletion allowed');preview.scrollIntoView({block:'center'});await frames();
      return {catalogEntryPoint:true,mandatoryTypeAndSlot:true,offlineBlocked:true,nam20:true,ir20RawZeroAsOne:true,corruptNameOccupied:true,emptyNameOccupied:true,originalAvailableBeforePreview:true,snaptone100:true,emptySlotsDisabled:true,unbackedDeletionBlocked:true,activeAndBypassDependencies:true};
    `);
    assert.equal(state.deletes, 0); await screenshot('delete-no-backup.png');
    state.resources = await evaluate<ToneResource[]>(`return (await window.rigStudio.call('bootstrap')).resources;`);
    const baselineResources = structuredClone(state.resources);
    const baselineRigs = await evaluate<unknown>(`return (await window.rigStudio.call('bootstrap')).rigs;`);
    report.original = await evaluate(`
      button('original').click();await busy();await ready();await frames();if(document.querySelector('[data-ble-delete-original]')||!document.querySelector('#valeton-resource-delete').textContent.includes('même type'))throw new Error('Wrong original type accepted');
      button('original').click();await busy();await ready();await frames();const attest=document.querySelector('[data-ble-delete-original-confirm]');
      if(attest.checked||!button('preview').disabled||document.querySelector('[data-ble-delete-preview]'))throw new Error('Original identity assumed');
      attest.click();await frames();button('preview').click();await busy();await ready();await frames();
      button('apply').click();await wait(()=>document.querySelector('.modal'),'original confirmation');
      for(const text of ['GP-150 DELETE QA','NAM','Slot de fichier 8','QA NAM 8','qa-original.namb','${sha256}','Nom de restauration','non téléchargée','QA ACTIVE','QA BYPASS','QA LIBRARY BYPASS'])if(!document.querySelector('.modal').textContent.includes(text))throw new Error('Confirmation missing '+text);
      return {wrongTypeRejected:true,attestationRequired:true,exactTargetAndHash:true,restorationNameShown:true,backupProvenanceExplicit:true,bypassWarning:true};
    `);
    await screenshot('delete-original-confirmation.png');
    await evaluate(`document.querySelector('.modal-actions .secondary').click();await frames();`); assert.equal(state.deletes, 0);
    report.success = await evaluate(`
      change(kind(),'ir');await frames();if(slot().value!==''||document.querySelector('[data-ble-delete-original]')||document.querySelector('[data-ble-delete-preview]'))throw new Error('Backup or preview carried to different type');
      change(slot(),'1');await frames();button('preview').click();await busy();await ready();await frames();
      button('apply').click();await wait(()=>document.querySelector('.modal'),'IR confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await frames();
      const result=document.querySelector('[data-ble-delete-result]');if(!result?.textContent.includes('slot vide vérifié')||!result.textContent.includes('ne constitue pas une relecture du fichier binaire')||!result.textContent.includes('qa-retained-original.bin'))throw new Error('Deletion evidence wrong');
      if(!slot().querySelector('option[value="1"]').disabled||!slot().querySelector('option[value="1"]').textContent.includes('Emplacement libre'))throw new Error('Deleted slot not refreshed');
      if(result.textContent.includes('fichier source envoyé'))throw new Error('Original mislabeled new file');result.scrollIntoView({block:'center'});await frames();
      return {cancelNoWrite:true,previousBackupSupported:true,emptySlotReadback:true,inventoryRefreshed:true,originalPathShown:true,noBinaryReadbackClaim:true};
    `);
    assert.equal(state.deletes, 1); assert.deepEqual(state.resources.map(value=>value.id),baselineResources.map(value=>value.id)); await screenshot('delete-empty-slot.png');
    report.restoration = await evaluate(`
      change(kind(),'nam');await frames();change(slot(),'9');await frames();button('preview').click();await busy();await ready();await frames();
      button('apply').click();await wait(()=>document.querySelector('.modal'),'NAM confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await frames();
      const result=document.querySelector('[data-ble-delete-result]');if(!result?.textContent.includes('fichier restauré')||result.textContent.includes('slot vide vérifié')||!result.textContent.includes('delete-2.json'))throw new Error('Rollback result wrong');
      if(button('preview').disabled||document.querySelector('[data-ble-resource-action=pick]').disabled)throw new Error('Verified rollback unnecessarily locks writes');result.scrollIntoView({block:'center'});await frames();
      return {restoredShown:true,noFalseDeletion:true,verifiedRollbackAllowsNextPreview:true};
    `);
    assert.equal(state.deletes, 2); await screenshot('delete-rollback.png');
    report.uncertainty = await evaluate(`
      change(kind(),'snaptone');await frames();change(slot(),'2');await frames();button('preview').click();await busy();await ready();await frames();
      change(slot(),'3');await frames();if(document.querySelector('[data-ble-delete-preview]'))throw new Error('Changed slot retained old plan');
      button('preview').click();await busy();await ready();await frames();button('apply').click();await wait(()=>document.querySelector('.modal'),'SnapTone confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await frames();
      const result=document.querySelector('[data-ble-delete-result]');if(!result?.textContent.includes('Suppression non confirmée')||!result.textContent.includes('delete-pending.json'))throw new Error('Uncertainty proof absent');
      for(const selector of ['[data-ble-delete-kind]','[data-ble-delete-action=preview]','[data-ble-resource-action=pick]','[data-ble-action=save]','[data-ble-action=test]'])if(!document.querySelector(selector).disabled)throw new Error('Uncertainty allows write '+selector);
      result.scrollIntoView({block:'center'});await frames();return {changedSlotInvalidatesPreview:true,recoveryPathVisible:true,allWritesBlocked:true};
    `);
    assert.equal(state.deletes, 3); await screenshot('delete-uncertain.png');
    report.draftPreserved = await evaluate(`document.querySelector('nav button[data-view=rigs]').click();await frames();if(document.querySelector('#rig-name').value!=='QA UNSAVED DRAFT'||!document.querySelector('.save-indicator').classList.contains('dirty'))throw new Error('Draft lost');return true;`);
    assert.deepEqual(await evaluate(`return (await window.rigStudio.call('bootstrap')).rigs;`),baselineRigs);
    report.localRigsUnchangedByDeletion = true; report.localResourceRecordsPreserved = true;
    // Release the unsaved-draft shutdown guard only after proving deletion preserved the draft.
    // This explicit save belongs solely to the disposable smoke database.
    await evaluate(`document.querySelector('.rig-heading .toolbar button.primary').click();await wait(()=>!document.querySelector('.save-indicator').classList.contains('dirty'),'isolated draft saved');await ready();await frames();await wait(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return !event.defaultPrevented;},'isolated draft cleanup');`);
    report.disposableDraftSavedForShutdown = true; report.passed = true;
  } catch (cause) { report.passed = false; report.error = cause instanceof Error ? cause.message : String(cause); await screenshot('failure.png'); throw cause; }
  finally { report.deleteCalls=state.deletes;report.previewTargets=state.previews;report.nativeCalls=state.nativeCalls;await writeFile(join(directory,'valeton-resource-delete-ui-smoke.json'),JSON.stringify(report,null,2)); }
}
