/** Development-only DOM smoke, called only against a dedicated artifacts database. */
import type { BrowserWindow } from 'electron';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { ToneResource } from '../src/domain.js';

export async function runResourceUiSmoke(window: BrowserWindow, outputDirectory: string): Promise<void> {
  const evaluate = <T>(script: string): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
    const wait=async(check,label)=>{for(let tries=0;tries<200;tries++){if(await check())return;await pause();}throw new Error('Smoke UI : '+label);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'interface disponible');
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const navigate=async(label)=>{await ready();const button=[...document.querySelectorAll('nav button')].find(item=>item.textContent.includes(label));if(!button)throw new Error('Navigation absente : '+label);button.click();await frames();};
    const change=(element,value)=>{if(!element)throw new Error('Contrôle absent');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('change',{bubbles:true}));};
    const bootstrap=()=>window.rigStudio.call('bootstrap');
    ${script}
  })()`);
  const proof: Record<string, unknown> = { startedAt: new Date().toISOString(), isolated: true, hardwareRequests: 0 };
  const original = await evaluate<ToneResource>(`
    await navigate('NAM & IR');await wait(()=>document.querySelectorAll('.resource-table tbody tr').length>0,'catalogue rempli');
    const data=await bootstrap();const resource=data.resources.find(value=>value.kind==='nam'&&value.bindings.some(binding=>binding.target==='valeton'&&Number.isInteger(binding.slot)&&binding.slot>=1&&binding.slot<=20));
    if(!resource)throw new Error('Fixture NAM avec slot GP-150 requise');return resource;
  `);
  const resourceId = JSON.stringify(original.id);
  const originalEnabled = original.aiEnabled !== false;
  let runFailure: unknown;
  try {
    const changed = await evaluate<ToneResource>(`
      [...document.querySelectorAll('[data-resource-id]')].find(row=>row.dataset.resourceId===${resourceId}).querySelector('input[type=checkbox]').click();
      await wait(async()=>{const resource=(await bootstrap()).resources.find(value=>value.id===${resourceId});return resource&&resource.aiEnabled===${!originalEnabled};},'préférence IA persistée');
      await ready();return (await bootstrap()).resources.find(value=>value.id===${resourceId});
    `);
    proof.aiPreferencePersisted = changed.aiEnabled === !originalEnabled && (changed.revision ?? 0) > (original.revision ?? 0);
    if (!proof.aiPreferencePersisted) throw new Error('Préférence IA non persistée avec révision.');
    await evaluate(`
      [...document.querySelectorAll('[data-resource-id]')].find(row=>row.dataset.resourceId===${resourceId}).querySelector('input[type=checkbox]').click();
      await wait(async()=>(await bootstrap()).resources.find(value=>value.id===${resourceId}).aiEnabled===${originalEnabled},'préférence IA restaurée');await ready();
    `);
    proof.filters = await evaluate(`
      const select=document.querySelector('.resource-filters select');const counts={};
      for(const kind of ['ir','nam']){change(select,kind);await frames();const rows=[...document.querySelectorAll('.resource-table tbody tr')];
        if(!rows.length||rows.some(row=>row.querySelector('.resource-type').textContent!==kind.toUpperCase()))throw new Error('Filtre type invalide : '+kind);counts[kind]=rows.length;}
      change(select,'all');await frames();return counts;
    `);
    await evaluate(`
      [...document.querySelectorAll('[data-resource-id]')].find(row=>row.dataset.resourceId===${resourceId}).querySelector('.resource-title').click();
      await wait(()=>document.querySelector('[role=dialog] .resource-editor'),'fiche ouverte');
      const role=[...document.querySelectorAll('.resource-kind-role label')].find(label=>label.textContent.startsWith('Rôle sonore')).querySelector('select');
      if(![...role.options].some(option=>option.value==='amp_cab'))throw new Error('Choix ampli+baffle absent');
      change(role,'amp');await frames();
      const confirmation=document.querySelector('[data-binding-target=valeton] input[type=checkbox]');
      if(confirmation.disabled)throw new Error('Confirmation GP-150 inaccessible pour slot valide');if(!confirmation.checked)confirmation.click();await frames();
    `);
    await writeFile(join(outputDirectory, 'resource-modal.png'), (await window.webContents.capturePage()).toPNG());
    await evaluate(`
      document.querySelector('.resource-save button').click();await wait(()=>!document.querySelector('.resource-editor'),'fiche enregistrée');await ready();
      const saved=(await bootstrap()).resources.find(value=>value.id===${resourceId});
      if(saved.role!=='amp'||!saved.bindings.find(binding=>binding.target==='valeton').confirmed)throw new Error('Rôle ou installation non persisté');
      await navigate('Matériel & Logiciel');
      document.querySelector('[data-device-panel=valeton]').click();await frames();
      document.querySelector('[data-device-section=content]').click();await frames();
      const card=document.querySelector('[data-device-id=valeton]');
      const installations=card.querySelector('.device-files')?.closest('details');if(installations&&!installations.open){installations.querySelector('summary').click();await frames();}
      if(!card.querySelector('.device-files > .device-file-list')?.textContent.includes(${JSON.stringify(original.name)}))throw new Error('Installation confirmée absente de Mes appareils');
      if(!card.querySelector('.device-files details summary').textContent.includes('À vérifier'))throw new Error('Séparation à vérifier absente');
      card.querySelector('.device-files').scrollIntoView({block:'center'});await frames();
    `);
    proof.roleAndInstallationPersisted = true;
    proof.deviceConfirmedAndUnconfirmedSeparated = true;
    await writeFile(join(outputDirectory, 'resource-devices.png'), (await window.webContents.capturePage()).toPNG());
  } catch (error) { runFailure = error; throw error; }
  finally {
    try {
    const restored = await evaluate<ToneResource>(`
      const current=(await bootstrap()).resources.find(value=>value.id===${resourceId});
      return window.rigStudio.call('saveResource',{...${JSON.stringify(original)},revision:current.revision});
    `);
    const comparable = (value: ToneResource) => { const { revision: _revision, ...fields } = value; return fields; };
    // The IPC records every explicit role edit, including restoration of the original role.
    // Preserve this audit marker; every other persisted field must match the original.
    proof.roleConfirmationAuditPersisted = restored.metadata.roleUserConfirmed === true;
    const expected = { ...original, metadata: { ...original.metadata, roleUserConfirmed: true } };
    proof.originalFieldsRestoredWithRoleConfirmationAudit = proof.roleConfirmationAuditPersisted &&
      isDeepStrictEqual(comparable(expected), comparable(restored));
    if (!proof.originalFieldsRestoredWithRoleConfirmationAudit) throw new Error('Les données initiales et leur confirmation de rôle n’ont pas été conservées.');
    await evaluate(`
      await ready();const close=document.querySelector('[role=dialog] button[aria-label=Fermer]');if(close)close.click();
      const discard=[...document.querySelectorAll('[role=dialog] .modal-actions button')].find(button=>button.textContent==='Continuer');if(discard)discard.click();await frames();
      document.querySelector('button[aria-label="Actualiser la bibliothèque"]').click();await ready();
      await navigate('NAM & IR');document.querySelector('.page-heading').scrollIntoView({block:'start'});await frames();
    `);
    proof.finishedAt = new Date().toISOString();
    await writeFile(join(outputDirectory, 'resources-ui-smoke.json'), JSON.stringify(proof, null, 2));
    } catch (restoreError) {
      if (runFailure) throw new AggregateError([runFailure, restoreError], 'Échec du smoke et de la restauration isolée.');
      throw restoreError;
    }
  }
}
