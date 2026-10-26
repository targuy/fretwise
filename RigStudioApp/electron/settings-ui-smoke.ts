/** Development-only integration checks against an isolated database and blocked device transport. */
import type { BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOCALES, translate } from '../src/i18n.js';

export async function runSettingsUiSmoke(window:BrowserWindow,outputDirectory:string):Promise<void> {
  const evaluate=<T>(source:string):Promise<T>=>window.webContents.executeJavaScript(`(async()=>{
    const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
    const wait=async(fn,label)=>{for(let n=0;n<240;n++){if(await fn())return;await pause();}throw new Error('Settings smoke: '+label);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const change=(element,value)=>{if(!element)throw new Error('Missing control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const nav=async(view)=>{await ready();document.querySelector('nav button[data-view='+view+']').click();await frames();};
    const bootstrap=()=>window.rigStudio.call('bootstrap');
    ${source}
  })()`);
  const evidence:Record<string,unknown>={isolated:true,hardwareWrites:0,paidRequests:0,languages:[]};
  // A system-generated draft title follows locale until explicitly named or saved.
  for(const locale of LOCALES) {
    await evaluate(`
      await nav('rigs');document.querySelector('.topbar .language-trigger').click();await frames();
      document.querySelector('.topbar [data-language=${locale}]').click();
      await wait(()=>document.querySelector('#rig-name')?.value===${JSON.stringify(translate(locale,'Nouveau rig'))},'automatic title localized');
      await ready();
    `);
  }
  await evaluate(`
    document.querySelector('.new-rig').click();await frames();
    document.querySelector('[data-create-rig=reference]').click();await frames();
    if(document.querySelector('#rig-name').value!==${JSON.stringify(translate('de','Nouveau rig'))})throw new Error('New action title not localized');
    change(document.querySelector('#rig-name'),'Nouveau rig');await frames();
    document.querySelector('.topbar .language-trigger').click();await frames();document.querySelector('.topbar [data-language=en]').click();
    await wait(()=>document.documentElement.lang==='en','manual title language');await ready();
    if(document.querySelector('#rig-name').value!=='Nouveau rig')throw new Error('Explicit default-looking title overwritten');
  `);
  evidence.automaticTitleLocalized=true;evidence.explicitDefaultTitlePreserved=true;
  await evaluate(`
    await ready();await nav('rigs');change(document.querySelector('#rig-name'),'QA draft — unchanged 日本語');await frames();
    await nav('settings');change(document.querySelector('[data-setting=openaiModel]'),'qa-unsaved-model');await frames();
  `);
  for(const locale of LOCALES) {
    await evaluate(`
      await ready();document.querySelector('.topbar .language-trigger').click();await frames();
      document.querySelector('.topbar [data-language=${locale}]').click();
      await wait(async()=>document.documentElement.lang==='${locale}'&&(await bootstrap()).settings.language==='${locale}','language persisted');
      await ready();await frames();
      if(document.querySelector('.settings-page h1').textContent!==${JSON.stringify(translate(locale,'Paramètres'))})throw new Error('Settings heading not localized');
      if(!document.querySelector('[data-tone3000-settings]')||document.querySelector('[data-tone3000-settings] h2').textContent!==${JSON.stringify(translate(locale,'Compte TONE3000'))})throw new Error('TONE3000 settings absent or not localized');
      if(document.querySelector('[data-tone3000-token]')?.type!=='password')throw new Error('TONE3000 token field not protected');
      if(document.querySelector('[data-setting=openaiModel]').value!=='qa-unsaved-model')throw new Error('Unsaved AI draft lost');
      if([...document.querySelectorAll('input[type=password]')].some(input=>input.value))throw new Error('Credential disclosed in form');
      for(const view of ['devices','resources','equipment','rigs','settings']) {
        await nav(view);
        const trigger=document.querySelector('.topbar .language-trigger');
        if(!trigger||trigger.disabled||!trigger.querySelector('svg'))throw new Error('Missing language flag on '+view);
        if(document.documentElement.lang!=='${locale}')throw new Error('Locale lost on '+view);
      }
      await nav('rigs');if(document.querySelector('#rig-name').value!=='QA draft — unchanged 日本語')throw new Error('User rig name changed');await nav('settings');
    `);
    (evidence.languages as string[]).push(locale);
    await writeFile(join(outputDirectory,`settings-${locale}.png`),(await window.webContents.capturePage()).toPNG());
  }
  await evaluate(`
    await ready();change(document.querySelector('[data-setting=provider]'),'manual');await frames();
    for(const input of document.querySelectorAll('input[data-device]'))if(input.checked){input.click();await frames();}
    document.querySelector('[data-action=save-settings]').click();
    await wait(async()=>{const data=await bootstrap();return data.settings.ai.provider==='manual'&&data.settings.ai.openaiModel==='qa-unsaved-model'&&data.settings.ownedDevices.length===0;},'settings saved');
    await wait(()=>!document.querySelector('.settings-controls').disabled,'settings form available');
    await nav('devices');if(document.querySelectorAll('[data-hardware-card]:not([data-hardware-card="reaper"])').length)throw new Error('Unowned device still listed');
    if(!document.querySelector('[data-hardware-card="reaper"]'))throw new Error('PC workspace unavailable without owned hardware');
    await nav('settings');
  `);
  evidence.allViewsHaveLanguageMenu=true;evidence.unsavedDraftPreserved=true;evidence.settingsSaved=true;evidence.ownedDevicesApplied=true;evidence.credentialsNeverDisplayed=true;
  // Simulate a restart of the renderer after saving; main's settings remain on disk.
  await evaluate(`
    await nav('rigs');document.querySelector('.rig-heading .toolbar button.primary').click();
    await wait(()=>!document.querySelector('.save-indicator.dirty'),'rig draft saved');await ready();await frames();
  `);
  const loaded=new Promise<void>(resolve=>window.webContents.once('did-finish-load',()=>resolve()));
  window.webContents.reload();await loaded;
  await evaluate(`
    await ready();await wait(()=>document.documentElement.lang==='de','language restored after reload');await nav('settings');
    if(document.querySelector('[data-setting=openaiModel]').value!=='qa-unsaved-model')throw new Error('Saved settings not restored');
    if(document.querySelector('[data-setting=provider]').value!=='manual')throw new Error('Provider not restored');
  `);
  evidence.reloadRestored=true;
  await evaluate(`
    await ready();await nav('settings');
    await wait(()=>document.querySelector('[data-tone3000-client-id]')&&!document.querySelector('[data-tone3000-client-id]').disabled,'TONE settings ready');
    change(document.querySelector('[data-tone3000-client-id]'),'t3k_pub_rigstudio-ui-test');await frames();
    document.querySelector('[data-tone3000-save-client]').click();
    await wait(async()=>(await window.rigStudio.call('tone3000Status')).clientId==='t3k_pub_rigstudio-ui-test','TONE client saved');
    await wait(()=>!document.querySelector('[data-tone3000-token]').disabled,'TONE key ready');
    document.querySelector('[data-tone3000-settings] details').open=true;
    change(document.querySelector('[data-tone3000-token]'),'oauth-ui-only-not-a-real-token');await frames();
    document.querySelector('[data-tone3000-save-token]').click();
    await wait(async()=>(await window.rigStudio.call('tone3000Status')).configured,'TONE token encrypted');
    await wait(()=>!document.querySelector('[data-tone3000-token]').value&&!document.querySelector('[data-tone3000-token]').disabled,'TONE input cleared');
    const status=await window.rigStudio.call('tone3000Status');
    if(JSON.stringify(status).includes('oauth-ui-only-not-a-real-token'))throw new Error('TONE credential disclosed');
    document.querySelector('[data-tone3000-disconnect]').click();
    await wait(async()=>!(await window.rigStudio.call('tone3000Status')).configured,'TONE disconnected');
    document.querySelector('[data-tone3000-settings] details').open=false;
    for(const action of ['tone3000Start','tone3000Poll','tone3000OpenLogin','tone3000Inspect','tone3000Download']) {
      let rejected=false;try{await window.rigStudio.call(action,{url:'https://www.tone3000.com/tones/42',modelId:'17'});}catch{rejected=true;}
      if(!rejected)throw new Error('TONE smoke network guard absent: '+action);
    }
    document.querySelector('[data-tone3000-settings]').scrollIntoView({block:'start'});await frames();
  `);
  evidence.tone3000CredentialsEncrypted=true;evidence.tone3000DisconnectVerified=true;evidence.tone3000NetworkBlocked=true;
  await writeFile(join(outputDirectory,'settings-tone3000.png'),(await window.webContents.capturePage()).toPNG());
  await writeFile(join(outputDirectory,'settings-ui-smoke.json'),JSON.stringify(evidence,null,2));
}
