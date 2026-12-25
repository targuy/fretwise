/** Isolated renderer integration test. IPC is simulated; REAPER/audio are never started. */
import { AI_PROVIDER_IDS } from '../src/ai-providers.js';
import assert from 'node:assert/strict';
import { app, BrowserWindow, ipcMain } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { REFERENCE_CATALOG } from '../src/catalog';
import { newRig, type Bootstrap, type Rig } from '../src/domain';
import { tonePresetEquipment } from './tone-native';
import type { ReaperSnapshot, ReaperStatus, ReaperUserCommand } from '../src/reaper-domain';

const output = resolve(process.env.RIGSTUDIO_REAPER_UI_SMOKE_DIR ?? '');
const within = relative(resolve('artifacts'), output);
assert.ok(process.env.RIGSTUDIO_REAPER_UI_SMOKE_DIR && within && within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within));
app.setPath('userData', join(output, 'user-data'));
const toneRig: Rig = { ...newRig(), id: 'qa-native-tone', name: 'Native Tone QA', revision: 1,
  toneNative: { profile: 'tone3000-preset-v1', sha256: 'a'.repeat(64), byteLength: 500, fileName: 'QA.t3kpreset' },
  blocks: [{ id: 'qa-nam', equipmentId: 'tone3000:nam', name: 'NAM QA', enabled: true, settings: { outputGain: -3 } }] };
const bootstrap: Bootstrap = { rigs: [], resources: [], equipment: [...REFERENCE_CATALOG, ...tonePresetEquipment()], capabilities: [],
  ai: { provider: 'manual', configured: false }, headrushConnection: { host: '', allowWrite: false, revision: 0 },
  settings: { language: 'fr', revision: 0, ownedDevices: ['headrush', 'valeton', 'tone3000'], ai: { provider: 'manual', openaiModel: 'test', anthropicModel: 'test', webSearch: false } },
  aiCredentials: Object.fromEntries(AI_PROVIDER_IDS.map(id => [id, { configured: false, source: 'none' }])) as unknown as Bootstrap['aiCredentials'] };
let snapshot: ReaperSnapshot = { protocol: 1, version: 'QA simulated host', projectId: 'qa-one', name: 'PC Studio QA',
  projectPath: join(output, 'qa-one.rpp'), trackGuid: '{QA-TRACK}', dirty: false, monitoring: false, input: -1,
  audioInputs: ['QA Guitar Hi-Z'], midiInputs: [{ id: 2, name: 'QA MIDI Footswitch' }], scenes: [], warnings: [],
  effects: ['VST3: TONE3000', 'VST: ReaDelay (Cockos)', 'VST: ReaVerbate (Cockos)'].map((name, index) => ({
    guid: `{FX-${index}}`, ident: `qa-plugin-${index}`, name, enabled: true, offline: false,
    parameters: [{ ident: 'gain', index: 0, name: index === 0 ? 'Input Gain' : 'Mix', value: 0.5, formatted: index === 0 ? '0.0 dB' : '50 %' }] })) };
const starterEffects = structuredClone(snapshot.effects);
const commands: string[] = [], captures: string[] = [];
let saveCount = 0, openCount = 0, toneCreateCount = 0, toneImportCount = 0, cancelToneImport = true, failSave = false, failToneLoad = false, hostConnected = false;
const rigs = [{ id: 'qa-one', name: 'PC Studio QA', path: snapshot.projectPath, savedAt: new Date().toISOString() },
  { id: 'qa-two', name: 'PC Clean QA', path: join(output, 'qa-two.rpp'), savedAt: new Date().toISOString() }];
