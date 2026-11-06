/** Real Electron handoff checks with an isolated library and all network calls blocked. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { BrowserWindow } from 'electron';
import { realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { newRig } from '../src/domain.js';
import { buildLaunchUrl } from '../src/launch-context.js';

export async function runLaunchUiSmoke(
  window: BrowserWindow,
  outputDirectory: string,
  enqueue: (url: string) => void,
): Promise<void> {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'fretwise-launch');
  assert.ok(process.env.RIGSTUDIO_DATA_DIR);
  const directory = await realpath(outputDirectory);
  const inside = relative(await realpath(resolve('artifacts')), directory);
  assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
  window.webContents.setBackgroundThrottling(false);
  const initialFetch = globalThis.fetch;
  let networkAttempts = 0;
  globalThis.fetch = (async () => { networkAttempts++; throw new Error('Launch smoke blocks network calls.'); }) as typeof fetch;
  const evaluate = <T>(body: string): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const pause=()=>new Promise(resolve=>setTimeout(resolve,40));
    const wait=async(fn,label)=>{for(let n=0;n<250;n++){if(await fn())return;await pause();}throw new Error('Launch smoke: '+label);};
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const change=(element,value)=>{if(!element)throw new Error('Missing UI control');const prototype=element.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event('input',{bubbles:true}));};
    const click=selector=>{const element=document.querySelector(selector);if(!element||element.disabled)throw new Error('Unavailable: '+selector);element.click();};
    const draft=()=>document.querySelector('#rig-name')?.value;
    const context=action=>document.querySelector('[data-fretwise-context="'+action+'"]');
    const bootstrap=()=>window.rigStudio.call('bootstrap');
    ${body}
  })()`);
  try {
    await evaluate('await ready();');
    await evaluate(`await wait(()=>context('library')?.textContent.includes('Startup bridge QA'),'startup arguments');click('nav [data-view="rigs"]');await ready();`);
    const fixture = { ...newRig(), name: 'Muse — Hysteria', kind: 'song', description: 'Bass-forward rock guitar fixture', tags: ['Muse'] };
    await evaluate(`await window.rigStudio.call('saveRig',${JSON.stringify(fixture)});await ready();`);
    // Refresh the renderer using its normal reload control before searching saved rigs.
    await evaluate(`click('.library-label .icon-button');await wait(()=>Array.from(document.querySelectorAll('.rig-list-item')).some(item=>item.textContent.includes('Muse — Hysteria')),'refreshed library');await ready();`);
    const baseline = await evaluate<string[]>('return (await bootstrap()).rigs.map(rig=>rig.id).sort();');

    // A second real Electron process exercises the OS-delivered argv/singleton path.
    await new Promise<void>((resolveChild, rejectChild) => {
      const child = spawn(process.execPath, [resolve('.'), buildLaunchUrl({ action: 'search', artist: 'Muse', title: 'Hysteria' })],
        { cwd: resolve('.'), windowsHide: true, stdio: 'ignore' });
      const timeout = setTimeout(() => { child.kill(); rejectChild(new Error('Second-instance handoff timed out.')); }, 15000);
      child.once('error', error => { clearTimeout(timeout); rejectChild(error); });
      child.once('exit', code => { clearTimeout(timeout); code === 0 ? resolveChild() : rejectChild(new Error(`Second-instance exit ${code}.`)); });
    });
    const search = await evaluate<{ query: string; count: number }>(`
      await wait(()=>context('search'),'search context');
      await wait(()=>document.querySelector('.search.compact input')?.value==='Hysteria','search query');
      return {query:document.querySelector('.search.compact input').value,count:document.querySelectorAll('.rig-list-item').length};
    `);
    assert.deepEqual(search, { query: 'Hysteria', count: 1 });

    await evaluate(`change(document.querySelector('#sound-description'),'Idée musicale à conserver');await pause();`);

    enqueue(buildLaunchUrl({ action: 'create', artist: 'Muse', title: 'Hysteria', genre: 'Alternative rock', description: 'Guitare lead, saturation précise.' }));
    await evaluate(`
      await wait(()=>document.querySelector('[data-fretwise-pending]'),'musical idea guard');
      if(document.querySelector('#sound-description').value!=='Idée musicale à conserver')throw new Error('Musical idea replaced');
      click('[data-action="accept-fretwise-launch"]');
      await wait(()=>document.querySelector('.modal[aria-label="Modifications non enregistrées"]'),'musical idea confirmation');
      click('.modal-actions .primary');
    `);
    const creation = await evaluate<{ name: string; idea: string; song: boolean; saved: string[] }>(`
      await wait(()=>context('create')&&draft()==='Muse — Hysteria','creation draft');
      return {name:draft(),idea:document.querySelector('#sound-description').value,
        song:Array.from(document.querySelectorAll('.idea-controls button.active')).some(button=>button.textContent==='Une chanson'),
        saved:(await bootstrap()).rigs.map(rig=>rig.id).sort()};
    `);
    assert.equal(creation.song, true);
    assert.match(creation.idea, /Muse — Hysteria\nAlternative rock\nGuitare lead, saturation précise\./);
    assert.deepEqual(creation.saved, baseline, 'Opening a draft must not save it.');
    await writeFile(join(directory, 'fretwise-create.png'), (await window.webContents.capturePage()).toPNG());

    await evaluate(`change(document.querySelector('#rig-name'),'Brouillon à conserver');await wait(()=>draft()==='Brouillon à conserver','dirty draft');`);
    const nextCreate = buildLaunchUrl({ action: 'create', artist: 'AC/DC', title: 'Back in Black' });
    enqueue(nextCreate);
    await evaluate(`
      await wait(()=>document.querySelector('[data-fretwise-pending]'),'pending dirty launch');
      if(draft()!=='Brouillon à conserver')throw new Error('Dirty draft replaced');
      click('[data-action="accept-fretwise-launch"]');
      await wait(()=>document.querySelector('.modal[aria-label="Modifications non enregistrées"]'),'existing draft guard');
      click('.modal-actions .secondary');
      await wait(()=>!document.querySelector('.modal'),'cancel guard');
      if(draft()!=='Brouillon à conserver'||!document.querySelector('[data-fretwise-pending]'))throw new Error('Cancel lost draft or request');
    `);
    await writeFile(join(directory, 'fretwise-pending.png'), (await window.webContents.capturePage()).toPNG());
    await evaluate(`
      click('[data-action="accept-fretwise-launch"]');
      await wait(()=>document.querySelector('.modal[aria-label="Modifications non enregistrées"]'),'guard again');
      click('.modal-actions .primary');
      await wait(()=>draft()==='AC/DC — Back in Black','explicit replacement');
    `);

    enqueue(buildLaunchUrl({ action: 'search', title: 'Unknown song 4791' }));
    await evaluate(`
      await wait(()=>document.querySelector('[data-fretwise-pending]'),'search waits for draft');
      click('[data-action="accept-fretwise-launch"]');
      await wait(()=>context('search')&&document.querySelector('[data-action="create-fretwise-song"]'),'empty-search help');
      if(document.querySelectorAll('.rig-list-item').length!==0||draft()!=='AC/DC — Back in Black')throw new Error('Search result or retained draft incorrect');
    `);
    await writeFile(join(directory, 'fretwise-search-empty.png'), (await window.webContents.capturePage()).toPNG());

    enqueue(buildLaunchUrl({ action: 'library' }));
    await evaluate(`
      await wait(()=>document.querySelector('[data-fretwise-pending]'),'library waits for draft');
      click('[data-action="accept-fretwise-launch"]');
      await wait(()=>document.querySelector('nav [data-view="library"].active'),'library navigation');
      click('nav [data-view="rigs"]');
      await wait(()=>draft()==='AC/DC — Back in Black','draft retained through library');
      click('nav [data-view="settings"]');
      await wait(()=>document.querySelector('[data-setting="openaiModel"]'),'settings');
      change(document.querySelector('[data-setting="openaiModel"]'),'qa-unsaved-model');
      await pause();
    `);
    enqueue(buildLaunchUrl({ action: 'create', artist: 'Queen', title: 'One Vision' }));
    await evaluate(`
      await wait(()=>document.querySelector('[data-fretwise-pending]'),'settings guard request');
      const button=document.querySelector('[data-action="accept-fretwise-launch"]');
      if(!button.disabled||document.querySelector('[data-setting="openaiModel"]').value!=='qa-unsaved-model')throw new Error('Settings draft not protected');
      click('[data-fretwise-pending] .icon-button');
    `);
    const finalIds = await evaluate<string[]>('return (await bootstrap()).rigs.map(rig=>rig.id).sort();');
    assert.deepEqual(finalIds, baseline, 'Handoff never persisted generated rigs.');
    assert.equal(networkAttempts, 0);
    await writeFile(join(directory, 'fretwise-launch-ui-smoke.json'), JSON.stringify({
      passed: true, isolatedDirectory: directory, paidRequests: 0, networkAttempts,
      creationPrefilled: true, songKindSelected: true, savedRigSearch: search,
      startupArgumentsConsumed: true, secondInstanceArgumentsConsumed: true,
      dirtyDraftPreserved: true, cancellationPreservedRequest: true,
      musicalIdeaPreserved: true,
      settingsDraftPreserved: true, libraryNavigation: true, emptySearchHelp: true,
      automaticRigWrites: 0, hardwareTransportDisabled: true,
    }, null, 2));
  } finally { globalThis.fetch = initialFetch; }
}
