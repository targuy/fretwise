/** Isolated Electron workflow evidence. No personal database, API request or device transport. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { decodeValetonPrst, localDeviceEquipment, valetonGenerationEquipment } from './devices.js';
import { headrushEquipment } from './headrush.js';
import { loadValetonReferences } from './valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, newRig, type Equipment, type Rig, type ToneResource } from '../src/domain.js';
import { nativeBlockName, visibleBlockParameters } from '../src/adaptation-view.js';
import { translateMessage } from '../src/i18n.js';
import { equipmentResourceKind } from '../src/resource-policy.js';
import { adaptationDraft } from '../src/rig-workflow.js';
import { headrushArtKey } from '../src/headrush-art.js';
import { catalogueEntries } from '../src/headrush-catalogue.js';
import valetonArtCatalog from '../src/valeton-art-catalog.json';
import { GENERIC_ART_CHOICES, GENERIC_ART_KEYS, genericArtKey } from '../src/generic-art.js';

interface Fixture { source: Rig; rigs: Rig[]; resources: ToneResource[]; origin: string }

async function loadFixture(): Promise<Fixture> {
  const directory = process.env.RIGSTUDIO_WORKBENCH_FIXTURES;
  if (directory) {
    const report = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8')) as {
      success: boolean; stages: { target: string; variant: string; success: boolean;
        selected: { id: string; name: string; role: ToneResource['role']; binding: ToneResource['bindings'][number] }[] }[];
    };
    assert.equal(report.success, true, 'Live campaign must contain four accepted variants.');
    const source = JSON.parse(await readFile(join(directory, 'musical-design.json'), 'utf8')) as Rig;
    const rigs: Rig[] = [], resourceMap = new Map<string, ToneResource>();
    for (const target of ['headrush', 'valeton']) for (const variant of ['internal', 'nam']) {
      const stage = report.stages.find(item => item.target === target && item.variant === variant);
      assert.equal(stage?.success, true);
      const rig = JSON.parse(await readFile(join(directory, `${target}-${variant}.rig.json`), 'utf8')) as Rig;
      rigs.push(rig);
      for (const selected of stage!.selected) {
        const block = rig.blocks.find(item => item.resourceId === selected.id);
        assert.ok(block);
        const kind = equipmentResourceKind({ id: block.equipmentId });
        assert.ok(kind);
        const resource = resourceMap.get(selected.id) ?? { id: selected.id, name: selected.name, kind,
          role: selected.role, aiEnabled: true, description: 'Copie isolée des métadonnées de la campagne. Aucun fichier audio copié.',
          url: '', metadata: { source: 'isolated-ui-campaign-copy' }, retrievedAt: new Date().toISOString(), bindings: [] };
        if (!resource.bindings.some(binding => JSON.stringify(binding) === JSON.stringify(selected.binding))) resource.bindings.push(selected.binding);
        resourceMap.set(resource.id, resource);
      }
    }
    return { source, rigs, resources: [...resourceMap.values()], origin: resolve(directory) };
  }
  const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const source: Rig = { ...newRig(), name: 'Back in Black QA', kind: 'song', description: 'Fixture isolée de quatre adaptations ; pas de validation sonore.',
    blocks: ['ehx-big-muff', 'boss-ge7', 'marshall-jcm800', 'marshall-1960a'].map(id => makeBlock(REFERENCE_CATALOG.find(model => model.id === id)!)) };
  const resource: ToneResource = { id: 'qa:workbench:jcm800', name: 'QA JCM800 + V30', kind: 'nam', role: 'amp_cab', aiEnabled: true,
    description: 'Capture synthétique déclarée pour le test UI uniquement.', url: '', metadata: { source: 'synthetic-ui-fixture' },
    retrievedAt: new Date().toISOString(), bindings: [{ target: 'headrush', fileName: 'Neural Amp Modeler/User/QA JCM800.nam', confirmed: true },
      { target: 'valeton', slot: 8, confirmed: true }] };
  const hr = headrushEquipment(), gp = valetonGenerationEquipment(pack.template, pack.donors), rigs: Rig[] = [];
  const block = (catalogue: Equipment[], id: string) => makeBlock(catalogue.find(model => model.id === id)!);
  for (const target of ['headrush', 'valeton'] as const) for (const variant of ['internal', 'nam'] as const) {
    const rig = adaptationDraft(source, target);
    rig.name = `${target === 'headrush' ? 'HR' : 'GP'}${variant === 'internal' ? 'INT' : 'NAM'}QA`;
    rig.adaptation = { ...rig.adaptation!, variant, preferred: false };
    rig.blocks = target === 'headrush'
      ? variant === 'internal' ? [block(hr, 'headrush:Amp'), block(hr, 'headrush:Cab')] : [block(hr, 'headrush:Neural Amp Modeler')]
      : variant === 'internal' ? [block(gp, 'valeton:4:117440576'), block(gp, 'valeton:6:436207888')] : [block(gp, 'valeton:3:268435463')];
    if (target === 'headrush') {
      rig.blocks[0].settings.Doubling = false;
      if (variant === 'internal') rig.blocks[0].settings.Type = '69 Plexiglas 100W';
    } else rig.native = decodeValetonPrst(pack.template).native;
    if (variant === 'nam') rig.blocks[0].resourceId = resource.id;
    if (target === 'headrush') rig.blocks.unshift(block(hr, 'headrush:Tri Fuzz'));
    rigs.push(rig);
  }
  return { source, rigs, resources: [resource], origin: 'synthetic fixtures; no AI calls' };
}

export async function runWorkbenchUiSmoke(window: BrowserWindow, _outputDirectory: string): Promise<void> {
  // Hidden CI windows must continue painting while another application has focus.
  window.webContents.setBackgroundThrottling(false);
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'workbench');
  assert.ok(process.env.RIGSTUDIO_DATA_DIR);
  const directory = await realpath(process.env.RIGSTUDIO_DATA_DIR);
  const artifacts = await realpath(resolve('artifacts')), inside = relative(artifacts, directory);
  assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside), 'Isolated artifacts library required.');
  const fixture = await loadFixture();
  // A UI clone declares installations without copying personal local-file vaults.
  // Retain original IDs as provenance; give clones valid, isolated inventory identities.
  for (const resource of fixture.resources) {
    const originalId = resource.id, identity = `workbench-ui:${originalId}`;
    resource.id = `studio:headrush:${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
    resource.metadata = { ...resource.metadata, source: 'studio-headrush-inventory', identity, originalId };
    for (const rig of fixture.rigs) for (const block of rig.blocks) if (block.resourceId === originalId) block.resourceId = resource.id;
  }
  const initialFetch = globalThis.fetch;
  let attemptedRequests = 0;
  globalThis.fetch = (async () => { attemptedRequests++; throw new Error('UI smoke blocks all API/network requests.'); }) as typeof fetch;
  const report: Record<string, unknown> = { isolatedDirectory: directory, fixtureOrigin: fixture.origin,
    personalDatabaseUsed: false, hardwareTransportDisabled: true, paidRequests: 0, variants: [] };
  const evaluate = <T>(body: string, value: unknown = undefined): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const fixture=${JSON.stringify(value) ?? 'null'};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
    const wait=async(fn,label)=>{for(let n=0;n<320;n++){if(await fn())return;await pause();}throw new Error('Workbench smoke: '+label);};
    const frames=()=>Promise.race([new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))),new Promise(resolve=>setTimeout(resolve,150))]);
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const change=(element,value)=>{if(!element)throw new Error('Missing UI control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const openRig=async(id)=>{await ready();document.querySelector('nav button[data-view=rigs]').click();await frames();change(document.querySelector('.mobile-library select'),id);await wait(()=>document.querySelector('.mobile-library select')?.value===id,'load rig');await frames();};
    const snapshot=()=>window.rigStudio.call('bootstrap');
    const pictograms=async(container,expected)=>{
      await wait(()=>{const images=Array.from(document.querySelectorAll(container+' img.valeton-pictogram'));return images.length===expected.length&&images.every(image=>image.complete&&image.naturalWidth>0);},'loaded Valeton pictograms in '+container);
      const images=Array.from(document.querySelectorAll(container+' img.valeton-pictogram'));
      for(let index=0;index<expected.length;index++){
        if(images[index].dataset.valetonModule!==expected[index].module||images[index].dataset.state!==expected[index].state)throw new Error('Incorrect Valeton pictogram identity/state in '+container+' at '+index);
        if(images[index].dataset.valetonId!==expected[index].id)throw new Error('Incorrect Valeton model identity in '+container+' at '+index);
        if((images[index].dataset.valetonArt||null)!==expected[index].art)throw new Error('Incorrect detailed Valeton artwork or NAM fallback in '+container+' at '+index);
      }
      return images.map(image=>({module:image.dataset.valetonModule,model:image.dataset.valetonId,art:image.dataset.valetonArt||null,state:image.dataset.state,width:image.naturalWidth,source:image.currentSrc}));
    };
    const headrushPictograms=async(container,expected)=>{
      await wait(()=>{const images=Array.from(document.querySelectorAll(container+' img.headrush-pictogram'));return images.length===expected.length&&images.every(image=>image.complete&&image.naturalWidth>0);},'loaded HeadRush pictograms in '+container);
      const images=Array.from(document.querySelectorAll(container+' img.headrush-pictogram'));
      for(let index=0;index<expected.length;index++){
        if(images[index].dataset.headrushArt!==expected[index].key||images[index].dataset.state!==expected[index].state)throw new Error('Incorrect HeadRush pictogram identity/state in '+container+' at '+index);
        if(!images[index].currentSrc.startsWith('file:')&&!images[index].currentSrc.startsWith('data:image/webp;base64,'))throw new Error('HeadRush pictogram not served from bundled assets');
      }
      return images.map(image=>({key:image.dataset.headrushArt,state:image.dataset.state,width:image.naturalWidth,source:image.currentSrc}));
    };
    const genericPictograms=async(container,expected)=>{
      await wait(()=>{const images=Array.from(document.querySelectorAll(container+' img.generic-pictogram'));return images.length===expected.length&&images.every(image=>image.complete&&image.naturalWidth>0);},'loaded generic cartoons in '+container);
      const images=Array.from(document.querySelectorAll(container+' img.generic-pictogram'));
      for(let index=0;index<expected.length;index++){
        if(images[index].dataset.genericArt!==expected[index].key||images[index].dataset.state!==expected[index].state)throw new Error('Incorrect generic pictogram identity/state in '+container+' at '+index);
        if(!images[index].currentSrc.startsWith('file:')&&!images[index].currentSrc.startsWith('data:image/png'))throw new Error('Generic illustration not served from bundled PNG assets');
      }
      if(document.querySelector(container+' img.headrush-pictogram,'+container+' img.valeton-pictogram'))throw new Error('Generic chain unexpectedly uses original device artwork');
      return images.map(image=>({key:image.dataset.genericArt,state:image.dataset.state,width:image.naturalWidth,source:image.currentSrc.startsWith('data:')?'bundled-png-data-url':image.currentSrc}));
    };
    ${body}
  })()`);
  const screenshot = async (name: string) => {
    console.log('Workbench screenshot:', name);
    await writeFile(join(directory, name), (await window.webContents.capturePage()).toPNG(), { flag: 'wx' });
  };
  const reload = async () => {
    await new Promise<void>(resolveLoaded => { window.webContents.once('did-finish-load', () => resolveLoaded()); window.webContents.reload(); });
    await evaluate('await ready();');
  };
  try {
    const seeded = await evaluate<{ source: Rig; rigs: Rig[] }>(`
      await ready();const before=await snapshot();
      const settings={...before.settings,language:'fr',ownedDevices:['headrush','valeton'],ai:{...before.settings.ai,provider:'manual'}};
      await window.rigStudio.call('saveSettings',settings);
      for(const resource of fixture.resources)await window.rigStudio.call('saveResource',{...resource,revision:0});
      const source=await window.rigStudio.call('saveRig',{...fixture.source,revision:0,generationTrace:undefined});
      const rigs=[];
      for(const item of fixture.rigs)rigs.push(await window.rigStudio.call('saveRig',{...item,revision:0,generationTrace:undefined,adaptation:{...item.adaptation,sourceRevision:source.revision}}));
      return {source,rigs};
    `, fixture);
    await reload();
    const equipment = [...REFERENCE_CATALOG, ...localDeviceEquipment()];
    const genericSpec = seeded.source.blocks.map(block => ({
      key: genericArtKey(equipment.find(item => item.id === block.equipmentId)), state: block.enabled ? 'on' : 'off',
    })).filter(item => !!item.key);
    report.genericChain = await evaluate(`
      await openRig(fixture.id);
      const images=await genericPictograms('.active-signal-chain',fixture.images);
      const order=()=>Array.from(document.querySelectorAll('.active-signal-chain .block-card strong')).map(node=>node.textContent);
      const original=order();
      document.querySelectorAll('.active-signal-chain .chain-move-controls button')[1].click();await frames();
      if(order()[0]!==original[1])throw new Error('Generic move failed');
      document.querySelector('button[aria-label="Annuler la modification"]').click();await frames();
      if(JSON.stringify(order())!==JSON.stringify(original))throw new Error('Generic move undo failed');
      document.querySelector('.active-signal-chain').scrollIntoView({block:'center'});await frames();
      return {images,conceptualChainPreserved:true,reorderUndo:true};
    `, { id: seeded.source.id, images: genericSpec });
    await screenshot('generic-cartoon-chain.png');
    await reload(); // Undo restores content; reload clears the deliberately unsaved UI exercise.
    report.stackedChains = await evaluate(`
      const generic=()=>document.querySelector('[data-chain-kind="generic"]');
      const hardware=()=>document.querySelector('[data-chain-kind="hardware"]');
      const target=()=>document.querySelector('select[aria-label="Équipement de la chaîne affichée"]');
      const assertRows=()=>{
        if(!generic()?.querySelector('.block-card')||!hardware()?.querySelector('.block-card'))throw new Error('Both chains must be present');
        if(generic().getBoundingClientRect().top>=hardware().getBoundingClientRect().top)throw new Error('Generic chain must precede hardware');
      };
      await openRig(fixture.source.id);assertRows();
      for(const destination of ['headrush','valeton']){
        change(target(),destination);await frames();assertRows();
        const shown=fixture.rigs.find(item=>item.id===hardware().dataset.rigId);
        if(shown?.adaptation.target!==destination)throw new Error('Hardware target selection ignored');
        hardware().querySelector('.block-card').click();await frames();
        if(!hardware().classList.contains('editing')||generic().classList.contains('editing'))throw new Error('Hardware editor activation failed');
        const editedName=shown.name+' draft';change(document.querySelector('#rig-name'),editedName);await frames();
        generic().querySelector('.block-card').click();await frames();
        if(!document.querySelector('.modal'))throw new Error('Unsaved hardware switch lost dirty guard');
        document.querySelector('.modal-actions .secondary').click();await frames();
        if(document.querySelector('#rig-name').value!==editedName||!hardware().classList.contains('editing'))throw new Error('Cancel lost unsaved hardware draft');
        document.querySelector('button[aria-label="Annuler la modification"]').click();await frames();
        document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
        await wait(()=>!document.querySelector('.save-indicator.dirty'),'save restored title');
        generic().querySelector('.block-card').click();await frames();assertRows();
        if(!generic().classList.contains('editing')||hardware().dataset.rigId!==shown.id)throw new Error('Generic switch lost selected hardware');
      }
      change(document.querySelector('#rig-name'),'Unsaved generic');await frames();
      hardware().querySelector('.block-card').click();await frames();
      if(!document.querySelector('.modal'))throw new Error('Unsaved generic switch lost dirty guard');
      document.querySelector('.modal-actions .secondary').click();await frames();
      if(document.querySelector('#rig-name').value!=='Unsaved generic')throw new Error('Cancel lost generic draft');
      document.querySelector('button[aria-label="Annuler la modification"]').click();await frames();
      document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
      await wait(()=>!document.querySelector('.save-indicator.dirty'),'save restored generic title');
      document.querySelector('.chain-workspace').scrollIntoView({block:'center'});await frames();
      return {genericAboveHardware:true,targets:['headrush','valeton'],directBlockEditing:true,dirtyGuardBothDirections:true};
    `, seeded);
    await screenshot('generic-and-hardware-chains.png');
    const desktopSize=window.getSize();
    window.setContentSize(1366,768);
    report.stackedChainsViewport=await evaluate(`
      await frames();document.querySelector('.chain-workspace').scrollIntoView({block:'center'});await frames();
      const rows=Array.from(document.querySelectorAll('.chain-row')).map(row=>row.getBoundingClientRect());
      const header=document.querySelector('.current-document-context').getBoundingClientRect();
      if(rows.length!==2||rows[0].top<header.bottom||rows[1].bottom>innerHeight)throw new Error('Both chains must fit together at desktop viewport');
      return {width:innerWidth,height:innerHeight,bothChainsVisible:true};
    `);
    await screenshot('generic-and-hardware-1366x768.png');
    window.setSize(desktopSize[0],desktopSize[1]);
    const oldIllustrations = new Set([...Object.values(GENERIC_ART_KEYS), 'block:Eleven Reverb', 'block:Amp', 'block:Cab']);
    const newIllustration = GENERIC_ART_CHOICES.find(item => !oldIllustrations.has(item.key));
    assert.ok(newIllustration, 'Full artwork collection must include illustrations beyond the initial thirty.');
    report.genericIllustrationPicker = await evaluate(`
      await openRig(fixture.id);
      const before=(await snapshot()).rigs.find(item=>item.id===fixture.id);
      const first=before.blocks[0];
      document.querySelector('[data-chain-kind="generic"] .block-card').click();await frames();
      const picker=document.querySelector('.generic-art-picker');
      if(!picker)throw new Error('Generic illustration picker unavailable');
      picker.querySelector('summary').click();await frames();
      await wait(()=>picker.querySelectorAll('.generic-art-grid button').length===fixture.count,'expanded illustration picker');
      const count=picker.querySelectorAll('.generic-art-grid button').length;
      if(count!==fixture.count||count<=200)throw new Error('Full illustration collection not exposed');
      change(picker.querySelector('input'),fixture.key);await frames();
      const choice=Array.from(picker.querySelectorAll('.generic-art-grid button')).find(button=>button.dataset.genericArtChoice===fixture.key);
      if(!choice)throw new Error('New illustration absent from searchable picker');
      choice.click();await frames();
      await wait(()=>document.querySelector('[data-chain-kind="generic"] .block-card img')?.dataset.genericArt===fixture.key,'selected generic artwork in chain');
      document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
      await wait(()=>!document.querySelector('.save-indicator.dirty'),'save illustration choice');
      const saved=(await snapshot()).rigs.find(item=>item.id===fixture.id);
      const after=saved.blocks[0];
      if(after.genericArtKey!==fixture.key)throw new Error('Illustration choice not persisted');
      if(after.equipmentId!==first.equipmentId||JSON.stringify(after.settings)!==JSON.stringify(first.settings))throw new Error('Visual choice changed sound model or settings');
      picker.scrollIntoView({block:'center'});await frames();
      return {key:fixture.key,availableChoices:count,modelUnchanged:true,settingsUnchanged:true,savedRevision:saved.revision};
    `, {id:seeded.source.id,key:newIllustration.key,count:GENERIC_ART_CHOICES.length});
    await screenshot('generic-illustration-picker.png');
    await reload();
    await evaluate(`
      await openRig(fixture.id);
      await wait(()=>document.querySelector('[data-chain-kind="generic"] .block-card img')?.dataset.genericArt===fixture.key,'reloaded selected generic illustration');
      const target=document.querySelector('select[aria-label="Équipement de la chaîne affichée"]');
      change(target,'headrush');await frames();
      const nativeImages=Array.from(document.querySelectorAll('[data-chain-kind="hardware"] img.headrush-pictogram'));
      if(!nativeImages.length||document.querySelector('[data-chain-kind="hardware"] img.generic-pictogram'))throw new Error('Generic override replaced native HeadRush artwork');
      await wait(()=>nativeImages.every(image=>image.complete&&image.naturalWidth>0),'unchanged native HeadRush images');
      if(nativeImages.some(image=>!image.currentSrc.startsWith('file:')&&!image.currentSrc.startsWith('data:image/webp;base64,')))throw new Error('Native HeadRush art no longer uses bundled originals');
    `, {id:seeded.source.id,key:newIllustration.key});
    report.genericIllustrationReloadPreserved = true;
    report.genericIllustrationNativeHeadRushPreserved = true;
    // The guard exercise saved restored drafts; refresh expected revisions from the database.
    const refreshed = await evaluate<{rigs:Rig[]}>('return snapshot();');
    seeded.source = refreshed.rigs.find(item=>item.id===seeded.source.id)!;
    seeded.rigs = seeded.rigs.map(item=>refreshed.rigs.find(value=>value.id===item.id)!);
    const expected = new Map(seeded.rigs.map(rig => [rig.id, structuredClone(rig)]));
    for (const rig of seeded.rigs) {
      const identity = rig.blocks.map(block => nativeBlockName(block, equipment.find(item => item.id === block.equipmentId)));
      const editableBlocks = rig.blocks.map((block, index) => ({ block, index })).sort((a, b) =>
        Number(equipmentResourceKind({ id: b.block.equipmentId }) === 'nam') - Number(equipmentResourceKind({ id: a.block.equipmentId }) === 'nam'));
      let editable = editableBlocks.flatMap(({ block, index }) => visibleBlockParameters(block, equipment.find(item => item.id === block.equipmentId))
        .filter(parameter => typeof block.settings[parameter.key] === 'number' && !parameter.options && parameter.min !== undefined && parameter.max !== undefined &&
          (!parameter.visibleWhen || parameter.visibleWhen.values.includes(block.settings[parameter.visibleWhen.key])))
        .map(parameter => ({ blockIndex: index, key: parameter.key, label: translateMessage('fr', parameter.label),
          before: Number(block.settings[parameter.key]), step: parameter.step ?? 1, min: parameter.min!, max: parameter.max! })))[0];
      let explicitDefinition = false;
      if (!editable && rig.adaptation!.target === 'headrush') {
        editable = editableBlocks.flatMap(({ block, index }) => visibleBlockParameters(block, equipment.find(item => item.id === block.equipmentId), true)
          .filter(parameter => !Object.hasOwn(block.settings, parameter.key) && typeof parameter.default === 'number' && !parameter.options &&
            parameter.min !== undefined && parameter.max !== undefined &&
            (!parameter.visibleWhen || parameter.visibleWhen.values.includes(block.settings[parameter.visibleWhen.key])))
          .map(parameter => ({ blockIndex: index, key: parameter.key, label: translateMessage('fr', parameter.label),
            before: Number(parameter.default), step: parameter.step ?? 1, min: parameter.min!, max: parameter.max! })))[0];
        explicitDefinition = !!editable;
      }
      assert.ok(editable, 'Each fixture needs a visible numeric edit.');
      const after = Number((editable.before + editable.step <= editable.max ? editable.before + editable.step : editable.before - editable.step).toFixed(6));
      assert.ok(after >= editable.min && after <= editable.max && after !== editable.before);
      const spec = { id: rig.id, name: rig.name, target: rig.adaptation!.target, variant: rig.adaptation!.variant, equipmentIds:rig.blocks.map(block=>block.equipmentId),
        identity, ...editable, after, explicitDefinition,
        headrushPictograms: rig.adaptation!.target === 'headrush' ? rig.blocks.map(block => ({
          key: headrushArtKey({ id: block.equipmentId }, block.settings), state: block.enabled ? 'on' : 'off',
        })) : [],
        pictograms: rig.adaptation!.target === 'valeton' ? rig.blocks.map(block => ({
          id: block.equipmentId,
          art: (valetonArtCatalog.entries as Record<string, {key: string}>)[block.equipmentId]?.key ?? null,
          module: ['PRE', 'WAH', 'DST', 'NAM', 'AMP', 'NR', 'CAB', 'EQ', 'MOD', 'DLY', 'RVB', 'VOL'][Number(block.equipmentId.split(':')[1])],
          state: block.enabled && equipment.find(item => item.id === block.equipmentId)?.valetonModel?.kind.toLowerCase() !== 'none' ? 'on' : 'off',
        })) : [] };
      const result = await evaluate<Rig>(`
        await openRig(fixture.id);
        change(document.querySelector('#rig-adaptation .adaptation-actions select'),fixture.target);await frames();
        const cards=Array.from(document.querySelectorAll('.variant-card'));
        if(cards.length!==2||cards.some(card=>!card.querySelector('.variant-name')))throw new Error('Missing 2x2 comparison family');
        if(!document.querySelector('.variant-card[data-variant="'+fixture.variant+'"].current'))throw new Error('Wrong current variant');
        const blocks=Array.from(document.querySelectorAll('.active-signal-chain .block-card'));
        if(blocks.length!==fixture.identity.length)throw new Error('Incomplete editor chain');
        if(blocks.length>1){
        const order=()=>Array.from(document.querySelectorAll('.active-signal-chain .block-card strong')).map(node=>node.textContent);
        const originalOrder=order();
        const move=document.querySelectorAll('.active-signal-chain .chain-move-controls button')[1];
        if(!move||move.disabled)throw new Error('Missing visible chain move control');
        move.click();await frames();
        if(order()[0]!==originalOrder[1]||order()[1]!==originalOrder[0])throw new Error('Chain move not applied');
        document.querySelector('button[aria-label="Annuler la modification"]').click();await frames();
        if(JSON.stringify(order())!==JSON.stringify(originalOrder))throw new Error('Chain move undo failed');
        document.querySelector('button[aria-label="Rétablir la modification"]').click();await frames();
        document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
        await wait(()=>!document.querySelector('.save-indicator.dirty'),'save reordered variant');
        const reordered=(await snapshot()).rigs.find(item=>item.id===fixture.id);
        if(reordered.blocks[0].equipmentId!==fixture.equipmentIds[1]||reordered.blocks[1].equipmentId!==fixture.equipmentIds[0])throw new Error('Reorder persistence failed');
        document.querySelectorAll('.active-signal-chain .chain-move-controls button')[1].click();await frames();
        document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
        await wait(()=>!document.querySelector('.save-indicator.dirty'),'restore fixture order');
        if(JSON.stringify(order())!==JSON.stringify(originalOrder))throw new Error('Restored chain order mismatch');
        }
        for(let i=0;i<blocks.length;i++){
          blocks[i].click();await frames();
          if(document.querySelector('.native-identity strong')?.textContent.trim()!==fixture.identity[i])throw new Error('Wrong exact model '+i);
        }
        if(fixture.target==='valeton'){
          await pictograms('.active-signal-chain',fixture.pictograms);
          const comparison='.variant-card[data-variant="'+fixture.variant+'"] .variant-chain';
          await pictograms(comparison,fixture.pictograms);
          const before=JSON.stringify((await snapshot()).rigs.find(item=>item.id===fixture.id));
          document.querySelectorAll('.active-signal-chain .block-card')[fixture.blockIndex].click();await frames();
          const toggle=()=>document.querySelector('.block-settings .toggle-label input[type=checkbox]');
          if(!toggle()||toggle().disabled)throw new Error('Missing GP-150 bypass control');
          const enabled=toggle().checked;
          toggle().click();await frames();
          const changed=fixture.pictograms.map((item,index)=>index===fixture.blockIndex?{...item,state:enabled?'off':'on'}:item);
          await pictograms('.active-signal-chain',changed);await pictograms(comparison,changed);
          toggle().click();await frames();
          await pictograms('.active-signal-chain',fixture.pictograms);await pictograms(comparison,fixture.pictograms);
          if(toggle().checked!==enabled)throw new Error('GP-150 bypass not restored');
          if(JSON.stringify((await snapshot()).rigs.find(item=>item.id===fixture.id))!==before)throw new Error('Pictogram toggle unexpectedly persisted edits');
        }
        if(fixture.target==='headrush'){
          const comparison='.variant-card[data-variant="'+fixture.variant+'"] .variant-chain';
          await headrushPictograms('.active-signal-chain',fixture.headrushPictograms);
          await headrushPictograms(comparison,fixture.headrushPictograms);
          const before=JSON.stringify((await snapshot()).rigs.find(item=>item.id===fixture.id));
          document.querySelectorAll('.active-signal-chain .block-card')[0].click();await frames();
          const toggle=()=>document.querySelector('.block-settings .toggle-label input[type=checkbox]');
          if(!toggle()||toggle().disabled)throw new Error('Missing HeadRush bypass control');
          const enabled=toggle().checked;
          toggle().click();await frames();
          const changed=fixture.headrushPictograms.map((item,index)=>index===0?{...item,state:enabled?'off':'on'}:item);
          await headrushPictograms('.active-signal-chain',changed);await headrushPictograms(comparison,changed);
          toggle().click();await frames();
          await headrushPictograms('.active-signal-chain',fixture.headrushPictograms);
          if(fixture.variant==='internal'){
            const ampIndex=fixture.headrushPictograms.findIndex(item=>item.key.startsWith('amp:'));
            if(ampIndex<0)throw new Error('No native amp artwork to exercise');
            document.querySelectorAll('.active-signal-chain .block-card')[ampIndex].click();await frames();
            const selector=Array.from(document.querySelectorAll('.parameter-grid select')).find(select=>Array.from(select.options).some(option=>option.value==='82 Lead 800 100W'));
            if(!selector)throw new Error('Missing native amp Type selector');
            const original=selector.value;change(selector,'82 Lead 800 100W');await frames();
            const changedType=fixture.headrushPictograms.map((item,index)=>index===ampIndex?{...item,key:'amp:82 Lead 800 100W'}:item);
            await headrushPictograms('.active-signal-chain',changedType);await headrushPictograms(comparison,changedType);
            change(selector,original);await frames();
            await headrushPictograms('.active-signal-chain',fixture.headrushPictograms);
          }
          if(JSON.stringify((await snapshot()).rigs.find(item=>item.id===fixture.id))!==before)throw new Error('HeadRush artwork exercise unexpectedly persisted edits');
        }
        document.querySelectorAll('.active-signal-chain .block-card')[fixture.blockIndex].click();await frames();
        const control=()=>Array.from(document.querySelectorAll('.parameter-grid input[type=number]')).find(input=>input.getAttribute('aria-label')===fixture.label);
        if(fixture.explicitDefinition){
          if(control())throw new Error('Omitted HeadRush parameter must not pretend to know current device value');
          const advanced=document.querySelector('.parameter-display input[type=checkbox]');
          if(!advanced)throw new Error('Missing advanced unspecified controls');
          if(!advanced.checked)advanced.click();await frames();
          const row=Array.from(document.querySelectorAll('.parameter.native-omitted')).find(item=>item.querySelector(':scope > span')?.textContent.trim()===fixture.label);
          if(!row?.querySelector('button'))throw new Error('Missing explicit-definition action');
          row.querySelector('button').click();await frames();
        }
        if(Number(control()?.value)!==fixture.before)throw new Error('Initial parameter mismatch');
        change(control(),fixture.after);await frames();
        if(Number(control()?.value)!==fixture.after)throw new Error('Parameter change missing');
        document.querySelector('button[aria-label="Annuler la modification"]').click();await frames();
        if(Number(control()?.value)!==fixture.before)throw new Error('Undo mismatch');
        document.querySelector('button[aria-label="Rétablir la modification"]').click();await frames();
        if(Number(control()?.value)!==fixture.after)throw new Error('Redo mismatch');
        document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
        await wait(()=>!document.querySelector('.save-indicator.dirty'),'save variant');
        const saved=(await snapshot()).rigs.find(item=>item.id===fixture.id);
        if(saved.blocks[fixture.blockIndex].settings[fixture.key]!==fixture.after)throw new Error('Edit not persisted');
        document.querySelector('.rig-heading .toolbar button.secondary').click();await wait(()=>document.querySelector('.export-rig-summary'),'export recap');
        const summary=document.querySelector('.export-rig-summary').textContent;
        if(!summary.includes(fixture.name)||!summary.includes(fixture.variant==='nam'?'Captures NAM':'Modèles internes')||fixture.identity.some(name=>!summary.includes(name)))throw new Error('Export recap not selected variant');
        if(fixture.target==='valeton')await pictograms('.export-rig-summary',fixture.pictograms);
        if(fixture.target==='headrush')await headrushPictograms('.export-rig-summary',fixture.headrushPictograms);
        document.querySelector('.modal > header button').click();await wait(()=>!document.querySelector('.modal'),'close export');
        document.querySelector('.variant-comparison').scrollIntoView({block:'start'});await frames();
        return saved;
      `, spec);
      expected.set(rig.id, result);
      const state = await evaluate<{ rigs: Rig[] }>('return snapshot();');
      assert.deepEqual(state.rigs.find(item => item.id === seeded.source.id), seeded.source, 'Original conception changed.');
      for (const [id, document] of expected) assert.deepEqual(state.rigs.find(item => item.id === id), document, 'Another variant changed.');
      (report.variants as unknown[]).push({ ...spec, undoRedo: true, savedRevision: result.revision, otherVariantsPreserved: true, exportRecap: true });
      await screenshot(`${spec.target}-${spec.variant}.png`);
      if(spec.target==='valeton'||spec.target==='headrush'){
        await evaluate("document.querySelector('.active-signal-chain').scrollIntoView({block:'center'});await frames();");
        await screenshot(`${spec.target}-${spec.variant}-pictograms.png`);
      }
      await evaluate("document.querySelector('.block-settings').scrollIntoView({block:'start'});await frames();");
      await screenshot(`${spec.target}-${spec.variant}-editor.png`);
    }
    await reload();
    for (const document of expected.values()) {
      await evaluate('await openRig(fixture.id); if(document.querySelector("#rig-name").value!==fixture.name)throw new Error("Reload selected rig mismatch");', document);
      const state = await evaluate<{ rigs: Rig[] }>('return snapshot();');
      assert.deepEqual(state.rigs.find(item => item.id === document.id), document, 'Saved document changed after renderer reload.');
    }
    report.reloadPreservedAllVariants = true;
    report.genericCatalogue = await evaluate(`
      await ready();document.querySelector('nav button[data-view=equipment]').click();await frames();
      change(document.querySelector('.catalog-tools select'),'references');await frames();
      const cards=()=>document.querySelectorAll('.gear-grid .gear-card').length;
      const count=()=>Number(document.querySelector('.page-heading .count-tag').textContent.match(/\\d+/)[0]);
      if(cards()!==fixture.count||count()!==fixture.count)throw new Error('Generic catalogue count does not match the full union');
      for(const [brand,name] of [['Fender','Tweed Deluxe'],['Marshall','JCM800 (Bright)'],['Soldano','SLO-100 (Drive)']]){
        const card=Array.from(document.querySelectorAll('.gear-card')).find(card=>card.querySelector('h3')?.textContent===name);
        if(card?.querySelector('.gear-info .eyebrow')?.textContent!==brand)throw new Error('Missing physical identity: '+brand+' '+name);
      }
      const names=Array.from(document.querySelectorAll('.gear-card h3')).map(node=>node.textContent);
      if(names.some(name=>/^(59|64|65|66|67|68|69|82|83|84|85|89|92|93|97) /.test(name)))throw new Error('Native year alias still displayed as musical model');
      change(document.querySelector('.catalog-tools input'),'TS9');await frames();
      if(cards()!==1||count()!==1)throw new Error('Search must find the single deduplicated TS9 and update its counter');
      change(document.querySelector('.catalog-tools input'),'');await frames();
      change(document.querySelectorAll('.catalog-tools select')[1],'Overdrive');await frames();
      if(cards()!==fixture.overdrives||count()!==fixture.overdrives)throw new Error('Category counter ignores its filter');
      change(document.querySelectorAll('.catalog-tools select')[1],'Tous');await frames();
      change(document.querySelector('.catalog-tools select'),'headrush');await frames();
      if(count()!==cards()||count()===fixture.count)throw new Error('Scope counter still shows the combined catalogue');
      change(document.querySelector('.catalog-tools select'),'references');await frames();
      const images=await genericPictograms('.gear-grid',fixture.images);
      document.querySelector('.page-heading').scrollIntoView({block:'start'});await frames();
      return {referenceCount:cards(),physicalNamesVerified:true,filteredCounterVerified:true,deduplicatedSearchVerified:true,loadedCatalogueImages:images.length,images};
    `, { count: REFERENCE_CATALOG.length, overdrives: REFERENCE_CATALOG.filter(model => model.category === 'Overdrive').length,
      images: REFERENCE_CATALOG.map(model => ({ key: genericArtKey(model), state: 'on' })).filter(item => !!item.key) });
    await screenshot('generic-cartoon-catalogue.png');
    await evaluate(`
      change(document.querySelectorAll('.catalog-tools select')[1],'Amplificateur');await frames();
      const images=Array.from(document.querySelectorAll('.gear-grid img.generic-pictogram'));
      await wait(()=>images.every(image=>image.complete&&image.naturalWidth>0),'physical amplifier artwork');
      document.querySelector('.page-heading').scrollIntoView({block:'start'});await frames();
    `);
    await screenshot('physical-amplifier-catalogue.png');
    report.valetonPictograms = await evaluate(`
      await ready();document.querySelector('nav button[data-view=equipment]').click();await frames();
      change(document.querySelector('.catalog-tools select'),'native');await frames();
      await wait(()=>{const images=Array.from(document.querySelectorAll('.gear-grid img.valeton-pictogram'));return images.length>0&&images.every(image=>image.complete&&image.naturalWidth>0);},'catalogue pictograms loaded');
      const images=Array.from(document.querySelectorAll('.gear-grid img.valeton-pictogram'));
      if(document.querySelector('.gear-grid img.generic-pictogram'))throw new Error('Generic cartoons replaced native Valeton originals');
      const modules=Array.from(new Set(images.map(image=>image.dataset.valetonModule))).sort();
      const expected=['PRE','WAH','DST','NAM','AMP','NR','CAB','EQ','MOD','DLY','RVB','VOL'].sort();
      if(JSON.stringify(modules)!==JSON.stringify(expected))throw new Error('Catalogue lacks one of twelve Valeton module pictograms');
      if(images.some(image=>image.dataset.state!=='on'))throw new Error('Playable catalogue icons must be active');
      const detailed=images.filter(image=>image.dataset.valetonArt);
      if(!detailed.length)throw new Error('No detailed Valeton models displayed');
      for(const image of images){
        const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
        const context=canvas.getContext('2d');context.drawImage(image,0,0);
        const corners=[[0,0],[canvas.width-1,0],[0,canvas.height-1],[canvas.width-1,canvas.height-1]];
        if(corners.some(([x,y])=>context.getImageData(x,y,1,1).data[3]!==0))throw new Error('Opaque Valeton exterior: '+image.dataset.valetonId);
      }
      for(const image of images){
        const expected=fixture.mapping[image.dataset.valetonId]?.key||null;
        if((image.dataset.valetonArt||null)!==expected)throw new Error('Catalogue Valeton model artwork mismatch '+image.dataset.valetonId);
        if(image.dataset.valetonModule==='NAM'&&image.dataset.valetonArt)throw new Error('NAM capture falsely illustrated as an internal amplifier');
      }
      document.querySelector('.catalog-tools').scrollIntoView({block:'start'});await frames();
      return {modules,loadedCatalogueImages:images.length,detailedModelImages:detailed.length,transparentBackgroundsVerified:true,transparentImages:images.length,exactModelMappingVerified:true,namFallbackVerified:true,bypassRestored:true,comparisonVerified:true,exportSummaryVerified:true};
    `, { mapping: valetonArtCatalog.entries });
    await screenshot('valeton-pictogram-catalogue.png');
    report.headrushPictograms = await evaluate(`
      change(document.querySelector('.catalog-tools select'),'headrush');await frames();
      await wait(()=>{const images=Array.from(document.querySelectorAll('.gear-grid img.headrush-pictogram'));return images.length>0&&images.every(image=>image.complete&&image.naturalWidth>0);},'HeadRush catalogue artwork loaded');
      const images=Array.from(document.querySelectorAll('.gear-grid img.headrush-pictogram'));
      if(document.querySelector('.gear-grid img.generic-pictogram'))throw new Error('Generic cartoons replaced native HeadRush originals');
      if(images.length!==fixture.count)throw new Error('HeadRush catalogue artwork coverage '+images.length+' / '+fixture.count);
      const names=Array.from(document.querySelectorAll('.gear-card h3')).map(node=>node.textContent);
      if(names.some(name=>name.endsWith(' 2')&&names.includes(name.slice(0,-2))))throw new Error('Duplicate HeadRush second instance remains in catalogue');
      const keys=Array.from(new Set(images.map(image=>image.dataset.headrushArt)));
      if(!keys.includes('block:Tri Fuzz')||!keys.includes('amp:69 Plexiglas 100W')||!keys.includes('cab:4x12 Green 25W'))throw new Error('HeadRush catalogue lacks actual fuzz/amp/cab models');
      if(images.some(image=>image.dataset.state!=='on'||!image.currentSrc.startsWith('file:')&&!image.currentSrc.startsWith('data:image/webp;base64,')))throw new Error('HeadRush catalogue art not active/local');
      images.find(image=>image.dataset.headrushArt==='block:Tri Fuzz').closest('.gear-card').scrollIntoView({block:'center'});await frames();
      return {loadedCatalogueImages:images.length,distinctKeys:keys.length,fuzzPresent:true,bypassRestored:true,ampTypeChangedAndRestored:true,comparisonVerified:true,exportSummaryVerified:true};
    `, { count: catalogueEntries(headrushEquipment()).length });
    await screenshot('headrush-fuzz-catalogue.png');
    report.headrushCatalogueDepth = await evaluate(`
      const category=document.querySelectorAll('.catalog-tools select')[1];
      change(category,'HeadRush Amp');await frames();
      const cards=()=>Array.from(document.querySelectorAll('.gear-grid .gear-card'));
      if(cards().length!==101)throw new Error('Amp collection headers were not expanded to 101 models');
      if(cards().some(card=>['HeadRush Amp','HeadRush ReValver Amp'].includes(card.querySelector('h3').textContent)))throw new Error('An amp header is still offered as a model');
      change(document.querySelectorAll('.catalog-tools select')[1],'HeadRush Cab');await frames();
      if(cards().length!==84)throw new Error('Cabinet list needs 82 models plus the two IR file players');
      const player=cards().find(card=>card.querySelector('h3').textContent==='HeadRush IR');
      const before=await snapshot();
      player.querySelector('button').click();await ready();
      await wait(()=>document.querySelector('.headrush-file-browser'),'flat IR file list');
      const rows=Array.from(document.querySelectorAll('.headrush-file-row'));
      if(rows.length!==1||!rows[0].textContent.includes('QA Cabinet.wav'))throw new Error('File collection was not expanded to its leaf');
      if(!rows[0].querySelector('button').disabled)throw new Error('Unassociated live file must remain read-only');
      if(JSON.stringify((await snapshot()).resources)!==JSON.stringify(before.resources))throw new Error('Browsing files changed resource bindings');
      Array.from(document.querySelectorAll('.headrush-file-browser button')).find(button=>button.textContent==='Retour aux équipements').click();await frames();
      change(document.querySelectorAll('.catalog-tools select')[1],'Tous');await frames();
      return {ampModels:101,cabinetModels:82,filePlayers:2,flatFileListing:true,noResourceCreated:true};
    `);
    await evaluate(`change(document.querySelectorAll('.catalog-tools select')[1],'HeadRush Amp');await frames();document.querySelector('.page-heading').scrollIntoView({block:'start'});await frames();`);
    await screenshot('headrush-real-amplifiers.png');
    await evaluate(`change(document.querySelectorAll('.catalog-tools select')[1],'HeadRush Cab');await frames();document.querySelector('.page-heading').scrollIntoView({block:'start'});await frames();`);
    await screenshot('headrush-real-cabinets.png');
    const catalogueSelection = await evaluate<{before:Rig;after:Rig}>(`
      await openRig(fixture.id);
      const before=(await snapshot()).rigs.find(item=>item.id===fixture.id);
      document.querySelectorAll('.active-signal-chain .block-card')[1].click();await frames();
      document.querySelector('.native-identity button').click();await frames();
      const card=document.querySelector('[data-catalogue-model="82 Lead 800 50W"]');
      if(!card)throw new Error('A real model is missing from the replacement palette');
      card.querySelector('button').click();await frames();
      await wait(()=>!document.querySelector('.catalog-browser'),'replacement selection');
      document.querySelector('.rig-heading .toolbar button.primary').click();await ready();
      await wait(()=>!document.querySelector('.save-indicator.dirty'),'save selected model');
      const after=(await snapshot()).rigs.find(item=>item.id===fixture.id);
      const block=after.blocks.find(item=>item.equipmentId==='headrush:Amp');
      if(block?.settings.Type!=='82 Lead 800 50W'||block.settings.Doubling!==false||after.blocks.length!==before.blocks.length)throw new Error('Selected model was replaced by a default or synthetic identity');
      return {before,after};
    `, {id:seeded.rigs.find(item=>item.adaptation?.target==='headrush'&&item.adaptation?.variant==='internal')!.id});
    await screenshot('headrush-explicit-model-selection.png');
    await evaluate(`
      const current=(await snapshot()).rigs.find(item=>item.id===fixture.before.id);
      await window.rigStudio.call('saveRig',{...fixture.before,revision:current.revision});
    `,catalogueSelection);
    report.headrushCatalogueSelection = {nativeEquipmentId:'headrush:Amp',selectedType:'82 Lead 800 50W',savedAndRestored:true};
    const deletionFixture = await evaluate<Rig>(`
      const before=await snapshot();
      return window.rigStudio.call('saveRig',{...before.rigs[0],id:crypto.randomUUID(),name:'Library deletion smoke fixture',blocks:[],revision:0,adaptation:undefined});
    `);
    await reload();
    report.libraryManagement = await evaluate(`
      await ready();document.querySelector('nav button[data-view=library]').click();await frames();
      const search=document.querySelector('.library-manager input[type=search]');change(search,fixture.name);await frames();
      const rows=()=>Array.from(document.querySelectorAll('.library-management-row'));
      if(rows().length!==1||!rows()[0].textContent.includes(fixture.name))throw new Error('Library search mismatch');
      rows()[0].querySelector('input[type=checkbox]').click();await frames();
      const remove=()=>document.querySelector('.library-toolbar button.danger');
      if(remove().disabled)throw new Error('Selected fixture cannot be deleted');
      remove().click();await frames();
      if(!document.querySelector('.modal-body').textContent.includes(fixture.name))throw new Error('Deletion confirmation missing selected name');
      document.querySelector('.modal-actions .secondary').click();await frames();
      if(!(await snapshot()).rigs.some(rig=>rig.id===fixture.id))throw new Error('Cancel deleted fixture');
      remove().click();await frames();document.querySelector('.modal-actions .primary').click();
      await wait(async()=>!(await snapshot()).rigs.some(rig=>rig.id===fixture.id),'fixture deleted');await ready();await frames();
      if(rows().length)throw new Error('Deleted fixture still visible');
      return {search:true,selection:true,namedConfirmation:true,cancelPreserved:true,deletionPersisted:true,isolatedFixtureOnly:true};
    `, deletionFixture);
    await screenshot('library-management.png');
    assert.equal(attemptedRequests, 0, 'No API/network request should be attempted by editor smoke.');
    report.success = true;
  } catch (error) {
    report.success = false;
    report.error = error instanceof Error ? error.message : String(error);
    await screenshot('failure.png');
    throw error;
  } finally {
    globalThis.fetch = initialFetch;
    report.attemptedNetworkRequests = attemptedRequests;
    await writeFile(join(directory, 'workbench-ui-smoke.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  }
}
