/** Exercise real renderer -> preload -> dispatcher -> compiler -> Store; mock only provider HTTP. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { configureAISettings } from './ai.js';
import { valetonGenerationEquipment } from './devices.js';
import { headrushEquipment } from './headrush.js';
import { loadValetonReferences } from './valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, newRig, type AppSettings, type Rig, type ToneResource } from '../src/domain.js';
import type { AIUsageAction } from '../src/ai-usage-domain.js';

const SYNTHETIC_KEY = 'synthetic-adaptation-actions-only';
const resourceIdentity = 'isolated-satisfaction-amp-cab';
const resourceId = `studio:headrush:${createHash('sha256').update(resourceIdentity).digest('hex').slice(0, 32)}`;
type SmokeBlock = ReturnType<typeof makeBlock>;
const providerState = { installed: false, requests: [] as { target: string; variant: string; rejected: boolean; correction: boolean }[],
  schemas: {} as Record<string, string>,
  unexpectedRequests: 0, rejectRemaining: 0, pendingCorrection: undefined as {
    target: string; variant: string; alias: string; blocks: SmokeBlock[];
  } | undefined, correctedBlocks: undefined as SmokeBlock[] | undefined };

function providerEnvelope(candidate: unknown): Response {
  return new Response(JSON.stringify({ id: `resp_smoke_${providerState.requests.length}`, model: 'gpt-6-luna',
    service_tier: 'default', status: 'completed',
    usage: { input_tokens: 12000, input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 8000,
      cache_write_tokens_details: { ttl_30m_tokens: 8000, ttl_12h_tokens: 0 } },
      output_tokens: 2000, output_tokens_details: { reasoning_tokens: 1500 }, total_tokens: 14000 },
    tool_usage: { web_search: { num_requests: 0 } }, output: [{ type: 'message',
      content: [{ type: 'output_text', text: JSON.stringify(candidate) }] }] }));
}

/** Main calls this only for an unpackaged, isolated adaptation-actions smoke process. */
export function configureAdaptationActionsProvider(settings: () => AppSettings): void {
  assert.equal(process.env.RIGSTUDIO_SMOKE_VIEW, 'adaptation-actions');
  assert.ok(process.env.RIGSTUDIO_DATA_DIR);
  providerState.installed = true;
  configureAISettings({ settings: () => ({ ...settings(), ai: { ...settings().ai, provider: 'openai',
    openaiModel: 'gpt-6-luna', webSearch: false } }), key: () => SYNTHETIC_KEY });
  globalThis.fetch = (async (input, options) => {
    if (String(input) !== 'https://api.openai.com/v1/responses' || options?.method !== 'POST' ||
        new Headers(options.headers).get('Authorization') !== `Bearer ${SYNTHETIC_KEY}`) {
      providerState.unexpectedRequests++;
      throw new Error('Unexpected transport: adaptation-actions smoke never sends network requests.');
    }
    const body = JSON.parse(String(options.body)) as {
      input: { content: string | { type: string; text?: string }[] }[];
      text?: { format?: { type?: string; name?: string; strict?: boolean; schema?: unknown } };
      tools?: unknown[]; prompt_cache_options?: unknown;
    };
    // The provider sees stable catalogue and dynamic request as separate messages.
    // Decode both independently; non-JSON developer instructions remain instructions.
    const parts = body.input.flatMap(message => typeof message.content === 'string'
      ? [message.content] : message.content.filter(block => block.type === 'input_text').map(block => block.text ?? ''));
    const context = Object.assign({}, ...parts.flatMap(text => {
      try { const value: unknown = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? [value] : []; }
      catch { return []; }
    }));
    if (context.resourceCorrection) {
      const pending = providerState.pendingCorrection;
      assert.ok(pending, 'Only the deliberately invalid NAM reference may trigger a correction.');
      assert.equal(body.text?.format?.name, 'rigstudio_resource_fixes');
      assert.equal(body.text?.format?.strict, true);
      assert.equal(body.tools, undefined, 'Resource correction must not perform another web search.');
      assert.deepEqual(body.prompt_cache_options, { mode: 'explicit' }, 'Reference-only repair disables implicit cache writes.');
      assert.ok(!JSON.stringify(body.input).includes('prompt_cache_breakpoint'), 'A reference patch creates no cache breakpoint.');
      assert.ok(Buffer.byteLength(JSON.stringify(body)) < 50 * 1024, 'Reference-only repair must remain a small request.');
      const repair = context.resourceCorrection as { previousTraceId: string; previousCandidate: { blocks: SmokeBlock[] }; issues: unknown[] };
      assert.ok(repair.previousTraceId && repair.issues.length);
      assert.deepEqual(repair.previousCandidate.blocks.map(block => ({ equipmentId: block.equipmentId, enabled: block.enabled })),
        pending.blocks.map(block => ({ equipmentId: block.equipmentId, enabled: block.enabled })), 'Repair retains selected topology.');
      assert.ok(JSON.stringify(body.text?.format?.schema).includes(pending.alias), 'Correction schema must enumerate the exact allowed reference.');
      providerState.requests.push({ target: pending.target, variant: pending.variant, rejected: false, correction: true });
      providerState.correctedBlocks = pending.blocks;
      providerState.pendingCorrection = undefined;
      return providerEnvelope({ resourceFixes: [{ path: 'blocks[1].resourceId', resourceId: pending.alias }] });
    }
    const prompt = context as { target: string; variant: string; resources: { id: string; name: string }[] };
    assert.ok(['headrush', 'valeton'].includes(prompt.target));
    assert.ok(['internal', 'nam'].includes(prompt.variant));
    const rejected = providerState.rejectRemaining > 0;
    providerState.requests.push({ target: prompt.target, variant: prompt.variant, rejected, correction: false });
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
    if (rejected) {
      providerState.rejectRemaining--;
      return new Response(JSON.stringify({ error: { message: 'Deliberate isolated provider failure.' } }), { status: 503 });
    }
    let alias: string | undefined;
    if (prompt.variant === 'internal') {
      assert.deepEqual(prompt.resources, []);
      providerState.schemas[prompt.target] = JSON.stringify(body.text?.format);
    }
    else {
      const resource = prompt.resources.find(item => item.name === `QA capture actualisée ${prompt.target}`);
      assert.ok(resource, 'Declared fixture capture must pass real AI eligibility.');
      alias = resource.id;
      assert.match(alias, /^NAM_\d+$/, 'Provider selects an exact short alias, not a persisted opaque resource ID.');
      assert.notEqual(alias, resourceId);
      assert.equal(body.text?.format?.name, 'rigstudio_resource_rig');
      assert.equal(body.text?.format?.strict, true);
      assert.ok(JSON.stringify(body.text?.format?.schema).includes(alias), 'Structured choices retain the admitted capture.');
      assert.equal(JSON.stringify(body.text?.format), providerState.schemas[prompt.target], 'Both variants preserve the same response schema cache prefix.');
    }
    const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
    const catalogue = prompt.target === 'valeton' ? valetonGenerationEquipment(pack.template, pack.donors) : headrushEquipment();
    const selected = (id: string) => {
      const model = catalogue.find(item => item.id === id);
      assert.ok(model, `Missing native smoke fixture ${id}`);
      return makeBlock(model);
    };
    const blocks = prompt.target === 'valeton'
      ? prompt.variant === 'internal'
        ? [selected('valeton:2:50331684'), selected('valeton:4:117440576'), selected('valeton:6:436207888')]
        : [selected('valeton:2:50331684'), { ...selected('valeton:3:268435463'), resourceId }]
      : prompt.variant === 'internal'
        ? [selected('headrush:Round Fuzz'), selected('headrush:Amp'), selected('headrush:Cab')]
        : [selected('headrush:Round Fuzz'), { ...selected('headrush:Neural Amp Modeler'), resourceId }];
    if (prompt.target === 'headrush') {
      for (const block of blocks) if ('Doubling' in block.settings) block.settings.Doubling = false;
      const amp = blocks.find(block => block.equipmentId === 'headrush:Amp');
      if (amp) amp.settings.Type = '69 Plexiglas 100W';
    }
    const candidate = { name: prompt.target === 'valeton' ? (prompt.variant === 'internal' ? 'SATINT' : 'SATNAM') : `Satisfaction QA ${prompt.variant}`,
      description: 'Fixture Satisfaction : fuzz devant ampli et baffle. Simulation logicielle, aucune équivalence sonore revendiquée.',
      kind: 'song', tags: ['QA', 'Satisfaction'], notes: 'Réponse déterministe simulée ; aucun appel fournisseur réel.', blocks,
      blockDecisions: blocks.map((_block, blockIndex) => ({ blockIndex,
        reason: 'Ce bloc natif vérifie le parcours de création et la conservation de la chaîne fuzz / amplification.',
        alternatives: [], noAlternativeReason: 'Fixture de non-régression déterministe ; aucune comparaison sonore réalisée.' })) };
    if (alias) {
      const needsCorrection = prompt.target === 'headrush';
      if (needsCorrection) providerState.pendingCorrection = { target: prompt.target, variant: prompt.variant,
        alias, blocks: structuredClone(blocks) };
      const { kind: _kind, ...wireCandidate } = candidate;
      return providerEnvelope({ ...wireCandidate, resourceDecisions: [], moduleResolutions: [], unavailableReason: null,
        blocks: blocks.map(({ id: _id, ...block }) => ({ ...block,
        settings: Object.entries(block.settings).map(([key, value]) => ({ key, value })),
        resourceId: block.resourceId ? needsCorrection ? 'NAM_999999' : alias : null,
      })) });
    }
    return providerEnvelope(candidate);
  }) as typeof fetch;
}