const status = (): ReaperStatus => ({ installed: true, connected: hostConnected, executable: 'SIMULATED', bridgePath: join(output, 'RigStudio.lua'), detail: '', snapshot: hostConnected ? structuredClone(snapshot) : undefined, rigs });
async function dispatch(action: string, payload: unknown): Promise<unknown> {
  if (action === 'bootstrap') return bootstrap;
  if (action === 'reaperStatus') return status();
  await new Promise(resolveDelay => setTimeout(resolveDelay, 70));
  if (action === 'reaperLaunch') { hostConnected = true; return status(); }
  if (action === 'reaperCatalog') return [{ name: 'VST: ReaEQ (Cockos)', ident: 'qa-eq' }];
  if (action === 'importTonePreset') { toneImportCount++; if (cancelToneImport) return null; bootstrap.rigs = [toneRig]; return structuredClone(toneRig); }
  if (action === 'reaperCreateFromToneRig') {
    if (failToneLoad) throw new Error('QA_TONE_LOAD_FAILED');
    const request = (payload as { rig: Rig }).rig;
    assert.equal(snapshot.dirty, false, 'The PC project must be saved before loading a TONE3000 source.');
    assert.equal(request.id, toneRig.id);
    assert.equal(request.blocks[0].settings.outputGain, toneCreateCount === 0 ? -3 : -6);
    assert.deepEqual(request.toneNative, toneRig.toneNative);
    toneCreateCount++;
    snapshot = { ...snapshot, projectId: `qa-tone-${toneCreateCount}`, name: request.name, dirty: true, monitoring: false, input: -1, scenes: [], effects: structuredClone(starterEffects) };
    return structuredClone(snapshot);
  }
  if (action === 'reaperSave') {
    if (failSave) throw new Error('QA_SAVE_FAILED');
    saveCount++; snapshot.dirty = false; return status();
  }
  if (action === 'reaperOpen') {
    assert.equal(snapshot.dirty, false, 'Unsaved native state must be saved before open.');
    assert.equal((payload as { id: string }).id, 'qa-two'); openCount++;
    snapshot = { ...snapshot, projectId: 'qa-two', name: 'PC Clean QA', projectPath: rigs[1].path };
    return status();
  }
  if (action === 'reaperCreate') {
    const request = payload as { name: string; starter: boolean };
    assert.equal(request.name, 'Starter QA'); assert.equal(request.starter, true);
    snapshot = { ...snapshot, projectId: 'qa-new', name: request.name, dirty: true, monitoring: false, input: -1, scenes: [], effects: structuredClone(starterEffects) };
    return structuredClone(snapshot);
  }
  assert.equal(action, 'reaperCommand', `Unexpected IPC action ${action}`);
  const command = payload as ReaperUserCommand; commands.push(command.action);
  switch (command.action) {
    case 'setParam': {
      const parameter = snapshot.effects.find(effect => effect.guid === command.payload.guid)!.parameters.find(item => item.ident === command.payload.ident)!;
      parameter.value = command.payload.value; parameter.formatted = `${(command.payload.value * 10).toFixed(1)} dB`; break;
    }
    case 'setEnabled': snapshot.effects.find(effect => effect.guid === command.payload.guid)!.enabled = command.payload.enabled; break;
    case 'moveFx': {
      const from = snapshot.effects.findIndex(effect => effect.guid === command.payload.guid);
      const [effect] = snapshot.effects.splice(from, 1); snapshot.effects.splice(from + command.payload.delta, 0, effect); break;
    }
    case 'addFx': assert.equal(command.payload.ident, 'qa-eq'); snapshot.effects.push({ guid: '{FX-EQ}', ident: 'qa-eq', name: 'VST: ReaEQ (Cockos)', enabled: true, offline: false, parameters: [] }); break;
    case 'removeFx': snapshot.effects = snapshot.effects.filter(effect => effect.guid !== command.payload.guid); break;
    case 'captureScene': {
      snapshot.scenes = [...snapshot.scenes.filter(scene => scene.id !== command.payload.id), { ...command.payload, fx: snapshot.effects.map(effect => ({ guid: effect.guid, enabled: effect.enabled, parameters: effect.parameters.map(parameter => ({ ident: parameter.ident, value: parameter.value })) })) }];
      captures.push(command.payload.name); break;
    }
    case 'updateScene': snapshot.scenes = snapshot.scenes.map(scene => scene.id === command.payload.id ? { ...scene, ...command.payload } : scene); break;
    case 'recallScene': snapshot.activeSceneId = command.payload.id; break;
    case 'deleteScene': snapshot.scenes = snapshot.scenes.filter(scene => scene.id !== command.payload.id); break;
    case 'showFx': throw new Error('QA_PLUGIN_EDITOR_FAILED');
    case 'setMonitoring': assert.equal(command.payload.input, 0); snapshot.input = command.payload.input; snapshot.monitoring = command.payload.enabled; break;
    default: assert.fail('Unexpected command');
  }
  snapshot.dirty = true; return structuredClone(snapshot);
}

