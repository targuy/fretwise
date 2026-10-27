/** Development-only integration checks against an isolated database and blocked device transport. */
import type { BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOCALES, translate } from '../src/i18n.js';
import { runResourceTargetUiSmoke } from './resource-target-ui-smoke.js';
import { version as appVersion } from '../package.json';

export async function runSettingsUiSmoke(window:BrowserWindow,outputDirectory:string):Promise<void> {
  let evaluationIndex = 0;
  const evaluate=async<T>(source:string):Promise<T>=>{
    const index = ++evaluationIndex;
    console.log(`Settings UI phase ${index}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([window.webContents.executeJavaScript(`(async()=>{
    const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
    const wait=async(fn,label)=>{for(let n=0;n<240;n++){if(await fn())return;await pause();}throw new Error('Settings smoke: '+label);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const change=(element,value)=>{if(!element)throw new Error('Missing control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const nav=async(view)=>{await ready();document.querySelector('nav button[data-view='+view+']').click();await frames();};
    const bootstrap=()=>window.rigStudio.call('bootstrap');
    ${source}
  })()`) as Promise<T>, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Settings UI phase ${index} exceeded 25 seconds`)), 25000);
    })]); } finally { if (timer) clearTimeout(timer); }
  };
  const evidence:Record<string,unknown>={isolated:true,hardwareWrites:0,paidRequests:0,languages:[]};
  await evaluate(`
    await ready();
    const version=document.querySelector('[data-app-version]');
    if(version?.getAttribute('data-app-version')!==${JSON.stringify(appVersion)} ||
      version.textContent!==${JSON.stringify(`RigStudio · v${appVersion}`)})throw new Error('App version missing or stale');
    if(Number.parseFloat(getComputedStyle(version).fontSize)>11)throw new Error('App version should be discreet');
  `);
  evidence.appVersion=appVersion;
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
    await wait(()=>document.querySelector('[data-tone3000-client-id]')&&!document.querySelector('[data-tone3000-client-id]').matches(':disabled'),'TONE settings ready');
    change(document.querySelector('[data-tone3000-client-id]'),'t3k_pub_rigstudio-ui-test');await frames();
    document.querySelector('[data-tone3000-save-client]').click();
    await wait(async()=>(await window.rigStudio.call('tone3000Status')).clientId==='t3k_pub_rigstudio-ui-test','TONE client saved');
    await wait(()=>!document.querySelector('[data-tone3000-token]').matches(':disabled'),'TONE key ready');
    document.querySelector('[data-tone3000-settings] details').open=true;
    change(document.querySelector('[data-tone3000-token]'),'oauth-ui-only-not-a-real-token');await frames();
    document.querySelector('[data-tone3000-save-token]').click();
    await wait(async()=>(await window.rigStudio.call('tone3000Status')).configured,'TONE token encrypted');
    await wait(()=>!document.querySelector('[data-tone3000-token]').value&&!document.querySelector('[data-tone3000-token]').matches(':disabled'),'TONE input cleared');
    const status=await window.rigStudio.call('tone3000Status');
    if(JSON.stringify(status).includes('oauth-ui-only-not-a-real-token'))throw new Error('TONE credential disclosed');
    await wait(()=>document.querySelector('[data-tone3000-state="connected"]'),'account actually verified');
    if(status.state!=='connected'||status.account?.username!=='rigstudio-ui-test'||!status.verifiedAt)throw new Error('Stored token mistaken for verified connection');
    if(document.querySelector('[data-tone3000-connect]')||!document.querySelector('[data-tone3000-verify]'))throw new Error('Verified account invited to authorize again');
    if(document.querySelector('[data-tone3000-client-id]'))throw new Error('Stored application key requested again');
    change(document.querySelector('[data-tone3000-token]'),'t3k_pub_invalid_as_user_token');await frames();
    document.querySelector('[data-tone3000-save-token]').click();
    await wait(()=>document.querySelector('[data-tone3000-settings] [role=alert]'),'public key rejected as OAuth');
    if((await window.rigStudio.call('tone3000Status')).state!=='connected')throw new Error('Mistyped key destroyed a healthy session');
    await wait(()=>!document.querySelector('[data-tone3000-verify]').matches(':disabled'),'verification available');
    document.querySelector('[data-tone3000-verify]').click();
    await frames();
    await wait(()=>document.querySelector('[data-tone3000-state="connected"]')&&!document.querySelector('[data-tone3000-verify]').matches(':disabled'),'connected without another login');
    if(document.querySelector('[data-tone3000-grant]'))throw new Error('Verification started a new browser authorization');
    await wait(()=>!document.querySelector('[data-tone3000-disconnect]').matches(':disabled'),'disconnect ready');
    document.querySelector('[data-tone3000-disconnect]').click();
    await frames();
    await wait(async()=>!(await window.rigStudio.call('tone3000Status')).configured,'TONE disconnected');
    document.querySelector('[data-tone3000-settings] details').open=false;
    for(const action of ['tone3000Start','tone3000Poll','tone3000OpenLogin','tone3000Inspect','tone3000Download','tone3000Search']) {
      let rejected=false;try{await window.rigStudio.call(action,{url:'https://www.tone3000.com/tones/42',modelId:'17'});}catch{rejected=true;}
      if(!rejected)throw new Error('TONE smoke network guard absent: '+action);
    }
    document.querySelector('[data-tone3000-settings]').scrollIntoView({block:'start'});await frames();
  `);
  evidence.tone3000CredentialsEncrypted=true;evidence.tone3000DisconnectVerified=true;evidence.tone3000NetworkBlocked=true;
  evidence.tone3000ApiVerified=true;evidence.tone3000NoRepeatedLogin=true;evidence.tone3000PublicKeyRejectedWithoutDisconnect=true;
  await writeFile(join(outputDirectory,'settings-tone3000.png'),(await window.webContents.capturePage()).toPNG());
  await evaluate(`
    document.querySelector('.topbar .language-trigger').click();await frames();
    document.querySelector('.topbar [data-language=fr]').click();
    await wait(()=>document.documentElement.lang==='fr','French NAM3000 preview');await ready();
    await window.rigStudio.call('tone3000SetToken',{token:'oauth-ui-only-not-a-real-token'});
    await nav('resources');
    const open=document.querySelector('[data-open-nam3000]');
    if(!open)throw new Error('NAM3000 catalogue button absent from resources');
    open.click();await frames();
    await wait(()=>document.querySelector('nav button[data-view=nam3000]')?.classList.contains('active'),'NAM3000 dedicated view');
    await wait(()=>document.querySelector('[data-tone3000-query]'),'TONE search mounted');
    await wait(()=>document.querySelector('[data-tone3000-catalogue-state="connected"]'),'verified connection visible in NAM3000');
    const before=(await bootstrap()).resources.length;
    change(document.querySelector('[data-tone3000-query]'),'QA fixture tone');await frames();
    document.querySelector('[data-tone3000-search-submit]').click();
    await wait(()=>document.querySelector('[data-tone3000-select="424242"]'),'TONE search fixture result');
    if(document.querySelectorAll('[data-tone3000-select]').length!==1)throw new Error('Unexpected TONE fixture results');
    document.querySelector('[data-tone3000-select="424242"]').click();
    await wait(()=>document.querySelector('[data-tone3000-search-model] option[value="42424202"]'),'TONE fixture model');
    change(document.querySelector('[data-tone3000-search-model]'),'42424202');await frames();
    document.querySelector('[data-tone3000-search-download]').click();
    await wait(async()=>{const data=await bootstrap();return data.resources.length===before+1&&data.resources.some(row=>row.metadata.toneModelId==='42424202');},'TONE fixture retained in library');
    const saved=(await bootstrap()).resources.find(row=>row.metadata.toneModelId==='42424202');
    if(!saved.localFile||!/^[a-f0-9]{64}$/.test(saved.localFile.sha256)||saved.creator!=='RigStudio QA'||saved.license!=='CC0-1.0'||saved.metadata.sourceToneUrl!=='https://www.tone3000.com/tones/424242')throw new Error('TONE fixture provenance lost');
    if(!/^[a-f0-9]{64}$/.test(saved.metadata.localAssets?.metadataSha256)||saved.metadata.localAssets.imageStatus!=='absent')throw new Error('TONE fixture local metadata not retained honestly');
    await wait(()=>document.querySelector('[data-tone3000-export-bundle]')&&!document.querySelector('[data-tone3000-export-bundle]').disabled,'TONE fixture export button ready');
    document.querySelector('[data-tone3000-export-bundle]').click();
    await wait(()=>[...document.querySelectorAll('[data-tone3000-search] [role=status]')].some(element=>element.textContent.includes('Fichier et fiche exportés. Aucune image locale disponible.')),'TONE fixture bundle exported');
    if([...document.querySelectorAll('input[type=password]')].some(input=>input.value))throw new Error('Credential disclosed after TONE search');
    document.querySelector('[data-tone3000-search]').scrollIntoView({block:'start'});await frames();
  `);
  evidence.tone3000SearchFixture=true;evidence.tone3000SearchDownloadCreatorLicense=true;evidence.tone3000SearchLocalMetadataVerified=true;evidence.tone3000SearchBundleExport=true;
  await writeFile(join(outputDirectory,'tone3000-search.png'),(await window.webContents.capturePage()).toPNG());
  evidence.resourceTargetTransfers = await runResourceTargetUiSmoke(window, outputDirectory);
  evidence.namCalibration = await evaluate(`
    await nav('rigs');const draftName=document.querySelector('#rig-name').value;
    const before=await bootstrap();
    await nav('resources');
    const panel=document.querySelector('[data-nam-calibration-panel]');
    if(!panel)throw new Error('NAM calibration panel absent');
    const button=panel.querySelector('[data-nam-calibration-refresh]');
    if(button.matches(':disabled'))throw new Error('NAM calibration unavailable for retained files');
    button.click();await frames();
    await wait(()=>!document.querySelector('[data-nam-calibration-refresh]').matches(':disabled')&&document.querySelector('[data-nam-calibration-report]'),'NAM calibration report ready');
    const report=await window.rigStudio.call('namCalibrationStatus');
    if(!report||report.resourcesScanned<1)throw new Error('NAM calibration report missing');
    if(!document.querySelector('[data-nam-calibration-facts]'))throw new Error('NAM source facts unavailable');
    const after=await bootstrap();
    if(after.rigs.length!==before.rigs.length)throw new Error('NAM correction changed rig count');
    await nav('rigs');
    if(document.querySelector('#rig-name').value!==draftName)throw new Error('NAM correction discarded editor draft');
    return {reportVisible:true,sourceFactsVisible:true,draftPreserved:true,networkRequests:0,hardwareWrites:0};
  `);
  evidence.resourceAudit = await evaluate(`
    await nav('rigs');
    const draftName=document.querySelector('#rig-name').value;
    const dirty=!!document.querySelector('.save-indicator.dirty');
    const before=await bootstrap();
    const fixture=before.resources.find(row=>row.metadata.toneModelId==='42424202'&&row.creator==='RigStudio QA');
    if(!fixture?.localFile)throw new Error('Retained audit fixture missing');
    const fixtureHash=fixture.localFile.sha256;
    await nav('resources');
    const panel=document.querySelector('[data-testid="resource-audit-panel"]');
    if(!panel)throw new Error('Resource audit panel absent from resources');
    const button=[...panel.querySelectorAll('button')].find(item=>item.textContent===${JSON.stringify(translate('fr','Vérifier et compléter la bibliothèque'))});
    if(!button||button.disabled)throw new Error('Resource audit action unavailable');
    button.click();await frames();
    await wait(()=>document.querySelector('[data-testid="resource-audit-panel"]')?.getAttribute('aria-busy')==='false'
      &&document.querySelector('[data-testid="resource-audit-panel"] [role=status]'),'resource audit finished and report visible');
    await ready();
    const report=await window.rigStudio.call('resourceAuditStatus');
    if(!report||report.scannedFiles<1||report.uniqueFiles<1)throw new Error('Resource audit report missing');
    if(!report.libraryDirectory.replaceAll(String.fromCharCode(92),'/').endsWith('/local-library'))throw new Error('Resource audit escaped isolated library');
    const exact=report.entries.find(row=>row.sha256===fixtureHash&&row.local==='present');
    if(!exact||!exact.locations.some(location=>location.target==='disk'&&location.verification==='sha256'
      &&location.presence==='present'&&location.sha256===fixtureHash&&location.location.startsWith(report.libraryDirectory)))throw new Error('Resource audit omitted canonical exact fixture');
    if(!document.querySelector('[data-audit-entry="sha256:'+fixtureHash+'"]'))throw new Error('Canonical local fixture absent from audit table');
    for(const target of ['headrush','valeton'])if(report.targets.find(item=>item.target===target)?.state!=='unreachable')throw new Error('Isolated audit claimed a live device inventory');
    if(document.querySelector('[data-testid="resource-audit-panel"] [role=alert]'))throw new Error('Audit UI reported an error');
    await nav('devices');
    if(!document.querySelector('[data-testid="resource-audit-panel"] [role=status]'))throw new Error('Resource audit report absent from devices');
    if(!document.querySelector('[data-audit-entry="sha256:'+fixtureHash+'"]'))throw new Error('Device page lost canonical fixture report');
    const after=await bootstrap();
    if(after.rigs.length!==before.rigs.length||JSON.stringify(after.rigs)!==JSON.stringify(before.rigs))throw new Error('Resource audit changed saved rigs');
    await nav('rigs');
    if(document.querySelector('#rig-name').value!==draftName)throw new Error('Resource audit discarded editor draft');
    if(!!document.querySelector('.save-indicator.dirty')!==dirty)throw new Error('Resource audit changed draft save state');
    return {reportVisible:true,resourcesPanel:true,devicesPanel:true,canonicalFixtureVisible:true,
      localLibraryIsolated:true,exactSha256Verified:true,savedRigsUnchanged:true,draftPreserved:true,
      deviceStatesUnknown:true,networkRequests:0,hardwareWrites:0,scannedFiles:report.scannedFiles,uniqueFiles:report.uniqueFiles};
  `);
  await evaluate(`
    await nav('resources');document.querySelector('[data-testid="resource-audit-panel"]').scrollIntoView({block:'start'});await frames();
  `);
  await writeFile(join(outputDirectory,'resource-audit.png'),(await window.webContents.capturePage()).toPNG());
  await writeFile(join(outputDirectory,'settings-ui-smoke.json'),JSON.stringify(evidence,null,2));
}