/** No generated result is seeded: the production UI button must create and persist every variant. */
export async function runAdaptationActionsUiSmoke(window: BrowserWindow, _outputDirectory: string): Promise<void> {
  assert.equal(providerState.installed, true, 'Install isolated provider before renderer bootstrap.');
  const directory = await realpath(process.env.RIGSTUDIO_DATA_DIR!);
  const artifacts = await realpath(resolve('artifacts')), inside = relative(artifacts, directory);
  assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
  const source: Rig = { ...newRig(), name: 'Satisfaction QA', kind: 'song',
    description: 'The Rolling Stones — Satisfaction : riff fuzz sec, attaque franche, ampli britannique et baffle.',
    notes: 'Conception synthétique pour vérifier les actions de l’application, pas une qualification audio.',
    blocks: ['dunlop-fuzz-face', 'marshall-jcm800', 'marshall-1960a'].map(id => makeBlock(REFERENCE_CATALOG.find(item => item.id === id)!)) };
  const resource: ToneResource = { id: resourceId, name: 'QA capture ampli + baffle', kind: 'nam', role: 'amp_cab', aiEnabled: true,
    description: 'Ressource synthétique locale utilisée uniquement pour les tests des actions UI.', url: '',
    metadata: { source: 'studio-headrush-inventory', identity: resourceIdentity }, retrievedAt: new Date().toISOString(),
    bindings: [{ target: 'headrush', fileName: 'Neural Amp Modeler/User/QA Satisfaction.nam', confirmed: true },
      { target: 'valeton', slot: 8, confirmed: true }] };
  const report: Record<string, unknown> = { isolatedDirectory: directory, realPreload: true, realDispatcher: true,
    realNativeCompilation: true, generatedResultsSeeded: false, personalDatabaseUsed: false, hardwareWrites: 0,
    paidRequests: 0, provider: 'synthetic deterministic fixture', targets: [] };
  const evaluate = <T>(body: string, value: unknown = null): Promise<T> => window.webContents.executeJavaScript(`(async()=>{
    const fixture=${JSON.stringify(value)};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
    const wait=async(fn,label)=>{for(let n=0;n<600;n++){if(await fn())return;await pause();}throw new Error('Adaptation actions smoke: '+label+'; '+(document.querySelector('.operation-feedback')?.textContent||''));};
    const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const ready=()=>wait(()=>document.querySelector('.app-controls')&&!document.querySelector('.app-controls').disabled,'ready');
    const change=(element,value)=>{if(!element)throw new Error('Missing control');Object.getOwnPropertyDescriptor(element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(element,String(value));element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));};
    const snapshot=()=>window.rigStudio.call('bootstrap');
    const openRig=async(id)=>{await ready();document.querySelector('nav button[data-view=rigs]').click();await frames();change(document.querySelector('.mobile-library select'),id);await wait(()=>document.querySelector('.mobile-library select')?.value===id,'load rig');await frames();};
    const generateButton=()=>document.querySelector('#rig-adaptation .adaptation-actions button.primary');
    ${body}
  })()`);
  const screenshot = async (name: string) => writeFile(join(directory, name), (await window.webContents.capturePage()).toPNG(), { flag: 'wx' });
  const reload = async () => {
    await new Promise<void>(resolveLoaded => { window.webContents.once('did-finish-load', () => resolveLoaded()); window.webContents.reload(); });
    await evaluate('await ready();');
  };
  try {
    const savedSource = await evaluate<Rig>(`
      await ready();const before=await snapshot();
      await window.rigStudio.call('saveSettings',{...before.settings,language:'fr',ownedDevices:['headrush','valeton'],ai:{...before.settings.ai,provider:'openai',openaiModel:'gpt-6-luna',webSearch:false}});
      await window.rigStudio.call('saveResource',fixture.resource);
      return window.rigStudio.call('saveRig',fixture.source);
    `, { source, resource });
    await reload();
    for (const target of ['valeton', 'headrush'] as const) {
      const families = await evaluate<Rig[]>(`
        await openRig(fixture.sourceId);
        change(document.querySelector('#rig-adaptation .adaptation-actions select'),fixture.target);await frames();
        const liveResource=(await snapshot()).resources.find(item=>item.id===fixture.resourceId);
        const refreshedResourceName='QA capture actualisée '+fixture.target;
        await window.rigStudio.call('saveResource',{...liveResource,name:refreshedResourceName});
        const before=(await snapshot()).rigs.filter(item=>item.adaptation?.sourceRigId===fixture.sourceId&&item.adaptation.target===fixture.target);
        if(before.length!==0)throw new Error('Generated results already exist before button click');
        const button=generateButton();
        if(button.disabled||button.textContent.trim()!=='Créer les deux variantes')throw new Error('Create variants button unavailable');
        button.scrollIntoView({block:'center'});await frames();button.click();
        await wait(()=>document.querySelector('.app-controls')?.disabled&&document.querySelector('.ai-progress-backdrop'),'busy overlay and controls lock');
        const busyRect=document.querySelector('.ai-progress-backdrop').getBoundingClientRect();
        if(busyRect.width<=0||busyRect.height<=0||busyRect.bottom<=0||busyRect.top>=window.innerHeight)throw new Error('Busy feedback not visible');
        await wait(async()=>{const state=await snapshot();return state.rigs.filter(item=>item.adaptation?.sourceRigId===fixture.sourceId&&item.adaptation.target===fixture.target).length===2;},'two persisted variants from real click');
        await ready();await frames();
        const cards=Array.from(document.querySelectorAll('.variant-card'));
        if(cards.length!==2||cards.some(card=>!card.querySelector('.variant-name')))throw new Error('Both comparison cards missing');
        if(!document.querySelector('[data-chain-kind="hardware"] .block-capture')?.textContent.includes(refreshedResourceName))throw new Error('Generated NAM uses stale renderer inventory metadata');
        if(!document.querySelector('[data-chain-kind="generic"] .block-card'))throw new Error('Generic chain disappeared after adaptation');
        const family=(await snapshot()).rigs.filter(item=>item.adaptation?.sourceRigId===fixture.sourceId&&item.adaptation.target===fixture.target);
        if(new Set(family.map(item=>item.adaptation.variant)).size!==2||family.some(item=>item.revision<1||!item.generationTrace))throw new Error('Result not saved/traced');
        return family;
      `, { sourceId: savedSource.id, target, resourceId });
      assert.deepEqual(families.map(rig => rig.adaptation!.variant).sort(), ['internal', 'nam']);
      const costs = await evaluate<AIUsageAction[]>("return window.rigStudio.call('aiUsage');");
      const action = costs.find(entry => entry.kind === 'adaptation' && entry.target === target);
      assert.ok(action, 'Both variants must belong to one persisted user action.');
      assert.equal(costs.filter(entry => entry.kind === 'adaptation' && entry.target === target).length, 1);
      assert.equal(action.status, 'completed');
      const expectedAttempts = target === 'headrush' ? 3 : 2;
      assert.equal(action.totals.attempts, expectedAttempts);
      assert.equal(action.totals.inputTokens, expectedAttempts * 12000);
      assert.equal(action.totals.outputTokens, expectedAttempts * 2000);
      assert.equal(action.totals.reasoningTokens, expectedAttempts * 1500, 'Reasoning is already part of output.');
      assert.equal(action.totals.cacheWrite30mTokens, expectedAttempts * 8000);
      assert.equal(action.totals.costStatus, 'estimated');
      assert.ok(Math.abs(action.totals.knownEstimatedUsd - expectedAttempts * 0.00231) < 1e-10);
      assert.deepEqual(action.attempts.map(attempt => attempt.variant).sort(), target === 'headrush' ? ['internal', 'nam', 'nam'] : ['internal', 'nam']);
      assert.equal(action.totals.rejectedAttempts, target === 'headrush' ? 1 : 0, 'Rejected reference attempt is billed in its original action.');
      const captured = families.find(rig => rig.adaptation!.variant === 'nam')!;
      assert.equal(captured.blocks[1].resourceId, resourceId, 'Alias is resolved exactly before persistence and native compilation.');
      if (target === 'headrush') {
        assert.ok(providerState.correctedBlocks, 'Reference correction mock must have run.');
        const musical = (block: SmokeBlock) => ({ equipmentId: block.equipmentId, enabled: block.enabled,
          // RigStudio calibrates the input of measured captures itself, after the repair.
          settings: Object.fromEntries(Object.entries(block.settings).filter(([name]) => name !== 'CalibrateInput')), resourceId: block.resourceId });
        assert.deepEqual(captured.blocks.map(musical), providerState.correctedBlocks.map(musical),
          'Reference repair must preserve every selected model, setting, activation and capture.');
      }
      await evaluate(`
        await wait(()=>document.querySelector('[data-ai-usage-latest]'),'latest action cost visible');
        const summary=document.querySelector('[data-ai-usage-latest]');
        if(!summary.textContent.includes('USD')&&!summary.textContent.includes('$'))throw new Error('Latest cost has no currency');
      `);
      for (const rig of families) {
        assert.notEqual(rig.id, savedSource.id);
        const trace = JSON.parse(await readFile(join(directory, 'generation-traces', `${rig.generationTrace!.id}.json`), 'utf8')) as {
          status: string; validation: { native: boolean }; target: string; variant: string;
        };
        assert.equal(trace.status, 'accepted'); assert.equal(trace.validation.native, true);
        assert.equal(trace.target, target); assert.equal(trace.variant, rig.adaptation!.variant);
      }
      const favorites = await evaluate<{ preferredId: string; history: unknown[] }>(`
        for(const variant of ['nam','internal']){
          const card=document.querySelector('.variant-card[data-variant="'+variant+'"]');
          const button=card.querySelector('.variant-actions .text-button');
          if(button.disabled)throw new Error('New preference incorrectly disabled');
          button.click();await ready();
          await wait(()=>card.querySelector('.preferred-badge'),'preferred badge');
          const family=(await snapshot()).rigs.filter(item=>item.adaptation?.sourceRigId===fixture.sourceId&&item.adaptation.target===fixture.target);
          if(family.filter(item=>item.adaptation.preferred).length!==1||family.find(item=>item.adaptation.preferred).adaptation.variant!==variant)throw new Error('Preference not persisted uniquely');
        }
        const preferred=(await snapshot()).rigs.find(item=>item.adaptation?.sourceRigId===fixture.sourceId&&item.adaptation.target===fixture.target&&item.adaptation.preferred);
        await openRig(preferred.id);
        document.querySelector('.rig-heading .toolbar button.secondary').click();
        await wait(()=>document.querySelector('.export-history'),'history mounted');
        const history=document.querySelector('.export-history');history.open=true;
        await wait(()=>history.textContent.includes('Aucun export enregistré pour cette version.'),'export history resolved through preload');
        if(history.textContent.includes('Action inconnue'))throw new Error('History rejected by preload');
        const records=await window.rigStudio.call('exportHistory',{rigId:preferred.id});
        if(!Array.isArray(records)||records.length)throw new Error('Unexpected synthetic export history');
        document.querySelector('.modal > header button').click();await wait(()=>!document.querySelector('.modal'),'close export');
        document.querySelector('.variant-comparison').scrollIntoView({block:'start'});await frames();
        return {preferredId:preferred.id,history:records};
      `, { sourceId: savedSource.id, target });
      const current = await evaluate<{ rigs: Rig[] }>('return snapshot();');
      assert.deepEqual(current.rigs.find(rig => rig.id === savedSource.id), savedSource, 'Generic source changed.');
      (report.targets as unknown[]).push({ target, buttonClickCreated: families.map(rig => ({ id: rig.id, variant: rig.adaptation!.variant,
        traceId: rig.generationTrace!.id, revision: rig.revision })), favorites, nativeValidation: true, busyVisibleAndControlsLocked: true,
        costActionId: action.id, knownEstimatedUsd: action.totals.knownEstimatedUsd, attempts: action.totals.attempts });
      await screenshot(`${target}-generated-and-preferred.png`);
    }
    report.inheritedSettings = await evaluate(`
      const state=await snapshot();
      const original=state.rigs.find(item=>item.adaptation?.sourceRigId===fixture.sourceId&&item.adaptation.target==='valeton'&&item.adaptation.variant==='nam');
      const index=original.blocks.findIndex(block=>block.equipmentId.startsWith('valeton:3:'));
      const sparse=structuredClone(original);sparse.blocks[index].settings={};
      const resolved=await window.rigStudio.call('resolveValetonSettings',{rig:sparse});
      if(Object.keys(resolved.blocks[index].settings).length!==6||resolved.blocks[index].settings['0']!==original.blocks[index].settings['0'])throw new Error('Inherited values not resolved through preload');
      const after=(await snapshot()).rigs.find(item=>item.id===original.id);
      if(JSON.stringify(after)!==JSON.stringify(original))throw new Error('Read-only resolution unexpectedly saved edits');
      return {rigId:original.id,parameterCount:6,realPreload:true,databaseUnchanged:true};
    `, { sourceId: savedSource.id });
    const beforeFailure = await evaluate<{ rigs: Rig[] }>('return snapshot();');
    providerState.rejectRemaining = 2;
    report.visibleFailure = await evaluate(`
      await openRig(fixture.sourceId);change(document.querySelector('#rig-adaptation .adaptation-actions select'),'valeton');await frames();
      generateButton().scrollIntoView({block:'center'});await frames();generateButton().click();
      await wait(()=>document.querySelector('.operation-feedback')?.textContent.includes('Aucune variante utilisable'),'provider failure visible');
      await ready();await frames();
      const notification=document.querySelector('.operation-feedback'),rect=notification.getBoundingClientRect();
      if(rect.top<0||rect.bottom>window.innerHeight||rect.left<0||rect.right>window.innerWidth)throw new Error('Failure notice outside viewport');
      const state=await snapshot();
      const family=state.rigs.filter(item=>item.adaptation?.sourceRigId===fixture.sourceId);
      if(family.length!==4)throw new Error('Failed generation overwrote or added results');
      return {visible:true,text:notification.textContent,rect:{top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right},variantCount:family.length};
    `, { sourceId: savedSource.id });
    const afterFailure = await evaluate<{ rigs: Rig[] }>('return snapshot();');
    assert.deepEqual(afterFailure.rigs, beforeFailure.rigs, 'Deliberate provider failure changed saved library.');
    const costsBeforeReload = await evaluate<AIUsageAction[]>("return window.rigStudio.call('aiUsage');");
    assert.equal(costsBeforeReload.length, 3, 'A user action includes every variant, not one row per variant.');
    const failedAction = costsBeforeReload.find(action => action.status === 'failed');
    assert.ok(failedAction, 'Failed paid/unknown attempts remain visible.');
    assert.equal(failedAction.totals.attempts, 2);
    assert.equal(failedAction.totals.costStatus, 'unknown');
    assert.equal(failedAction.totals.unknownCostAttempts, 2);
    assert.ok(failedAction.attempts.every(attempt => attempt.estimatedUsd === null));
    assert.ok(!JSON.stringify(costsBeforeReload).includes(SYNTHETIC_KEY), 'Usage IPC must not expose credentials.');
    await screenshot('provider-failure-visible.png');
    await reload();
    const final = await evaluate<{ rigs: Rig[] }>('return snapshot();');
    assert.deepEqual(final.rigs, afterFailure.rigs, 'Reload lost persistent results.');
    const costsAfterReload = await evaluate<AIUsageAction[]>("return window.rigStudio.call('aiUsage');");
    assert.deepEqual(costsAfterReload, costsBeforeReload, 'Reload lost action costs or changed unknown usage.');
    report.aiUsage = { actions: costsAfterReload.length, knownSuccessfulActions: 2,
      variantsPerAction: 2, estimatedUsdValeton: 0.00462, estimatedUsdHeadRushWithCorrection: 0.00693,
      referenceCorrectionIncluded: true, aliasesPersistAsCanonicalIds: true, selectedChainPreserved: true,
      failedCostsRemainUnknown: true, reloadPreserved: true, credentialsExposed: false };
    await evaluate(`
      document.querySelector('nav button[data-view=settings]').click();await frames();
      await wait(()=>document.querySelector('[data-ai-usage]'),'AI cost history mounted');
      document.querySelector('[data-ai-usage]').scrollIntoView({block:'start'});await frames();
      const history=document.querySelector('[data-ai-usage]');
      if(!/inconnu|incompl|indisponible/i.test(history.textContent))throw new Error('Unknown cost not explained in visible history');
    `);
    await screenshot('ai-cost-history.png');
    assert.equal(providerState.requests.length, 7); assert.equal(providerState.requests.filter(request => request.rejected).length, 2);
    assert.equal(providerState.requests.filter(request => request.correction).length, 1);
    assert.equal(providerState.pendingCorrection, undefined);
    assert.equal(providerState.unexpectedRequests, 0);
    report.reloadPreserved = true; report.success = true;
  } catch (error) {
    report.success = false; report.error = error instanceof Error ? error.message : String(error);
    await screenshot('failure.png'); throw error;
  } finally {
    report.providerRequests = providerState.requests; report.unexpectedNetworkRequests = providerState.unexpectedRequests;
    await writeFile(join(directory, 'adaptation-actions-ui-smoke.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  }
}
