/** Isolated renderer/preload/service test. Only the Bluetooth worker boundary is simulated. */
import assert from 'node:assert/strict';
import type { BrowserWindow } from 'electron';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { decodeValetonPrst, exportDevice, validatePrst, valetonGenerationEquipment } from './devices.js';
import type { ValetonBleAction } from './valeton-bluetooth.js';
import { loadValetonReferences } from './valeton-reference.js';
import { makeBlock } from '../src/domain.js';

const device = { id: 'AA:BB:CC:DD:EE:FF', name: 'GP-150 BLE QA', firmware: 'QA 1.0' };
const state = { calls: [] as { action: ValetonBleAction; slot?: unknown }[], testCount: 0, saveCount: 0, configured: false };
const finalizationFailure = process.env.RIGSTUDIO_BLE_SMOKE_FINALIZATION === '1';
const saveOutcome = process.env.RIGSTUDIO_BLE_SMOKE_SAVE_OUTCOME ?? '';

export function createValetonBluetoothSmokeRequest(evidenceDirectory: string, template: Uint8Array) {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'valeton-bluetooth');
  assert.ok(process.env.RIGSTUDIO_DATA_DIR);
  state.configured = true;
  const source = Buffer.from(template);
  return async (action: ValetonBleAction, payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    state.calls.push({ action, slot: payload.slot });
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
    if (action === 'gp150.scan') return { devices: [device] };
    assert.equal(payload.address, device.id);
    if (action === 'gp150.inventory') return { device, observedAt: new Date().toISOString(),
      presets: Array.from({ length: 200 }, (_, slot) => ({ slot, name: `QA ${slot}` })),
      nams: Array.from({ length: 101 }, (_, index) => ({ slot: index, name: index === 0 ? 'None' : index <= 20 ? `QA NAM ${index}` : '', empty: index === 0 || index > 20 })),
      irs: Array.from({ length: 20 }, (_, index) => ({ slot: index, name: `QA IR ${index + 1}` })),
      snaptones: Array.from({ length: 101 }, (_, index) => ({ slot: index, name: index === 0 ? 'None' : index <= 50 ? `QA SnapTone ${index}` : '', empty: index > 50 })) };
    const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
    const models = valetonGenerationEquipment(pack.template, pack.donors);
    const rig = { ...decodeValetonPrst(source), name: 'QASOURCE',
      blocks: ['valeton:4:117440576', 'valeton:6:436207888'].map(id => makeBlock(models.find(model => model.id === id)!)) };
    const output = await exportDevice(rig, 'valeton', { slot: Number(payload.slot), name: 'QASOURCE', format: 'native', donors: pack.donors, resources: [] });
    const bytes = Buffer.from(output.data);
    bytes.writeUInt16LE(Number(payload.slot), 4);
    if (action === 'gp150.read') return { slot: payload.slot, prstBase64: bytes.toString('base64') };
    if (action === 'gp150.save') {
      assert.ok(['success', 'rollback', 'uncertain', 'finalization', 'rollback-finalization'].includes(saveOutcome));
      assert.equal(payload.confirmed, true); assert.equal(payload.name, 'BIBGP150');
      const candidate = validatePrst(Buffer.from(String(payload.prstBase64), 'base64'));
      assert.equal(candidate.readUInt16LE(4), 199); assert.equal(decodeValetonPrst(candidate).name, 'BIBGP150');
      state.saveCount++;
      await mkdir(evidenceDirectory, { recursive: true });
      const backupPath = join(evidenceDirectory, 'qa-save-backup.prst'), reportPath = join(evidenceDirectory, 'qa-save-report.json');
      const saved = ['success', 'finalization'].includes(saveOutcome), restored = saveOutcome.startsWith('rollback');
      const recoveryRequired = ['uncertain', 'finalization', 'rollback-finalization'].includes(saveOutcome);
      const pendingPath = recoveryRequired ? join(evidenceDirectory, 'qa-save-pending.json') : undefined;
      await writeFile(backupPath, bytes, { flag: 'wx' });
      const receipt = { synthetic: true, saved, restored, recoveryRequired, hardwareWrites: 0 };
      await writeFile(reportPath, JSON.stringify(receipt), { flag: 'wx' });
      if (pendingPath) await writeFile(pendingPath, JSON.stringify(receipt), { flag: 'wx' });
      const messages: Record<string, string> = {
        success: 'Rig GP-150 enregistré et relu. Le nouveau rig reste sélectionné sur le pédalier.',
        rollback: 'L’enregistrement GP-150 a échoué. Le preset original a été restauré et relu.',
        uncertain: 'Enregistrement GP-150 non confirmé. Conservez la sauvegarde et vérifiez l’appareil avant toute nouvelle tentative.',
        finalization: 'Le rig est enregistré et relu, mais le rapport n’a pas pu être finalisé. Un nouvel envoi reste bloqué.',
        'rollback-finalization': 'Le preset original est restauré et relu, mais le rapport n’a pas pu être finalisé. Un nouvel envoi reste bloqué.',
      };
      return { ok: saved && !recoveryRequired, saved, verified: saved, restored, recoveryRequired,
        slot: 199, name: 'BIBGP150', backupPath, reportPath, ...(pendingPath ? { pendingPath } : {}), message: messages[saveOutcome] };
    }
    assert.equal(action, 'gp150.test'); assert.equal(payload.confirmed, true);
    const candidate = validatePrst(Buffer.from(String(payload.prstBase64), 'base64'));
    assert.equal(candidate.readUInt16LE(4), payload.slot);
    assert.equal(decodeValetonPrst(candidate).name, 'RSTEST');
    await mkdir(evidenceDirectory, { recursive: true });
    const backupPath = join(evidenceDirectory, `qa-backup-${state.testCount}.prst`);
    const reportPath = join(evidenceDirectory, `qa-report-${state.testCount}.json`);
    await writeFile(backupPath, bytes, { flag: 'wx' });
    const initial = state.testCount++ === 0;
    const restored = initial || finalizationFailure;
    await writeFile(reportPath, JSON.stringify({ synthetic: true, restored, hardwareWrites: 0 }), { flag: 'wx' });
    if (!initial && finalizationFailure) {
      const pendingPath = join(evidenceDirectory, 'qa-pending.json');
      await writeFile(pendingPath, JSON.stringify({ synthetic: true, restored, hardwareWrites: 0 }), { flag: 'wx' });
      return { ok: false, verified: true, restored: true, recoveryRequired: true, backupPath, reportPath, pendingPath,
        message: 'Le preset original est restauré et relu. Le rapport n’a pas pu être finalisé ; un nouveau test reste bloqué.' };
    }
    return { ok: restored, verified: true, restored, backupPath, reportPath };
  };
}

