import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildReferenceNamResources } from '../scripts/reference-nam-bank.js';
import mapping from '../resources/reference-nams/headrush-2026-10-24.json' with { type: 'json' };
import { Store } from '../electron/store.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { composeValetonPrst, decodeValetonPrst, localDeviceEquipment, valetonGenerationEquipment } from '../electron/devices.js';
import { headrushEquipment, prepareHeadrushBinding } from '../electron/headrush.js';
import { configureAISettings, configureGenerationTracing, generateRig } from '../electron/ai.js';
import { buildAIContext } from '../electron/ai-context.js';
import { generationResourcePolicy } from '../src/resource-policy.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, newRig } from '../src/domain.js';
import type { GenerationTrace } from '../electron/generation-trace.js';
import { withDecisions } from './ai-fixtures.js';

test('newly imported JCM800 and AC30 are proposed to both adaptation providers with exact paths/slots and no cabinet', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-nam-adaptation-')),path=join(directory,'library.sqlite');
  const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const headrush=headrushEquipment(),valeton=valetonGenerationEquipment(pack.template,pack.donors);
  const equipment=[...REFERENCE_CATALOG,...localDeviceEquipment(),...headrush];
  const running=new Store(path,equipment),importer=new Store(path,equipment),previous=globalThis.fetch;
  const traces:GenerationTrace[]=[];
  configureAISettings({settings:()=>({language:'fr',revision:0,ownedDevices:['headrush','valeton'],
    ai:{provider:'openai',openaiModel:'synthetic-test',anthropicModel:'unused',webSearch:false}}),key:()=> 'fixture-only-key'});
  configureGenerationTracing(async trace=>{traces.push(trace);});
  try {
    await running.initialize();assert.equal(running.listResources().length,0);
    await importer.initialize();
    const resources=buildReferenceNamResources().filter(item=>[8,9].includes(Number((item.metadata.userDeclaration as {number:number}).number)))
      .map(item=>{
        const number=(item.metadata.userDeclaration as {number:number}).number;
        const observed=mapping.entries.find(entry=>entry.number===number)!;
        assert.equal(observed.files.length,1);
        // Synthetic installation fixture reuses exact manifest names. No actual device call.
        return {...item,bindings:item.bindings.map(binding=>binding.target==='headrush'
          ?{...binding,confirmed:true,fileName:observed.files[0].fileName}:binding)};
      });
    importer.saveResources(resources);
    for(const [index,resource] of resources.entries()) for(const target of ['headrush','valeton'] as const) {
      const slot=index+8,catalogue=target==='headrush'?headrush:valeton;
      const source={...newRig(),name:slot===8?'Back in Black':'Vox AC30 chime',description:slot===8?'Marshall JCM800 crunch':'VOX AC30 Top Boost edge of breakup',
        native:decodeValetonPrst(pack.template).native,
        blocks:[makeBlock(REFERENCE_CATALOG.find(model=>model.id===(slot===8?'marshall-jcm800':'vox-ac30'))!)]};
      const namId=target==='headrush'?'headrush:Neural Amp Modeler':`valeton:3:${0x10000000+slot-1}`;
      let providerError:unknown;
      globalThis.fetch=(async(_url,options)=>{
        try {
        const body=JSON.parse(String(options?.body)),context=JSON.parse(body.input[0].content);
        assert.equal(context.stage,'device-adaptation');assert.equal(context.variant,'nam');
        const offered=context.resources.find((item:{name:string})=>item.name===resource.name);
        assert.ok(offered,'The freshly imported exact named capture remains offered');
        assert.match(offered.id,/^NAM_\d+$/);assert.notEqual(offered.id,resource.id);
        assert.ok(context.resourcePolicy.ampCandidateIds.includes(offered.id));
        // GP-150 donor proves the NAM loader layout; hydration binds the resource's
        // confirmed slot even when the donor used another slot of that same loader.
        const model=catalogue.find(model=>model.id===namId)??catalogue.find(model=>model.id.startsWith('valeton:3:'));
        const block={...makeBlock(model!),resourceId:offered.id};
        if(target==='headrush')block.settings={Doubling:false};
        return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions({
          name:slot===8?'BIBNAM':'AC30NAM',description:source.description,tags:[],notes:'Synthetic regression, no listening qualification.',blocks:[block],
        }))}]}]}));
        } catch(error) {providerError=error;throw error;}
      }) as typeof fetch;
      const result=await generateRig({description:source.description,kind:'sound',target,variant:'nam',rig:source},
        running.listResources(),equipment,[],undefined,pack.donors).catch(error=>{throw providerError??error;});
      assert.equal(result.blocks.filter(block=>block.enabled).length,1);
      assert.equal(result.blocks[0].resourceId,resource.id);
      if(target==='headrush') {
        const binding=prepareHeadrushBinding(result,running.listResources()).binding as {blocks:{files?:Record<string,string>}[]};
        assert.equal(binding.blocks.length,1);
        assert.ok(Object.values(binding.blocks[0].files??{}).includes(resource.bindings.find(binding=>binding.target==='headrush')!.fileName!));
      } else {
        const bytes=composeValetonPrst(result,pack.template,{resources:running.listResources(),name:result.name,slot:105},pack.donors.map(item=>Buffer.from(item.dataBase64,'base64')));
        assert.deepEqual(decodeValetonPrst(bytes).blocks.filter(block=>block.enabled).map(block=>block.equipmentId),[namId]);
      }
    }
    assert.equal(traces.length,4);assert.ok(traces.every(trace=>trace.status==='accepted'));
    const generic=buildAIContext({description:'Back in Black',kind:'song',target:'reference',language:'fr',resources:running.listResources(),equipment});
    assert.deepEqual(generic.manifest.resources,[]);
    const jcm=importer.listResources().find(item=>item.id===resources[0].id)!;
    importer.saveResource({...jcm,aiEnabled:false});
    const available=generationResourcePolicy(running.listResources(),headrush,'headrush');
    assert.ok(!available.ampCandidates.some(item=>item.id===jcm.id),'External opt-out remains authoritative');
    assert.ok(available.ampCandidates.some(item=>item.id===resources[1].id));
  } finally {
    globalThis.fetch=previous;configureAISettings(undefined);configureGenerationTracing(undefined);
    running.close();importer.close();rmSync(directory,{recursive:true,force:true});
  }
});
