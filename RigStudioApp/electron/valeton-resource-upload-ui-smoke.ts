/** Isolated renderer test; resource IPC and Bluetooth worker are simulated, never hardware. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { ValetonBleResourcePicked, ValetonBleResourcePreview } from '../src/domain.js';

const device = { id: 'AA:BB:CC:DD:EE:FF', name: 'GP-150 RESOURCE QA', firmware: 'QA 1.0' };
const fixtureBytes = Buffer.from('Isolated UI fixture, not a playable SnapTone.');
const sha256 = createHash('sha256').update(fixtureBytes).digest('hex');
const selected: ValetonBleResourcePicked = { fileId: 'isolated-file-handle', suggestedName: 'QASNAP51',
  source: { fileName: 'qa-capture.clo', kind: 'snaptone', format: 'clo', byteLength: fixtureBytes.length, sha256 } };
const original: ValetonBleResourcePicked = { fileId: 'isolated-original-handle', suggestedName: 'QA SnapTone 1',
  source: { ...selected.source, fileName: 'qa-original.clo', sha256: createHash('sha256').update('Original slot 1 UI fixture').digest('hex') } };
const state = { uploads: 0, picks: 0, previewSlots: [] as number[], nativeCalls: [] as string[], active: null as ValetonBleResourcePreview | null };

export function createValetonResourceUploadSmokeRequest() {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'valeton-resource-upload');
  return async (action: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    state.nativeCalls.push(action); await new Promise(resolveDelay => setTimeout(resolveDelay, 180));
    if (action === 'gp150.scan') return { devices: [device] };
    assert.equal(action, 'gp150.inventory'); assert.equal(payload.address, device.id);
    return { device, observedAt: new Date().toISOString(),
      presets: Array.from({ length: 200 }, (_, slot) => ({ slot, name: `QA ${slot}` })),
      nams: Array.from({ length: 101 }, (_, slot) => ({ slot, name: slot === 0 ? 'None' : slot <= 20 ? `QA NAM ${slot}` : '', empty: slot === 0 || slot > 20 })),
      irs: Array.from({ length: 20 }, (_, slot) => ({ slot, name: slot === 1 ? '\u0001BAD' : `QA IR ${slot + 1}`, empty: false })),
      snaptones: Array.from({ length: 101 }, (_, slot) => ({ slot, name: slot === 0 ? 'None' : slot <= 50 ? `QA SnapTone ${slot}` : '', empty: slot > 50 })) };
  };
}

export function createValetonResourceUploadSmokeDispatch(directory: string) {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'valeton-resource-upload');
  assert.ok(process.env.RIGSTUDIO_DATA_DIR);
  return async (action: string, payload: Record<string, unknown>): Promise<{ handled: boolean; value?: unknown }> => {
    if (!['valetonBlePickResource', 'valetonBlePreviewResource', 'valetonBleUploadResource'].includes(action)) return { handled: false };
    await new Promise(resolveDelay => setTimeout(resolveDelay, 180));
    if (action === 'valetonBlePickResource') {
      state.picks++;
      const value: ValetonBleResourcePicked = state.picks === 1
        ? { ...selected, source: { ...selected.source, fileName: 'qa-amp.namb', kind: 'nam', format: 'namb' } }
        : state.picks === 2 ? { ...selected, source: { ...selected.source, fileName: 'qa-cab.wav', kind: 'ir', format: 'wav' }, suggestedName: 'QACAB' }
          : state.picks === 4 ? original : selected;
      return { handled: true, value };
    }
    if (action === 'valetonBlePreviewResource') {
      assert.equal(payload.fileId, selected.fileId); assert.equal(payload.address, device.id);
      assert.ok([1, 51, 52].includes(Number(payload.slot)));
      state.previewSlots.push(Number(payload.slot));
      const occupied = payload.slot === 1;
      const originalSupplied = payload.backupFileId === original.fileId;
      if (originalSupplied) assert.equal(payload.backupOriginalConfirmed, true);
      else { assert.equal(payload.backupFileId, undefined); assert.equal(payload.backupOriginalConfirmed, undefined); }
      const allowed = !occupied || originalSupplied;
      const preview: ValetonBleResourcePreview = {
        id: `preview-${state.previewSlots.length}`, expiresAt: new Date(Date.now() + 60000).toISOString(),
        source: selected.source, device, slot: Number(payload.slot), displaySlot: Number(payload.slot), name: String(payload.name),
        occupied, occupiedName: occupied ? 'QA SnapTone 1' : undefined, backupAvailable: allowed,
        dependentPresets: [{ slot: 4, name: 'QA DEPENDENT' }], dependentLibraryRigs: [{ id: 'qa-rig', name: 'QA LIBRARY', revision: 1, enabled: true }],
        verificationLevel: 'ack-name-slot', allowed, warnings: [],
        backupProvenance: originalSupplied ? 'user-supplied-original' : occupied ? 'unavailable' : 'empty-slot',
        ...(originalSupplied ? { backupSource: original.source } : {}),
        ...(!allowed ? { blockedReason: 'Aucune copie récupérable de la ressource précédente. Remplacement interdit.' } : {}),
      };
      state.active = preview; return { handled: true, value: preview };
    }
    assert.equal(payload.previewId, state.active?.id); assert.equal(state.active?.allowed, true);
    assert.equal(payload.confirmed, true); assert.equal(payload.acknowledgementOccupied, true, 'Empty but referenced slot requires acknowledgement.');
    state.uploads++;
    await mkdir(directory, { recursive: true });
    const sourcePath = join(directory, 'qa-source.clo'), reportPath = join(directory, `qa-upload-${state.uploads}.json`);
    if (state.uploads === 1) await writeFile(sourcePath, fixtureBytes, { flag: 'wx' });
    const success = state.uploads === 1;
    await writeFile(reportPath, JSON.stringify({ simulated: true, success, hardwareWrites: 0 }), { flag: 'wx' });
    const pendingPath = join(directory, 'qa-upload-pending.json');
    if (!success) await writeFile(pendingPath, JSON.stringify({ simulated: true, uncertain: true }), { flag: 'wx' });
    return { handled: true, value: { ok: success, uploaded: success, verified: success, writeStarted: true,
      verificationLevel: success ? 'ack-name-slot' : 'none', restored: false, recoveryRequired: !success,
      sourcePath, reportPath, ...(!success ? { pendingPath } : {}),
      message: success ? 'Réception confirmée, nom et slot relus. Le contenu binaire n’a pas été relu.' : 'Envoi non confirmé' } };
  };
}

export async function runValetonResourceUploadUiSmoke(window: BrowserWindow, _outputDirectory: string): Promise<void> {
  const directory = await realpath(process.env.RIGSTUDIO_DATA_DIR!);
  const artifacts = await realpath(resolve('artifacts')), inside = relative(artifacts, directory);
  assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
  const report: Record<string, unknown> = { hardwareWrites: 0, personalDatabaseUsed: false, resourceIpc: 'simulated', realRenderer: true, realPreload: true };
  window.webContents.setBackgroundThrottling(false);
  const evaluate = <T>(body: string): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const wait=async(fn,label)=>{for(let n=0;n<500;n++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,25));}throw new Error('Resource UI: '+label+'; '+document.querySelector('.operation-feedback')?.textContent);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const busy=()=>wait(()=>document.querySelector('.operation-overlay')&&document.querySelector('.app-controls').disabled,'busy');
    const change=(element,value)=>{Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const button=action=>document.querySelector('[data-ble-resource-action="'+action+'"]');
    ${body}
  })()`);
  const screenshot = async (name: string) => writeFile(join(directory, name), (await window.webContents.capturePage()).toPNG(), { flag: 'wx' });
  try {
    await evaluate(`await ready();const data=await window.rigStudio.call('bootstrap');await window.rigStudio.call('saveSettings',{...data.settings,language:'fr',ownedDevices:['valeton']});`);
    await new Promise<void>(resolveLoaded => { window.webContents.once('did-finish-load', () => resolveLoaded()); window.webContents.reload(); });
    report.sourceAndDestination = await evaluate(`
      await ready();document.querySelector('nav button[data-view=resources]').click();await frames();
      document.querySelector('[data-action="upload-valeton-resource"]').click();await frames();
      if(!document.querySelector('nav button[data-view=devices].active'))throw new Error('Catalog entry point missing');
      if(!document.querySelector('#valeton-resource-upload').checkVisibility())throw new Error('Catalog entry did not open GP-150 content');
      button('pick').click();await busy();await ready();await frames();
      const select=document.querySelector('[data-ble-resource-slot]');if(!select.disabled||select.value!=='')throw new Error('Offline destination available or preselected');
      document.querySelector('[data-device-section=connection]').click();await frames();
      document.querySelector('[data-ble-action=scan]').click();await busy();await ready();
      document.querySelector('[data-ble-action=inventory]').click();await busy();await ready();await frames();
      document.querySelector('[data-device-section=content]').click();await frames();
      if(select.value!==''||!button('preview').disabled)throw new Error('Destination selected implicitly');
      if(select.options.length!==21||!select.querySelector('option[value="1"]').textContent.includes('QA NAM 1'))throw new Error('NAM file slots wrong');
      button('pick').click();await busy();await ready();await frames();
      if(select.options.length!==21||select.value!==''||!select.querySelector('option[value="1"]').textContent.includes('QA IR 1')||!select.querySelector('option[value="20"]').textContent.includes('QA IR 20'))throw new Error('IR raw zero to slot one mapping wrong');
      if(!select.querySelector('option[value="2"]').textContent.includes('Nom illisible')||select.querySelector('option[value="2"]').textContent.includes('Emplacement libre'))throw new Error('Corrupt IR name not preserved as occupied');
      button('pick').click();await busy();await ready();await frames();
      if(select.options.length!==101)throw new Error('SnapTone slots incomplete');
      change(select,'1');await frames();if(!button('original')||button('original').disabled)throw new Error('Original picker unavailable before preview');button('preview').click();await busy();await ready();await frames();
      const preview=document.querySelector('[data-ble-resource-preview]');
      for(const text of ['QA SnapTone 1','QA DEPENDENT','QA LIBRARY','Remplacement interdit'])if(!preview.textContent.includes(text))throw new Error('Occupied preview missing '+text);
      if(!button('upload').disabled)throw new Error('Occupied unbacked slot enabled');
      preview.scrollIntoView({block:'center'});await frames();
      return {catalogEntryPoint:true,offlineBlocked:true,mandatoryFileSlot:true,namSlots20:true,irSlots20WithRawZeroAsOne:true,corruptIrNameRemainsOccupied:true,snaptoneSlots100:true,occupiedWithoutBackupBlocked:true,deviceAndLibraryDependencies:true};
    `);
    assert.equal(state.uploads, 0); await screenshot('resource-occupied-protected.png');
    report.userOriginal = await evaluate(`
      button('original').click();await busy();await ready();await frames();
      const originalSection=document.querySelector('[data-ble-resource-original]'),attest=document.querySelector('[data-ble-resource-original-confirm]');
      if(!originalSection?.textContent.includes('qa-original.clo')||attest.checked||!button('preview').disabled||document.querySelector('[data-ble-resource-preview]'))throw new Error('Original file identity silently assumed');
      if(!document.querySelector('#valeton-resource-upload .metadata-list').textContent.includes('qa-capture.clo'))throw new Error('Original replaced selected new source');
      attest.click();await frames();if(button('preview').disabled)throw new Error('Explicit original confirmation not accepted');
      button('preview').click();await busy();await ready();await frames();
      const preview=document.querySelector('[data-ble-resource-preview]');
      if(button('upload').disabled||!preview.textContent.includes('qa-original.clo')||!preview.textContent.includes('non téléchargée depuis le pédalier'))throw new Error('Original provenance missing');
      button('upload').click();await wait(()=>document.querySelector('.modal'),'original confirmation');
      for(const text of ['qa-original.clo','${original.source.sha256}','qa-capture.clo','${sha256}','QA SnapTone 1','non téléchargée depuis le pédalier'])if(!document.querySelector('.modal').textContent.includes(text))throw new Error('Original confirmation missing '+text);
      document.querySelector('.modal-actions .secondary').click();await frames();preview.scrollIntoView({block:'center'});await frames();
      return {originalSeparateFromNewFile:true,attestationRequired:true,newPreviewRequired:true,sourceAndOriginalHashesShown:true,userProvenanceExplicit:true,cancelNoWrite:true};
    `);
    assert.equal(state.uploads, 0); await screenshot('resource-user-original.png');
    report.confirmation = await evaluate(`
      change(document.querySelector('[data-ble-resource-slot]'),'51');await frames();
      if(document.querySelector('[data-ble-resource-original]'))throw new Error('Original attestation carried to different slot');
      const name=document.querySelector('[data-ble-resource-name]');
      for(const invalid of ['TOO-LONG-CAPTURE-NAME','ÉTÉ','BAD/NAME',' BAD']){change(name,invalid);await frames();if(!button('preview').disabled||name.value!==invalid)throw new Error('Invalid name accepted or silently changed');}
      change(name,'QASNAP51');await frames();button('preview').click();await busy();await ready();await frames();
      const preview=document.querySelector('[data-ble-resource-preview]');
      if(button('upload').disabled||!preview.textContent.includes('Emplacement libre')||preview.textContent.includes('copie locale de la ressource précédente'))throw new Error('Empty slot or backup claim wrong');
      button('upload').click();await wait(()=>document.querySelector('.modal'),'confirmation');
      for(const text of ['QASNAP51','51','qa-capture.clo','${sha256}','QA DEPENDENT','QA LIBRARY'])if(!document.querySelector('.modal').textContent.includes(text))throw new Error('Confirmation missing '+text);
      document.querySelector('.modal-actions .secondary').click();await frames();
      return {exactSlotNameAndHash:true,emptyReferencedSlotWarned:true,noFalseOldBackup:true,invalidNamesBlocked:true,cancelSafe:true};
    `);
    assert.equal(state.uploads, 0);
    report.success = await evaluate(`
      button('upload').click();await wait(()=>document.querySelector('.modal'),'confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await frames();
      const result=document.querySelector('[data-ble-resource-result]');
      if(!result?.textContent.includes('Le contenu binaire n’a pas été relu.')||!result.textContent.includes('qa-source.clo'))throw new Error('Verification level or source copy absent');
      if(result.textContent.includes('Contenu binaire relu et comparé')||result.textContent.includes('Sauvegarde de la ressource précédente'))throw new Error('False binary readback or old backup claim');
      result.scrollIntoView({block:'center'});await frames();return {uploaded:true,verification:'ack-name-slot',sourceCopyVisible:true};
    `);
    assert.equal(state.uploads, 1); await screenshot('resource-name-readback.png');
    report.uncertainty = await evaluate(`
      change(document.querySelector('[data-ble-resource-slot]'),'52');await frames();button('preview').click();await busy();await ready();await frames();
      change(document.querySelector('[data-ble-resource-name]'),'QASNAP52');await frames();if(document.querySelector('[data-ble-resource-preview]'))throw new Error('Changed name left stale preview');
      button('preview').click();await busy();await ready();await frames();button('upload').click();await wait(()=>document.querySelector('.modal'),'second confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await frames();
      const result=document.querySelector('[data-ble-resource-result]');if(!result?.textContent.includes('qa-upload-pending.json'))throw new Error('Recovery path absent');
      if(!button('pick').disabled||!button('preview').disabled||!document.querySelector('[data-ble-action=save]').disabled||!document.querySelector('[data-ble-action=test]').disabled)throw new Error('Uncertain upload allows write');
      result.scrollIntoView({block:'center'});await frames();return {stalePreviewInvalidated:true,recoveryPathVisible:true,writesBlocked:true};
    `);
    assert.equal(state.uploads, 2); await screenshot('resource-uncertain.png');
    report.passed = true;
  } catch (cause) { report.passed = false; report.error = cause instanceof Error ? cause.message : String(cause); await screenshot('failure.png'); throw cause; }
  finally { report.uploadCalls = state.uploads; report.previewSlots = state.previewSlots; report.nativeCalls = state.nativeCalls; await writeFile(join(directory, 'valeton-resource-upload-ui-smoke.json'), JSON.stringify(report, null, 2)); }
}