export async function runValetonBluetoothUiSmoke(window: BrowserWindow, _outputDirectory: string): Promise<void> {
  assert.equal(state.configured, true);
  const directory = await realpath(process.env.RIGSTUDIO_DATA_DIR!);
  const artifacts = await realpath(resolve('artifacts')), inside = relative(artifacts, directory);
  assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
  window.webContents.setBackgroundThrottling(false);
  const report: Record<string, unknown> = { isolatedDirectory: directory, personalDatabaseUsed: false,
    hardwareWrites: 0, bluetoothWorker: 'simulated', realPreload: true, realDispatcher: true, realPrstCompilation: true };
  const evaluate = <T>(body: string, value: unknown = null): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const fixture=${JSON.stringify(value)};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
    const wait=async(fn,label)=>{for(let n=0;n<500;n++){if(await fn())return;await pause();}throw new Error('Bluetooth UI smoke: '+label+'; '+(document.querySelector('.operation-feedback')?.textContent||''));};
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const change=(element,value)=>{if(!element)throw new Error('Missing control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const button=action=>document.querySelector('[data-ble-action="'+action+'"]');
    const busy=()=>wait(()=>document.querySelector('.app-controls')?.disabled&&document.querySelector('.operation-overlay'),'global interface lock');
    const devices=async(section='transfer')=>{await ready();document.querySelector('nav button[data-view=devices]').click();await frames();document.querySelector('[data-device-panel=valeton]').click();await frames();document.querySelector('[data-device-section='+section+']').click();await frames();};
    ${body}
  })()`);
  const screenshot = async (name: string) => writeFile(join(directory, name), (await window.webContents.capturePage()).toPNG(), { flag: 'wx' });
  try {
    await evaluate(`await ready();const before=await window.rigStudio.call('bootstrap');await window.rigStudio.call('saveSettings',{...before.settings,language:'fr',ownedDevices:['valeton']});`);
    await new Promise<void>(resolveLoaded => { window.webContents.once('did-finish-load', () => resolveLoaded()); window.webContents.reload(); });
    report.scanAndInventory = await evaluate(`
      await devices('connection');button('scan').scrollIntoView({block:'center'});button('scan').click();await busy();await ready();await frames();
      const select=document.querySelector('[data-ble-device]');if(select.options.length!==1||!select.textContent.includes('GP-150 BLE QA'))throw new Error('Discovery missing');
      button('inventory').click();await busy();await ready();await frames();
      await devices('content');
      const destination=document.querySelector('[data-ble-slot]');
      if(destination.options.length!==201)throw new Error('Preset list incomplete');
      if(destination.value!==''||!button('read').disabled||!button('save').disabled||!button('test').disabled)throw new Error('Destination chosen automatically');
      if(destination.size<5||!document.querySelector('[data-ble-save-panel]').contains(destination))throw new Error('Destination not visible beside save');
      if(!destination.querySelector('option[value="0"]').textContent.includes('Preset 001 · index 0'))throw new Error('Pedal display number and raw index ambiguous');
      const lists=Array.from(document.querySelectorAll('.valeton-ble-list'));if(lists.length!==3)throw new Error('Observed resource groups missing');
      for(const [kind,count]of [['nam',20],['ir',20],['snaptone',50]]){
        const list=document.querySelector('[data-ble-inventory-kind="'+kind+'"]');
        if(list.querySelectorAll('li').length!==count||!list.querySelector('summary').textContent.includes(String(count)))throw new Error('Named '+kind+' entries count mismatch');
        if(kind!=='ir'&&list.querySelector('[data-ble-index="0"]'))throw new Error('None sentinel shown as file');
      }
      if(!document.querySelector('[data-ble-inventory-kind="ir"] [data-ble-index="0"]')?.textContent.includes('QA IR 1'))throw new Error('Real IR index zero hidden');
      if(document.querySelectorAll('[data-ble-inventory-kind="nam"] li small').length!==20)throw new Error('Qualified NAM rig slots missing');
      if(document.querySelectorAll('[data-ble-inventory-kind="ir"] li small').length)throw new Error('Invented IR rig slot');
      if(!document.querySelector('.valeton-bluetooth').textContent.includes('QA 1.0'))throw new Error('Firmware missing');
      const snapshot=await window.rigStudio.call('bootstrap');
      if(snapshot.resources.filter(resource=>resource.kind==='snaptone').length!==50||!snapshot.valetonInventory)throw new Error('Inventory not persisted to resource library');
      document.querySelector('nav button[data-view=resources]').click();await frames();
      const type=Array.from(document.querySelectorAll('select')).find(element=>element.querySelector('option[value="snaptone"]'));
      change(type,'snaptone');await frames();
      const rows=Array.from(document.querySelectorAll('.resource-table tbody tr'));
      if(rows.length!==50||!rows.some(row=>row.textContent.includes('QA SnapTone 50')))throw new Error('SnapTone resource filter incomplete');
      if(rows.some(row=>!row.querySelector('.resource-ai input').disabled||row.querySelector('.resource-ai input').checked))throw new Error('SnapTone offered to AI');
      await devices('content');
      const installations=document.querySelector('[data-device-id="valeton"] .device-files')?.closest('details');if(installations&&!installations.open){installations.querySelector('summary').click();await frames();}
      if(!document.querySelector('[data-device-id="valeton"] .device-file-list').textContent.includes('QA SnapTone 50'))throw new Error('SnapTone missing from installed equipment');
      change(document.querySelector('[data-ble-slot]'),'199');await frames();
      if(!button('test').disabled||!button('save').disabled)throw new Error('Generic design allowed hardware write');
      button('read').click();await busy();await wait(()=>document.querySelector('.rig-heading input'),'Imported rig editor');await ready();await frames();
      if(!document.querySelector('.rig-heading').textContent.includes('Modifications non enregistrées'))throw new Error('Read preset not editable unsaved copy');
      const rigName=document.querySelector('#rig-name').value;
      const direct=document.querySelector('[data-action="send-valeton"]');
      if(!direct||!document.querySelector('[data-action="send-valeton-stage"]'))throw new Error('Rig workflow direct transfer missing');
      direct.click();await frames();
      if(!document.querySelector('nav button[data-view=devices].active')||!document.querySelector('[data-ble-save-panel]').checkVisibility())throw new Error('Direct send did not open unified transfer');
      document.querySelector('nav button[data-view=rigs]').click();await frames();
      if(document.querySelector('#rig-name').value!==rigName)throw new Error('Direct send discarded draft');
      if(!document.querySelector('.rig-heading .toolbar button.primary').textContent.includes('bibliothèque'))throw new Error('Library save indistinguishable from device save');
      await devices('content');if(document.querySelector('[data-ble-slot]').value!=='199')throw new Error('Inventory lost when returning from editor');
      button('read').click();await wait(()=>document.querySelector('.modal'),'Unsaved guard');
      document.querySelector('.modal-actions .secondary').click();await frames();
      return {deviceCount:1,presets:200,namRecords:101,namsShown:20,snaptoneRecords:101,snaptonesShown:50,irs:20,irZeroPreserved:true,noInventedIrRigSlots:true,firmwareVisible:true,readSlot:199,unsavedGuard:true,inventoryPreserved:true,genericWriteDisabled:true,mandatoryExplicitSlot:true,pedalNumberAndIndex:true,directSendKeepsUnsavedRig:true,snaptoneLibraryAndInstalledList:true,snaptoneExcludedFromAI:true};
    `);
    assert.equal(state.calls.filter(call => call.action === 'gp150.read').length, 1, 'Cancel must not read another preset.');
    await evaluate(`document.querySelector('nav button[data-view=rigs]').click();await frames();document.querySelector('[data-action="send-valeton"]').click();await frames();document.querySelector('[data-ble-save-panel]').scrollIntoView({block:'start'});await frames();`);
    await screenshot('rig-direct-transfer-destination.png');
    await evaluate(`document.querySelector('nav button[data-view=resources]').click();await frames();document.querySelector('.resource-table').scrollIntoView({block:'start'});await frames();`);
    await screenshot('snaptone-library.png');
    await evaluate('await devices();');
    if (saveOutcome) {
      report.permanentSave = await evaluate(`
        const name=document.querySelector('[data-ble-save-name]');
        if(name.value!=='QASOURCE')throw new Error('Save name does not default to full source rig name');
        if(!button('save').classList.contains('primary')||!button('test').classList.contains('secondary'))throw new Error('Permanent and temporary operations not distinct');
        for(const invalid of ['TOOLONGNAME','ÉTÉ',' PAD']){
          change(name,invalid);await frames();
          if(name.value!==invalid||!button('save').disabled)throw new Error('Invalid name silently changed or accepted');
          if(button('test').disabled)throw new Error('Save-name validation incorrectly blocks temporary test');
        }
        change(name,'BIBGP150');await frames();
        if(button('save').disabled)throw new Error('Valid named save disabled');
        button('save').click();await wait(()=>document.querySelector('.modal'),'save confirmation');
        const text=document.querySelector('.modal-body').textContent;
        for(const expected of ['GP-150 BLE QA','199','QA 199','BIBGP150'])if(!text.includes(expected))throw new Error('Save confirmation missing '+expected);
        if(!text.includes('restera enregistré et sélectionné'))throw new Error('Permanent effect not explicit');
        document.querySelector('.modal-actions .secondary').click();await frames();
        return {defaultNamePreserved:true,invalidNamesBlockedWithoutTruncation:true,independentTemporaryTest:true,explicitNamedSlotConfirmation:true,cancelDidNotWrite:true};
      `);
      assert.equal(state.saveCount, 0); assert.equal(state.testCount, 0);
      const receipt = await evaluate(`
        button('save').click();await wait(()=>document.querySelector('.modal'),'save confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await wait(()=>document.querySelector('[data-ble-save-result]'),'permanent save result');
        const result=document.querySelector('[data-ble-save-result]'), saved=['success','finalization'].includes(fixture.outcome), restored=fixture.outcome.startsWith('rollback');
        const blocked=['uncertain','finalization','rollback-finalization'].includes(fixture.outcome);
        if(saved&&!result.textContent.includes('Preset enregistré et vérifié'))throw new Error('Confirmed saved state not displayed');
        if(restored&&!result.textContent.includes('preset d’origine restauré'))throw new Error('Rollback state not displayed');
        if(fixture.outcome==='uncertain'&&!result.textContent.includes('Enregistrement non confirmé'))throw new Error('Unknown save falsely confirmed');
        if(!result.textContent.includes('qa-save-backup.prst'))throw new Error('Permanent save backup missing');
        if(blocked&&!result.textContent.includes('qa-save-pending.json'))throw new Error('Recovery path missing');
        if(button('save').disabled!==blocked||button('test').disabled!==blocked)throw new Error('Save/test recovery lock mismatch');
        const selected=document.querySelector('[data-ble-slot]');if(selected.value!=='199'||!selected.selectedOptions[0].textContent.includes(saved?'BIBGP150':'QA 199'))throw new Error('Cached preset name or slot mismatch');
        if(saved&&result.textContent.includes('Restauration non confirmée'))throw new Error('Kept save incorrectly reported as restoration failure');
        if(blocked){change(selected,'198');await frames();if(!button('save').disabled||!button('test').disabled||!document.querySelector('[data-ble-save-result]'))throw new Error('Changing slot bypassed save recovery guard');}
        result.scrollIntoView({block:'center'});await frames();
        return {outcome:fixture.outcome,saved,restored,recoveryRequired:blocked,cachedNameUpdated:saved,backupVisible:true,bothWritesBlockedWhenRequired:true};
      `, { outcome: saveOutcome });
      report.permanentSaveOutcome = receipt;
      await screenshot(`permanent-save-${saveOutcome}.png`);
      assert.equal(state.saveCount, 1); assert.equal(state.testCount, 0);
    } else {
    report.successfulTest = await evaluate(`
      if(button('test').disabled)throw new Error('Test disabled: '+document.querySelector('.valeton-ble-test').textContent);
      button('test').click();await wait(()=>document.querySelector('.modal'),'test confirmation');
      const confirmation=document.querySelector('.modal-body').textContent;
      if(!confirmation.includes('199')||!confirmation.includes('QA 199')||!confirmation.includes('GP-150 BLE QA'))throw new Error('Explicit target missing');
      document.querySelector('.modal-actions .secondary').click();await frames();return {namedConfirmation:true,cancelDidNotWrite:true};
    `);
    assert.equal(state.testCount, 0);
    await evaluate(`button('test').click();await wait(()=>document.querySelector('.modal'),'test confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await wait(()=>document.querySelector('[data-ble-result]'),'test result');
      if(!document.querySelector('[data-ble-result]').textContent.includes('Restauration vérifiée'))throw new Error('Successful restoration missing');
      if(!document.querySelector('[data-ble-result]').textContent.includes('qa-backup-0.prst'))throw new Error('Backup not shown');
      document.querySelector('[data-ble-result]').scrollIntoView({block:'center'});await frames();`);
    assert.equal(state.testCount, 1);
    await screenshot('restoration-verified.png');
    report.uncertainRestoration = await evaluate(`
      button('test').click();await wait(()=>document.querySelector('.modal'),'second test confirmation');document.querySelector('.modal-actions .primary').click();await busy();await ready();await frames();
      const result=document.querySelector('[data-ble-result]');
      if(!result.classList.contains('error-panel')||!result.textContent.includes(fixture.finalizationFailure?'Restauration vérifiée':'Restauration non confirmée')||!result.textContent.includes('qa-backup-1.prst'))throw new Error('Recovery failure not displayed');
      if(fixture.finalizationFailure&&(!result.textContent.includes('qa-pending.json')||!result.textContent.includes('finalisation du compte rendu a échoué')))throw new Error('Finalization failure recovery proof missing');
      if(!button('test').disabled)throw new Error('Uncertain restoration allows another write');
      change(document.querySelector('[data-ble-slot]'),'198');await frames();if(!button('test').disabled||!document.querySelector('[data-ble-result]'))throw new Error('Changing slot cleared recovery warning');
      result.scrollIntoView({block:'center'});await frames();
      return {visibleFailure:true,backupVisible:true,retryBlocked:true,changingSlotDoesNotClearFailure:true,restoredButFinalizationFailed:fixture.finalizationFailure};
    `, { finalizationFailure });
    await screenshot('restoration-unconfirmed.png');
    assert.equal(state.testCount, 2);
    }
    // Persist the editable copy in this isolated library so the normal unsaved-change
    // guard does not prevent Electron from closing after the completed smoke.
    await evaluate(`document.querySelector('nav button[data-view=rigs]').click();await frames();document.querySelector('.rig-heading .toolbar button.primary').click();await wait(()=>document.querySelector('.save-indicator:not(.dirty)')?.textContent.includes('r1'),'Save isolated imported rig');await ready();await frames();await devices();await wait(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return !event.defaultPrevented;},'All local edits persisted before reload');`);
    report.importedCopySaved = true;
    await writeFile(join(directory, 'before-reload.json'), JSON.stringify(report));
    await new Promise<void>((resolveLoaded, reject) => {
      const timeout = setTimeout(() => reject(new Error('Isolated saved library reload did not complete.')), 15000);
      window.webContents.once('did-finish-load', () => { clearTimeout(timeout); resolveLoaded(); });
      window.webContents.reload();
    });
    report.persistedInventory = await evaluate(`
      await devices();await wait(()=>document.querySelector('[data-ble-offline]'),'offline inventory');
      const select=document.querySelector('[data-ble-slot]');
      if(select.value!==''||!select.disabled||!button('save').disabled||!button('test').disabled||!button('read').disabled)throw new Error('Cached snapshot falsely connected or destination remembered');
      if(document.querySelectorAll('[data-ble-inventory-kind="snaptone"] li').length!==50)throw new Error('Cached SnapTone inventory missing');
      document.querySelector('.valeton-bluetooth').scrollIntoView({block:'start'});await frames();
      return {persisted:true,markedOffline:true,slotSelectionCleared:true,cachedWritesDisabled:true};
    `);
    await screenshot('cached-inventory-offline.png');
    report.globalBusyLock = true; report.success = true;
  } catch (error) {
    report.success = false; report.error = error instanceof Error ? error.message : String(error);
    await screenshot('failure.png'); throw error;
  } finally {
    report.workerCalls = state.calls;
    await writeFile(join(directory, 'valeton-bluetooth-ui-smoke.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  }
}
