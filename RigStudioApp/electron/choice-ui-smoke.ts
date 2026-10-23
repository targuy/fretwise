/** Development-only UI checks against synthetic traces, isolated storage and blocked transport. */
import type { BrowserWindow } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function runChoiceUiSmoke(window:BrowserWindow,outputDirectory:string):Promise<void> {
  const fixture=JSON.parse(await readFile(join(process.env.RIGSTUDIO_DATA_DIR!,'choice-fixture.json'),'utf8')) as {
    rigId:string;missingRigId:string;traceId:string;type:string;alternative:string;reason:string;
  };
  const evaluate=<T>(source:string):Promise<T>=>window.webContents.executeJavaScript(`(async()=>{
    const fixture=${JSON.stringify(fixture)};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
    const wait=async(fn,label)=>{for(let n=0;n<240;n++){if(await fn())return;await pause();}throw new Error('Choice smoke: '+label);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const change=(element,value)=>{if(!element)throw new Error('Missing control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const button=(text)=>Array.from(document.querySelectorAll('button')).find(item=>item.textContent.trim()===text);
    const parameter=(key)=>{const items=Array.from(document.querySelectorAll('.parameter-grid .parameter'));if(key==='Type'||key==='Type2')return items.filter(item=>Array.from(item.querySelectorAll('select option')).some(option=>option.value===fixture.type))[key==='Type'?0:1];return items.find(item=>item.querySelector(':scope > span')?.textContent.trim().split(' · ')[0]===key);};
    const openRig=async(id)=>{await ready();document.querySelector('nav button[data-view=rigs]').click();await frames();change(document.querySelector('.mobile-library select'),id);await wait(()=>document.querySelector('.mobile-library select')?.value===id,'load rig');await frames();document.querySelector('.block-card').click();await frames();};
    const closeReview=async()=>{document.querySelector('.modal > header button').click();await wait(()=>!document.querySelector('.generation-review'),'close trace');};
    const openReview=async()=>{await ready();button('Consulter les choix IA').click();await wait(()=>document.querySelector('.generation-review'),'open trace');await frames();};
    ${source}
  })()`);
  const report:Record<string,unknown>={isolated:true,hardwareWrites:0,paidRequests:0,fixture:true};
  report.initialReview=await evaluate(`
    await openRig(fixture.rigId);
    await openReview();
    const review=document.querySelector('.generation-review');
    if(!review.textContent.includes(fixture.reason)||!review.textContent.includes(fixture.type))throw new Error('Trace reason/model missing');
    if(review.textContent.includes('modifié après la génération'))throw new Error('Initial fixture incorrectly stale');
    review.querySelector('details').open=true;await frames();
    if(!review.textContent.includes(fixture.alternative))throw new Error('Real model alternative missing');
    return {model:fixture.type,alternative:fixture.alternative,reasonVisible:true,matchesCurrentRig:true};
  `);
  await writeFile(join(outputDirectory,'choice-ui-trace.png'),(await window.webContents.capturePage()).toPNG());
  report.controls=await evaluate(`
    await closeReview();
    const type=parameter('Type')?.querySelector('select');
    if(type?.value!==fixture.type)throw new Error('Native Type selector mismatch');
    change(type,fixture.alternative);await frames();
    const doubling=parameter('Doubling')?.querySelector('input[type=checkbox]');
    if(!doubling||doubling.checked)throw new Error('Expected Single boolean');
    if(parameter('Type2'))throw new Error('Secondary type visible in Single mode');
    doubling.click();await frames();
    if(!parameter('Doubling').textContent.includes('Double')||!parameter('Type2'))throw new Error('Double boolean/secondary type missing');
    doubling.click();await frames();
    if(parameter('Type2')||!parameter('Doubling').textContent.includes('Single'))throw new Error('Single mode not restored');
    document.querySelector('.block-settings').scrollIntoView({block:'start'});await frames();
    return {typeChangedTo:parameter('Type').querySelector('select').value,doublingSingleDoubleSingle:true,conditionalSecondaryType:true};
  `);
  await writeFile(join(outputDirectory,'choice-ui-controls.png'),(await window.webContents.capturePage()).toPNG());
  report.staleReview=await evaluate(`
    await openReview();
    const review=document.querySelector('.generation-review');
    if(!review.textContent.includes('modifié après la génération'))throw new Error('Missing stale trace notice');
    if(!review.textContent.includes(fixture.reason)||!review.textContent.includes(fixture.type))throw new Error('Original trace was changed by editing');
    return {matchesCurrentRig:false,originalReasonPreserved:true,originalModelPreserved:true};
  `);
  await writeFile(join(outputDirectory,'choice-ui-trace-stale.png'),(await window.webContents.capturePage()).toPNG());
  report.required=await evaluate(`
    await closeReview();
    document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
    await wait(()=>!document.querySelector('.save-indicator.dirty'),'save isolated edit');
    const saved=(await window.rigStudio.call('bootstrap')).rigs.find(rig=>rig.id===fixture.rigId);
    if(saved.blocks[0].settings.Type!==fixture.alternative||saved.blocks[0].settings.Doubling!==false)throw new Error('Edited controls not persisted');
    await openRig(fixture.missingRigId);
    const control=parameter('Type');
    if(!control?.classList.contains('required-model')||control.querySelector('select')?.value!==''||!control.textContent.includes('Choisir un modèle'))throw new Error('Missing model not visibly required');
    document.querySelector('.block-settings').scrollIntoView({block:'start'});await frames();
    return {missingModelVisible:true,noImplicitDefault:true,editedControlsPersisted:true,modalsClosed:!document.querySelector('.modal')};
  `);
  await writeFile(join(outputDirectory,'choice-ui-required.png'),(await window.webContents.capturePage()).toPNG());
  // Restore the synthetic fixture; the immutable trace should match again after an explicit edit back.
  report.restored=await evaluate(`
    await openRig(fixture.rigId);change(parameter('Type').querySelector('select'),fixture.type);await frames();
    document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
    await wait(()=>!document.querySelector('.save-indicator.dirty'),'restore fixture');
    await openReview();
    if(document.querySelector('.generation-review').textContent.includes('modifié après la génération'))throw new Error('Restored trace mismatch');
    await closeReview();
    document.querySelector('.block-settings').scrollIntoView({block:'start'});await frames();
    return true;
  `);
  await writeFile(join(outputDirectory,'choice-ui-smoke.json'),JSON.stringify(report,null,2));
}
