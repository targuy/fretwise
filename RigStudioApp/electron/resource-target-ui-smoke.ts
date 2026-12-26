/** Isolated UI checks for fixture-only NAM transfers. No device or real plugin writes. */
import type { BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function runResourceTargetUiSmoke(
  window: BrowserWindow, outputDirectory: string,
): Promise<Record<string, unknown>> {
  const evaluate = <T>(source: string): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
    const wait=async(fn,label)=>{for(let n=0;n<480;n++){if(await fn())return;await pause();}throw new Error('Resource transfer smoke: '+label);};
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const change=(element,value)=>{if(!element)throw new Error('Resource transfer smoke: missing control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'application ready');
    const nav=async(view)=>{await ready();document.querySelector('nav button[data-view='+view+']').click();await frames();};
    const bootstrap=()=>window.rigStudio.call('bootstrap');
    const resource=async()=>{const data=await bootstrap();return data.resources.find(row=>row.metadata.toneModelId==='42424202'&&row.creator==='RigStudio QA'&&row.license==='CC0-1.0');};
    const panel=()=>document.querySelector('[data-resource-transfer]');
    const control=name=>panel()?.querySelector('[data-resource-transfer-'+name+']');
    const readyPanel=()=>wait(()=>panel()&&control('preview')&&!control('preview').disabled,'transfer panel ready');
    const preview=async()=>{await readyPanel();control('preview').click();await wait(()=>control('preview-result')&&control('apply')&&!control('apply').disabled,'destination preview');return control('preview-result').querySelector('code').textContent;};
    const doubleApply=async()=>{const button=control('apply');button.click();button.click();await wait(()=>control('receipt'),'transfer receipt');await readyPanel();};
    ${source}
  })()`);

  await evaluate(`
    if(!await resource())throw new Error('QA downloaded NAM fixture required');
    window.__resourceTransferSmoke={rigsBefore:JSON.stringify((await bootstrap()).rigs),draft:'QA transfert — brouillon conservé'};
    await nav('rigs');change(document.querySelector('#rig-name'),window.__resourceTransferSmoke.draft);await frames();
    await nav('nam3000');await wait(()=>document.querySelector('[data-tone3000-query]'),'catalogue mounted');
    change(document.querySelector('[data-tone3000-query]'),'QA fixture tone');await frames();
    document.querySelector('[data-tone3000-search-submit]').click();
    await wait(()=>document.querySelector('[data-tone3000-select="424242"]'),'fixture result');
    document.querySelector('[data-tone3000-select="424242"]').click();
    await wait(()=>document.querySelector('[data-tone3000-search-model] option[value="42424202"]'),'fixture model');
    change(document.querySelector('[data-tone3000-search-model]'),'42424202');await frames();
    document.querySelector('[data-tone3000-search-download]').click();await readyPanel();
    change(control('name'),'QA HeadRush transfer');await frames();
    if(control('target').value!=='headrush')change(control('target'),'headrush');await frames();
    await preview();change(control('name'),'QA HeadRush transfer revised');await frames();
    if(control('preview-result')||control('apply'))throw new Error('Edited name kept an obsolete preview');
    window.__resourceTransferSmoke.headrushPath=await preview();await doubleApply();
    if(control('receipt').querySelector('code').textContent!==window.__resourceTransferSmoke.headrushPath)throw new Error('HeadRush receipt path changed');
    const saved=await resource();
    const binding=saved.bindings.filter(row=>row.target==='headrush'&&row.confirmed);
    if(binding.length!==1||binding[0].fileName!==window.__resourceTransferSmoke.headrushPath)throw new Error('HeadRush verified path not bound');
    if(saved.metadata.qaTransferApplyCount?.headrush!==1)throw new Error('Double click replayed HeadRush transfer');
    panel().scrollIntoView({block:'center'});await frames();
  `);
  await writeFile(join(outputDirectory, 'nam-transfer-headrush.png'),
    (await window.webContents.capturePage()).toPNG());

  await evaluate(`
    change(control('target'),'tone3000');await frames();change(control('name'),'QA TONE3000 transfer');await frames();
    if(control('receipt')||control('preview-result'))throw new Error('Changed destination kept previous transfer state');
    window.__resourceTransferSmoke.tone3000Path=await preview();await doubleApply();
    const saved=await resource();
    const binding=saved.bindings.filter(row=>row.target==='tone3000'&&row.confirmed);
    const expectedName=window.__resourceTransferSmoke.tone3000Path.split(String.fromCharCode(92)).join('/').split('/').at(-1);
    if(binding.length!==1||binding[0].fileName!==expectedName)throw new Error('TONE3000 verified preset filename not bound');
    if(saved.metadata.qaTransferApplyCount?.tone3000!==1)throw new Error('Double click replayed TONE3000 transfer');
    if(control('receipt').querySelector('code').textContent!==window.__resourceTransferSmoke.tone3000Path)throw new Error('TONE3000 receipt path changed');
    panel().scrollIntoView({block:'center'});await frames();
  `);
  await writeFile(join(outputDirectory, 'nam-transfer-tone3000.png'),
    (await window.webContents.capturePage()).toPNG());

  await evaluate(`
    change(control('target'),'headrush');await frames();change(control('name'),'QA interrupted transfer');await frames();
    window.__resourceTransferSmoke.recoveryPath=await preview();control('apply').click();
    await wait(()=>control('error')&&control('recover')&&!control('recover').disabled,'interrupted transfer recovery');
    if(control('apply')||control('preview-result'))throw new Error('Failed transfer retained a reusable preview');
    let saved=await resource();
    if(saved.metadata.qaTransferApplyCount?.headrush!==2)throw new Error('Interrupted transfer fixture not counted once');
    if(saved.bindings.find(row=>row.target==='headrush')?.fileName!==window.__resourceTransferSmoke.headrushPath)throw new Error('Unconfirmed transfer replaced verified binding');
    const recover=control('recover');recover.click();recover.click();
    await wait(()=>control('receipt'),'recovery receipt');await readyPanel();saved=await resource();
    if(saved.metadata.qaTransferApplyCount?.headrush!==2||saved.metadata.qaTransferRecoverCount!==1)throw new Error('Recovery replayed transfer or ran twice');
    const binding=saved.bindings.filter(row=>row.target==='headrush'&&row.confirmed);
    if(binding.length!==1||binding[0].fileName!==window.__resourceTransferSmoke.recoveryPath)throw new Error('Recovered HeadRush path not bound');
    panel().scrollIntoView({block:'center'});await frames();
  `);
  await writeFile(join(outputDirectory, 'nam-transfer-recovery.png'),
    (await window.webContents.capturePage()).toPNG());

  const evidence = await evaluate<Record<string, unknown>>(`
    const saved=await resource();
    if(JSON.stringify((await bootstrap()).rigs)!==window.__resourceTransferSmoke.rigsBefore)throw new Error('Resource transfer mutated a saved rig');
    await nav('rigs');
    if(document.querySelector('#rig-name')?.value!==window.__resourceTransferSmoke.draft)throw new Error('Resource transfer lost the unsaved rig draft');
    if(!document.querySelector('.save-indicator.dirty'))throw new Error('Resource transfer marked unsaved draft as saved');
    const result={isolated:true,fixtureOnly:true,hardwareWrites:0,realPluginWrites:0,
      headrushPath:window.__resourceTransferSmoke.headrushPath,tone3000Path:window.__resourceTransferSmoke.tone3000Path,
      recoveryPath:window.__resourceTransferSmoke.recoveryPath,
      applyCount:saved.metadata.qaTransferApplyCount,recoverCount:saved.metadata.qaTransferRecoverCount,
      editedNameInvalidatesPreview:true,oneShotApplyVerified:true,interruptedTransferRecoveredWithoutResend:true,
      savedRigsUnchanged:true,unsavedDraftPreserved:true};
    delete window.__resourceTransferSmoke;return result;
  `);
  await writeFile(join(outputDirectory, 'resource-target-ui-smoke.json'), JSON.stringify(evidence, null, 2));
  return evidence;
}