async function main() {
  await mkdir(output, { recursive: true }); await app.whenReady();
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: {
    preload: join(output, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  const consoleErrors: string[] = [];
  window.webContents.on('console-message', event => { if (event.level === 'error') consoleErrors.push(event.message); });
  window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  ipcMain.handle('rigstudio', (_event, action: string, payload: unknown) => dispatch(action, payload));
  await window.loadFile(resolve('dist/index.html'));
  const evaluate = <T>(body: string): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
    const wait=async(fn,label)=>{for(let n=0;n<250;n++){if(await fn())return;await pause();}throw new Error('REAPER UI smoke: '+label);};
    const q=(selector)=>document.querySelector(selector);
    const ready=()=>wait(()=>q('.app-controls')&&!q('.app-controls').disabled,'app ready');
    const button=(text,root=document)=>Array.from(root.querySelectorAll('button')).find(item=>item.textContent.trim()===text||item.textContent.trim()==='＋'+text);
    const click=async(text,root=document)=>{await ready();const target=button(text,root);if(!target||target.disabled)throw new Error('Missing/enabled button '+text);target.click();await pause();};
    const change=(element,value)=>{if(!element)throw new Error('Missing input');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const dialog=()=>q('.reaper-dialog');
    const painted=()=>Promise.race([new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,200)))),new Promise(resolve=>setTimeout(resolve,350))]);
    ${body}
  })()`);
  await evaluate(`
    await ready();
    if(q('nav button[data-view="reaper"]'))throw new Error('Standalone REAPER navigation still present');
    if(!q('nav button[data-view="devices"]')?.textContent.includes('Matériel & Logiciel'))throw new Error('Unified navigation missing');
    q('.new-rig').click();await wait(()=>q('[data-create-rig="reaper"]'),'creation choices');
    for(const target of ['reference','reaper','tone3000'])if(!q('[data-create-rig="'+target+'"]'))throw new Error('Missing creation target '+target);
    const priorRigName=q('#rig-name').value;
    q('[data-create-rig="tone3000"]').click();await pause();await ready();
    if(q('#rig-name').value!==priorRigName)throw new Error('Cancelled TONE3000 source selection replaced current rig');
    q('.new-rig').click();await wait(()=>q('[data-create-rig="reaper"]'),'REAPER creation choice');q('[data-create-rig="reaper"]').click();await pause();
    q('nav button[data-view="devices"]').click();await pause();q('[data-device-connection="reaper"]').click();await pause();
    await wait(()=>button('Lancer REAPER')&&!button('Lancer REAPER').disabled,'host detection');
    if(q('.reaper-advanced').open)throw new Error('Manual connection must start collapsed');await click('Lancer REAPER');await ready();
    q('nav button[data-view="rigs"]').click();await pause();q('[data-rig-workspace="reaper"]').click();
    await wait(()=>q('[data-reaper-workspace] .block-card'),'PC chain');await wait(()=>Array.from(q('[data-reaper-workspace]').querySelectorAll('img')).every(img=>img.complete&&img.naturalWidth>0),'bundled art');
  `);
  assert.equal(toneImportCount, 1, 'TONE3000 creation must use the native source import workflow.');
  cancelToneImport = false;
  await evaluate(`
    const form=q('.reaper-library-layout form');change(form.querySelector('input'),'Unfinished PC draft');await pause();
    q('nav button[data-view="devices"]').click();await pause();q('[data-device-connection="reaper"]').click();await pause();
    if(!q('.reaper-connection')?.checkVisibility())throw new Error('REAPER connection not reachable in unified page');
    if(q('.reaper-library-layout')?.checkVisibility())throw new Error('PC editing duplicated in equipment page');
    q('nav button[data-view="rigs"]').click();await pause();q('[data-rig-workspace="reaper"]').click();await pause();
    if(q('.reaper-library-layout form input').value!=='Unfinished PC draft')throw new Error('REAPER draft lost across equipment navigation');
    if(q('.reaper-connection')?.checkVisibility())throw new Error('Full connection duplicated in rigs workflow');
  `);
  assert.equal(saveCount, 0, 'Browsing equipment must not save or switch projects.');
  assert.equal(openCount, 0, 'Browsing equipment must not reopen native projects.');
  assert.deepEqual(commands, [], 'Browsing equipment must not mutate the REAPER chain.');
  const overview = await evaluate<{ width: number; height: number; chainTop: number; cardBottom: number }>(`await painted();const card=q('[data-reaper-workspace] .block-card').getBoundingClientRect();return {width:innerWidth,height:innerHeight,chainTop:card.top,cardBottom:card.bottom};`);
  assert.ok(overview.cardBottom <= overview.height, `Chain cards must be visible at 1440x900: ${JSON.stringify(overview)}`);
  await writeFile(join(output, 'overview-1440x900.png'), (await window.webContents.capturePage()).toPNG());
  assert.equal(snapshot.monitoring, false);
  await evaluate(`if(!q('.reaper-input input[type=checkbox]').disabled)throw new Error('Select audio input before monitoring');change(q('.reaper-input select'),0);await pause();await ready();`);
  assert.equal(snapshot.monitoring, false); assert.equal(snapshot.input, 0);
  await evaluate(`q('.reaper-input input[type=checkbox]').click();await pause();await ready();`);
  assert.equal(snapshot.monitoring, true);
  await evaluate(`q('.reaper-input input[type=checkbox]').click();await pause();await ready();`);
  assert.equal(snapshot.monitoring, false);
  await evaluate(`const range=q('.reaper-parameters input[type=range]');range.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));change(range,0.75);range.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));await wait(()=>q('.reaper-parameters output')?.textContent==='7.5 dB','real formatted parameter');`);
  assert.equal(snapshot.effects[0].parameters[0].value, 0.75);
  await evaluate(`await ready();const range=q('.reaper-parameters input[type=range]');range.focus();if(document.activeElement!==range)throw new Error('Slider focus failed');range.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));change(range,0.66);`);
  snapshot.effects[0].parameters[0].value = 0.11; snapshot.effects[0].parameters[0].formatted = '1.1 dB';
  // A hidden BrowserWindow has no native window focus: explicitly deliver the focusout event.
  await evaluate(`await wait(()=>q('.reaper-parameters output')?.textContent==='1.1 dB','external poll during drag');const range=q('.reaper-parameters input[type=range]');if(Number(range.value)!==0.66)throw new Error('Poll overwrote slider draft');if(document.activeElement!==range)throw new Error('Slider lost focus during poll');range.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));range.blur();await wait(()=>q('.reaper-parameters output')?.textContent==='6.6 dB','blur commits preserved draft');`);
  assert.equal(snapshot.effects[0].parameters[0].value, 0.66);
  assert.equal(commands.filter(command => command === 'setParam').length, 2, 'Blur and disabling must not duplicate a slider command.');
  await evaluate(`const checkbox=q('.reaper-section-heading input[type=checkbox]');checkbox.click();await wait(()=>q('.block-card.bypassed'),'bypass');await ready();q('.chain-move-controls button[aria-label^="Déplacer après"]').click();await pause();await ready();`);
  assert.equal(snapshot.effects[1].name, 'VST3: TONE3000');
  await evaluate(`await click('Ajouter un effet');await wait(()=>dialog(),'catalog');change(dialog().querySelector('input'),'reaeq');await click('VST: ReaEQ (Cockos)qa-eq＋',dialog());await wait(()=>q('.signal-chain').textContent.includes('ReaEQ'),'added plugin');await click('Retirer le plugin');await wait(()=>dialog(),'remove confirmation');await click('Retirer le plugin',dialog());await wait(()=>!dialog(),'plugin removed');`);
  assert.equal(snapshot.effects.length, 3);
  await evaluate(`await click('Capturer une scène');await wait(()=>dialog(),'scene editor');if(dialog().querySelector('input').maxLength!==80)throw new Error('Scene name limit');change(dialog().querySelector('input'),'Lead QA');change(dialog().querySelector('select'),'pc');await pause();const numbers=dialog().querySelectorAll('input[type=number]');change(numbers[0],2);change(numbers[1],7);change(dialog().querySelectorAll('select')[1],2);await click('Enregistrer la scène',dialog());await wait(()=>!dialog(),'captured scene');`);
  assert.deepEqual(snapshot.scenes[0].midi, { type: 'pc', channel: 2, number: 7, device: 2 });
  await evaluate(`await click('Nom et MIDI');await wait(()=>dialog(),'MIDI editor');change(dialog().querySelector('input'),'Lead CC');change(dialog().querySelector('select'),'cc');await click('Enregistrer la scène',dialog());await wait(()=>!dialog(),'updated scene');q('.reaper-scene-recall').click();await wait(()=>q('.reaper-scene-recall').getAttribute('aria-pressed')==='true','scene recall');`);
  assert.equal(snapshot.scenes[0].midi?.type, 'cc');
  snapshot.activeSceneId = undefined; snapshot.lastMidi = { type: 'cc', channel: 2, number: 7, value: 127, device: 2 };
  snapshot.effects[0].parameters[0].value = 0.22; snapshot.effects[0].parameters[0].formatted = '22 %';
  await evaluate(`await wait(()=>q('.reaper-midi-status')?.textContent.includes('127'),'MIDI poll');await wait(()=>q('.reaper-scene-recall').getAttribute('aria-pressed')==='false','external scene status');`);
  await evaluate(`await click('Recapturer');await wait(()=>dialog(),'recapture confirmation');await click('Recapturer',dialog());await wait(()=>!dialog(),'recaptured');await click('Ouvrir le plugin');await wait(()=>q('[role=alert]')?.textContent.includes('QA_PLUGIN_EDITOR_FAILED'),'backend error shown');`);
  assert.equal(captures.length, 2);
  failSave = true;
  await evaluate(`const other=Array.from(q('.reaper-rigs').querySelectorAll('button')).find(item=>item.textContent.includes('PC Clean QA'));other.click();await wait(()=>dialog(),'dirty guard');await click('Enregistrer et continuer',dialog());await wait(()=>dialog()?.querySelector('[role=alert]')?.textContent.includes('QA_SAVE_FAILED'),'save error inside dialog');`);
  assert.equal(openCount, 0);
  failSave = false;
  await evaluate(`await click('Enregistrer et continuer',dialog());await wait(()=>!dialog(),'save and open');await wait(()=>q('.reaper-session h2')?.textContent==='PC Clean QA','second project');`);
  assert.equal(saveCount, 1); assert.equal(openCount, 1); assert.equal(snapshot.monitoring, false);
  await evaluate(`q('[data-reaper-workspace]').scrollIntoView();await painted();`);
  await writeFile(join(output, 'workspace.png'), (await window.webContents.capturePage()).toPNG());
  await evaluate(`q('.reaper-scenes').scrollIntoView({block:'center'});await painted();`);
  await writeFile(join(output, 'scenes.png'), (await window.webContents.capturePage()).toPNG());
  await evaluate(`const form=q('.reaper-library-layout form');change(form.querySelector('input'),'Starter QA');await click('Créer le rig PC');await wait(()=>q('.reaper-session h2')?.textContent==='Starter QA','new starter rig');`);
  assert.equal(snapshot.monitoring, false); assert.equal(snapshot.projectId, 'qa-new');
  await evaluate(`await ready();q('.reaper-library-layout button[aria-label="Importer un preset .t3kpreset"]').click();await wait(()=>q('.reaper-tone-source select')?.value==='qa-native-tone','imported native source staged');`);
  failToneLoad = true;
  await evaluate(`await click('Créer avec ce preset');await wait(()=>dialog(),'dirty guard before native source');await click('Enregistrer et continuer',dialog());await wait(()=>dialog()?.textContent.includes('QA_TONE_LOAD_FAILED'),'native load failure visible');`);
  assert.equal(toneCreateCount, 0); assert.equal(snapshot.projectId, 'qa-new');
  failToneLoad = false;
  await evaluate(`await click('Enregistrer et continuer',dialog());await wait(()=>!dialog(),'native source created');await wait(()=>q('.reaper-session h2')?.textContent==='Native Tone QA','native source project visible');`);
  assert.equal(toneCreateCount, 1); assert.equal(snapshot.monitoring, false);
  await evaluate(`await ready();q('.rig-list-item').click();await wait(()=>q('.parameter-grid input[type=number]'),'native editor');change(q('.parameter-grid input[type=number]'),-6);await pause();await click('Jouer dans REAPER');await wait(()=>q('.reaper-tone-source select')?.value==='qa-native-tone','edited native draft staged');await click('Créer avec ce preset');await wait(()=>dialog(),'dirty guard before draft handoff');await click('Enregistrer et continuer',dialog());await wait(()=>!dialog(),'edited native draft created');await ready();q('[data-reaper-workspace]').scrollIntoView();await painted();`);
  assert.equal(toneCreateCount, 2); assert.equal(snapshot.monitoring, false);
  assert.equal(toneRig.blocks[0].settings.outputGain, -3, 'The saved source is not overwritten by handing off an editor draft.');
  const toneOverview = await evaluate<{ height: number; cardBottom: number }>(`window.scrollTo(0,0);await painted();return {height:innerHeight,cardBottom:q('[data-reaper-workspace] .block-card').getBoundingClientRect().bottom};`);
  assert.ok(toneOverview.cardBottom <= toneOverview.height, `Chain stays visible with a TONE3000 source library: ${JSON.stringify(toneOverview)}`);
  await writeFile(join(output, 'tone-handoff.png'), (await window.webContents.capturePage()).toPNG());
  await evaluate(`q('nav button[data-view="devices"]').click();await pause();q('[data-device-connection="reaper"]').click();await pause();await click('Mes rigs',q('[data-reaper-workspace]'));await wait(()=>q('nav button[data-view="rigs"]').classList.contains('active')&&q('[data-reaper-workspace]').checkVisibility(),'PC entry from equipment');`);
  await evaluate(`q('nav button[data-view="devices"]').click();await pause();q('[data-device-panel="headrush"]').click();await pause();window.scrollTo(0,0);q('.hardware-overview').scrollIntoView({block:'start'});await painted();if(q('.hardware-overview').querySelectorAll('[data-hardware-card]').length!==4)throw new Error('Four destination panels missing');`);
  await writeFile(join(output, 'hardware-1440x900.png'), (await window.webContents.capturePage()).toPNG());
  window.setSize(600, 900);
  const narrow = await evaluate<{ width: number; scrollWidth: number }>(`await painted();return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth};`);
  assert.ok(narrow.scrollWidth <= narrow.width, `Unified page must not overflow horizontally: ${JSON.stringify(narrow)}`);
  await writeFile(join(output, 'hardware-600x900.png'), (await window.webContents.capturePage()).toPNG());
  const report = { ok: true, mode: 'simulated IPC; real renderer and preload', realReaperStarted: false, hardwareUsed: false,
    screenshot: join(output, 'workspace.png'), overview, toneOverview, commands, saveCount, openCount, toneCreateCount, captures, consoleErrors,
    unifiedNavigation: true, creationChoices: ['reference', 'reaper', 'tone3000'], navigationPreservesDraft: true,
    cancelledToneImportPreservesRig: true, toneImportCount, hardwarePanels: 4, narrow };
  assert.deepEqual(consoleErrors, []);
  await writeFile(join(output, 'reaper-ui-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report)); window.destroy(); app.quit();
}
main().catch(async error => { console.error(error); await writeFile(join(output, 'failure.txt'), JSON.stringify({ error: String(error), commands, snapshot }, null, 2)).catch(() => {}); app.exit(1); });
