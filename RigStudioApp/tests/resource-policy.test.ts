import test from 'node:test';
import { withDecisions } from './ai-fixtures.js';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { newRig, makeBlock, type Rig, type ToneResource, type Equipment } from '../src/domain.js';
import { resourceRole, resourceIsAIEnabled, equipmentResourceKind, resourceInstalledForTarget, resourceUsableForBlock,
  resourceEligibleForAI, generationResourcePolicy, assertResourceChain, validateGeneratedResourcePolicy } from '../src/resource-policy.js';
import { generateRig } from '../electron/ai.js';
import { headrushBinding, headrushEquipment } from '../electron/headrush.js';
import { composeValetonPrst, decodeValetonPrst, valetonGenerationEquipment, validatePrst, localDeviceEquipment } from '../electron/devices.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';

const now='2026-10-23T12:00:00.000Z';
const resource=(options:Partial<ToneResource>={}):ToneResource=>({id:'tone3000:101',url:'https://www.tone3000.com/tones/amp-101',
  name:'Ampli choisi',description:'Capture proposée pour ce son.',kind:'nam',role:'amp',aiEnabled:true,
  metadata:{},retrievedAt:now,bindings:[],...options});
const ir=()=>resource({id:'tone3000:102',url:'https://www.tone3000.com/tones/cab-102',name:'Baffle choisi',kind:'ir',role:'cab'});
const block=(id:string,resourceId?:string,enabled=true)=>({...makeBlock(REFERENCE_CATALOG.find(item=>item.id===id)!),resourceId,enabled});
const rig=(blocks:Rig['blocks']):Rig=>({...newRig(),name:'POLICY',description:'British crunch',blocks});
const decision=(stage:'amp'|'cab',id:string)=>({stage,reason:'Ce modèle interne correspond au grain précis demandé pour cette proposition.',consideredResourceIds:[id]});
const nativeEquipment=headrushEquipment();
const nativeBlock=(id:string,resourceId?:string,enabled=true)=>({...makeBlock(nativeEquipment.find(item=>item.id===`headrush:${id}`)!),resourceId,enabled});
const installed=(item:ToneResource):ToneResource=>({...item,bindings:[{target:'headrush',confirmed:true,fileName:item.kind==='nam'?'Neural Amp Modeler/User/amp.nam':'Impulse Responses/cab.wav'}]});

test('role is explicit or legacy metadata; unknown names never imply an amp or cabinet',()=>{
  assert.equal(resourceRole(resource({role:undefined,metadata:{gearType:'amp_cab'}})),'amp_cab');
  assert.equal(resourceRole(resource({role:'unknown',metadata:{gearType:'amp_cab'}})),'unknown');
  assert.equal(resourceRole(resource({role:undefined,name:'Best full combo Marshall 4x12',metadata:{}})),'unknown');
  assert.equal(resourceIsAIEnabled(resource({aiEnabled:undefined})),true);
  assert.equal(resourceIsAIEnabled(resource({aiEnabled:false})),false);
});

test('ambiguous Valeton observation excludes only that adaptation without erasing resource choices elsewhere',()=>{
  const item=installed(resource({role:'amp_cab',metadata:{valetonObservation:{status:'observed-ambiguous'}}}));
  item.bindings.push({target:'valeton',slot:8,confirmed:true});
  assert.equal(resourceEligibleForAI(item,'valeton'),false);
  assert.equal(resourceEligibleForAI(item,'headrush'),true);
  assert.equal(resourceIsAIEnabled(item),true);
});

test('player identities follow observed catalogues rather than labels',()=>{
  const gear=headrushEquipment();
  for(const id of ['headrush:Neural Amp Modeler','headrush:Neural Amp Modeler 2']){
    assert.ok(gear.find(item=>item.id===id));assert.equal(equipmentResourceKind({id}),'nam');
  }
  for(const id of ['headrush:IR','headrush:IR 2','headrush:IR (1024)','headrush:IR (1024) 2']){
    assert.ok(gear.find(item=>item.id===id));assert.equal(equipmentResourceKind({id}),'ir');
  }
  assert.equal(equipmentResourceKind({id:'headrush:Amp'}),undefined);
  assert.equal(equipmentResourceKind({id:'headrush:Impulse Response'}),undefined);
  assert.equal(equipmentResourceKind({id:'valeton:3:268435475'}),'nam');
  assert.equal(equipmentResourceKind({id:'valeton:6:168820755'}),'ir');
  assert.equal(equipmentResourceKind({id:'valeton:3:251658240'}),undefined);
});

test('AI eligibility requires role, opt-in and confirmed compatible native location',()=>{
  assert.equal(resourceEligibleForAI(resource(),'reference'),true);
  assert.equal(resourceEligibleForAI(resource(),'headrush'),false);
  const nam=resource({bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/amp.nam',confirmed:true}]});
  assert.equal(resourceEligibleForAI(nam,'headrush'),true);
  assert.equal(resourceEligibleForAI({...nam,aiEnabled:false},'headrush'),false);
  assert.equal(resourceEligibleForAI({...nam,role:'unknown'},'headrush'),false);
  assert.equal(resourceInstalledForTarget({...nam,bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/../bad.nam',confirmed:true}]},'headrush'),false);
  assert.equal(resourceEligibleForAI(resource({bindings:[{target:'valeton',slot:20,confirmed:true}]}),'valeton'),true);
  assert.equal(resourceEligibleForAI(resource({bindings:[{target:'valeton',slot:0,confirmed:true}]}),'valeton'),false);
  assert.equal(resourceEligibleForAI(nam,'tone3000'),false);
  assert.equal(resourceUsableForBlock({...nam,aiEnabled:false},{id:'headrush:Neural Amp Modeler'},{requireInstalled:true}),true);
  assert.equal(resourceUsableForBlock(nam,{id:'headrush:Amp'}),false);
  assert.equal(resourceUsableForBlock(nam,{id:'tone3000:nam'}),false);
});

test('combo capture blocks another active cabinet/IR and NAM replaces internal amp, but not drive',()=>{
  const combo=resource({role:'amp_cab'}),amp=resource();
  assert.throws(()=>assertResourceChain(rig([block('nam-player',combo.id),block('ir-loader',ir().id)]),[combo,ir()],REFERENCE_CATALOG),/contient déjà le baffle/);
  assert.throws(()=>assertResourceChain(rig([block('nam-player',combo.id),block('marshall-1960a')]),[combo],REFERENCE_CATALOG),/contient déjà le baffle/);
  assert.doesNotThrow(()=>assertResourceChain(rig([block('nam-player',combo.id),block('marshall-1960a',undefined,false)]),[combo],REFERENCE_CATALOG));
  assert.throws(()=>assertResourceChain(rig([block('nam-player',amp.id),block('marshall-jcm800')]),[amp],REFERENCE_CATALOG),/déjà l’amplificateur/);
  assert.doesNotThrow(()=>assertResourceChain(rig([block('nam-player',amp.id),block('ibanez-ts808'),block('ir-loader',ir().id)]),[amp,ir()],REFERENCE_CATALOG));
  assert.doesNotThrow(()=>assertResourceChain(rig([block('nam-player',amp.id),block('marshall-1960a')]),[{...amp,role:'unknown'}],REFERENCE_CATALOG));
});

test('internal and capture choices have equal standing; optional comparisons remain validated',()=>{
  const amp=installed(resource()),cab=installed(ir()),design=rig([nativeBlock('Amp'),nativeBlock('Cab')]);
  const policy=generationResourcePolicy([amp,cab,installed(resource({id:'disabled',aiEnabled:false})),installed(resource({id:'unknown',role:'unknown'}))],nativeEquipment,'headrush');
  assert.deepEqual(policy.ampCandidates.map(item=>item.id),[amp.id]);
  assert.deepEqual(policy.cabCandidates.map(item=>item.id),[cab.id]);
  assert.deepEqual(validateGeneratedResourcePolicy(design,[amp,cab],nativeEquipment,'headrush',undefined),[]);
  assert.throws(()=>validateGeneratedResourcePolicy(design,[amp,cab],nativeEquipment,'headrush',[decision('amp','invented')]),/Décision de ressource IA invalide/);
  const notes=validateGeneratedResourcePolicy(design,[amp,cab],nativeEquipment,'headrush',[decision('amp',amp.id),decision('cab',cab.id)]);
  assert.equal(notes.length,2);assert.match(notes.join('\n'),/Ampli choisi/);
  assert.deepEqual(validateGeneratedResourcePolicy(rig([nativeBlock('Neural Amp Modeler',amp.id),nativeBlock('IR',cab.id)]),[amp,cab],nativeEquipment,'headrush',undefined),[]);
  assert.doesNotThrow(()=>validateGeneratedResourcePolicy(rig([nativeBlock('Neural Amp Modeler',amp.id)]),[amp,cab],nativeEquipment,'headrush',undefined));
});

test('unchecked/unknown resource can stay manually attached but cannot be newly selected or activated by AI',()=>{
  for(const selected of [installed(resource({aiEnabled:false})),installed(resource({role:'unknown'}))]){
    const active=rig([nativeBlock('Neural Amp Modeler',selected.id)]),inactive=rig([nativeBlock('Neural Amp Modeler',selected.id,false)]);
    assert.throws(()=>validateGeneratedResourcePolicy(active,[selected],nativeEquipment,'headrush',undefined),/exclue/);
    assert.doesNotThrow(()=>validateGeneratedResourcePolicy(active,[selected],nativeEquipment,'headrush',undefined,active));
    assert.throws(()=>validateGeneratedResourcePolicy(active,[selected],nativeEquipment,'headrush',undefined,inactive),/exclue/);
    assert.doesNotThrow(()=>validateGeneratedResourcePolicy(inactive,[selected],nativeEquipment,'headrush',undefined,active));
    const duplicate=rig([nativeBlock('Neural Amp Modeler',selected.id),nativeBlock('Neural Amp Modeler',selected.id)]);
    assert.throws(()=>validateGeneratedResourcePolicy(duplicate,[selected],nativeEquipment,'headrush',undefined,active),/exclue/);
    const twoStates=rig([nativeBlock('Neural Amp Modeler',selected.id),nativeBlock('Neural Amp Modeler',selected.id,false)]);
    const reversed=rig([nativeBlock('Neural Amp Modeler',selected.id,false),nativeBlock('Neural Amp Modeler',selected.id)]);
    assert.doesNotThrow(()=>validateGeneratedResourcePolicy(reversed,[selected],nativeEquipment,'headrush',undefined,twoStates));
  }
  assert.throws(()=>validateGeneratedResourcePolicy(rig([nativeBlock('Neural Amp Modeler')]),[],nativeEquipment,'headrush',undefined),/nouveau bloc NAM\/IR/);
});

test('a known cabinet NAM is considered when a compatible NAM player is available',()=>{
  const cabinet=installed(resource({role:'cab'}));
  const policy=generationResourcePolicy([cabinet],nativeEquipment,'headrush');
  assert.deepEqual(policy.ampCandidates,[]);
  assert.deepEqual(policy.cabCandidates.map(item=>item.id),[cabinet.id]);
  const internal=rig([nativeBlock('Amp'),nativeBlock('Cab')]);
  assert.doesNotThrow(()=>validateGeneratedResourcePolicy(internal,[cabinet],nativeEquipment,'headrush',undefined));
  assert.doesNotThrow(()=>validateGeneratedResourcePolicy(internal,[cabinet],nativeEquipment,'headrush',[decision('cab',cabinet.id)]));
  const selected=rig([nativeBlock('Amp'),nativeBlock('Neural Amp Modeler',cabinet.id)]);
  assert.doesNotThrow(()=>validateGeneratedResourcePolicy(selected,[cabinet],nativeEquipment,'headrush',undefined));
  assert.deepEqual(generationResourcePolicy([cabinet],nativeEquipment.filter(item=>!equipmentResourceKind(item)),'headrush').cabCandidates,[]);
});

test('manual HeadRush and GP150 exports enforce known combo semantics without treating unchecked as a ban',async()=>{
  const nam=resource({role:'amp_cab',aiEnabled:false,bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/amp.nam',confirmed:true},{target:'valeton',slot:4,confirmed:true}]});
  const hr=headrushEquipment(),hrBlock=(id:string)=>makeBlock(hr.find(item=>item.id===id)!);
  const native=rig([{...hrBlock('headrush:Neural Amp Modeler'),resourceId:nam.id},hrBlock('headrush:Cab')]);
  assert.throws(()=>headrushBinding(native,[nam]),/contient déjà le baffle/);
  native.blocks[1].enabled=false;assert.doesNotThrow(()=>headrushBinding(native,[nam]));
  const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const gear=valetonGenerationEquipment(pack.template,pack.donors),source=decodeValetonPrst(pack.template);
  const nativeNam=gear.find(item=>item.id==='valeton:3:268435459')!,nativeCab=gear.find(item=>item.id==='valeton:6:436207904')!;
  assert.ok(nativeNam);assert.ok(nativeCab);
  const candidate={...source,name:'COMBO',blocks:[{...makeBlock(nativeNam),resourceId:nam.id},makeBlock(nativeCab)]};
  const donors=pack.donors.map(item=>Buffer.from(item.dataBase64,'base64'));
  const before=Buffer.from(pack.template);
  assert.throws(()=>composeValetonPrst(candidate,pack.template,{resources:[nam]},donors),/contient déjà le baffle/);
  candidate.blocks[1].enabled=false;
  assert.ok(validatePrst(composeValetonPrst(candidate,pack.template,{resources:[nam]},donors)));
  assert.deepEqual(pack.template,before);
});

test('sound, genre and song design ignore local captures and reject resource selections',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-resource-ai-'));
  const prior={fetch:globalThis.fetch,config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE,key:process.env.OPENAI_API_KEY};
  try{
    process.env.FRETWISE_CONFIG_DIR=directory;process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(directory,'secret.json');delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory,'rig-ai.json'),JSON.stringify({mode:'openai',openai_model:'fixture-model',web_search:false}));
    writeFileSync(join(directory,'secret.json'),JSON.stringify({OPENAI_API_KEY:'synthetic-resource-policy-key'}));
    const selected=resource({role:'amp_cab',metadata:{opaque:'PRIVATE MODEL PAYLOAD'},localFile:{sha256:'a'.repeat(64),byteLength:100,fileName:'private.nam',format:'nam'}});
    const disabled=resource({id:'tone3000:103',url:'https://www.tone3000.com/tones/excluded-103',name:'DO NOT SELECT',aiEnabled:false});
    let candidate:unknown=rig([block('marshall-jcm800'),block('marshall-1960a')]);
    globalThis.fetch=(async(_url,options)=>{
      const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
      assert.deepEqual(prompt.resources,[]);
      assert.deepEqual(prompt.resourcePolicy.ampCandidateIds,[]);
      assert.deepEqual(prompt.retainedResources,[]);
      assert.ok(!request.input[0].content.includes('PRIVATE MODEL PAYLOAD'));
      assert.ok(!request.input[0].content.includes('private.nam'));
      assert.deepEqual(prompt.excludedResources,[]);
      assert.ok(prompt.equipment.every((item:Equipment)=>!equipmentResourceKind(item)));
      assert.match(request.instructions,/Étape 1 : conception musicale indépendante/);
      return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(candidate))}]}]}));
    }) as typeof fetch;
    for(const kind of ['sound','genre','song'] as const){
      const generated=await generateRig({description:'Son britannique demandé',kind,target:'reference'},[selected,disabled],REFERENCE_CATALOG);
      assert.equal(generated.blocks[0].equipmentId,'marshall-jcm800');
      assert.equal(generated.blocks[0].resourceId,undefined);
    }
    candidate=rig([block('nam-player',selected.id)]);
    await assert.rejects(generateRig({description:'Son britannique',kind:'sound'},[selected,disabled],REFERENCE_CATALOG),/inconnu|absent|catalogue/i);
    candidate=rig([block('marshall-jcm800',selected.id)]);
    await assert.rejects(generateRig({description:'Son britannique',kind:'song'},[selected,disabled],REFERENCE_CATALOG),/ressource|inconnu|NAM\/IR/i);
  }finally{
    globalThis.fetch=prior.fetch;
    for(const [key,value]of [['FRETWISE_CONFIG_DIR',prior.config],['FRETWISE_RIG_AI_SECRETS_FILE',prior.secrets],['OPENAI_API_KEY',prior.key]]){if(value===undefined)delete process.env[key!];else process.env[key!]=value;}
    rmSync(directory,{recursive:true,force:true});
  }
});

test('native HeadRush and GP150 adaptations prioritize only confirmed locations and compile known NAM/IR records',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-native-resource-ai-'));
  const prior={fetch:globalThis.fetch,config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE,key:process.env.OPENAI_API_KEY};
  try{
    process.env.FRETWISE_CONFIG_DIR=directory;process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(directory,'secret.json');delete process.env.OPENAI_API_KEY;
    writeFileSync(join(directory,'rig-ai.json'),JSON.stringify({mode:'openai',openai_model:'fixture-model',web_search:false}));
    writeFileSync(join(directory,'secret.json'),JSON.stringify({OPENAI_API_KEY:'synthetic-native-resource-key'}));
    const amp=resource({bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/amp.nam',confirmed:true},{target:'valeton',slot:4,confirmed:true}]});
    const cab={...ir(),bindings:[{target:'headrush' as const,fileName:'Impulse Responses/cab.wav',confirmed:true},{target:'valeton' as const,slot:6,confirmed:true}]};
    const absent=resource({id:'tone3000:103',url:'https://www.tone3000.com/tones/unconfirmed-103',name:'NOT INSTALLED'});
    const pack=await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
    const hr=headrushEquipment(),gp=valetonGenerationEquipment(pack.template,pack.donors);
    for(const target of ['headrush','valeton'] as const){
      const equipment=target==='headrush'?hr:gp;
      const namId=target==='headrush'?'headrush:Neural Amp Modeler':'valeton:3:268435459';
      const irId=target==='headrush'?'headrush:IR':'valeton:6:168820741';
      const source=target==='valeton'?decodeValetonPrst(pack.template):rig([]);
      const candidate=rig([{...makeBlock(equipment.find(item=>item.id===namId)!),resourceId:amp.id},
        {...makeBlock(equipment.find(item=>item.id===irId)!),resourceId:cab.id}]);
      globalThis.fetch=(async(_url,options)=>{
        const request=JSON.parse(String(options?.body)),prompt=JSON.parse(request.input[0].content);
        assert.equal(prompt.target,target);assert.equal(prompt.resourcePolicy.installedOnly,true);
        assert.deepEqual(prompt.resources.map((item:ToneResource)=>({id:item.id,name:item.name})),
          [{id:'NAM_001',name:amp.name},{id:'IR_001',name:cab.name}]);
        assert.deepEqual(prompt.resourcePolicy.ampCandidateIds,['NAM_001']);
        assert.deepEqual(prompt.resourcePolicy.cabCandidateIds,['IR_001']);
        assert.ok(prompt.excludedResources.some((item:{name:string;excludedReasons?:string[];exclusionRef?:number})=>item.name==='NOT INSTALLED'&&(item.excludedReasons??prompt.resourceDefinitions[item.exclusionRef!].excludedReasons).includes('installation-not-confirmed')));
        const wire={...candidate,blocks:candidate.blocks.map((block,index)=>({...block,resourceId:index===0?'NAM_001':'IR_001'}))};
        return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(wire))}]}]}));
      }) as typeof fetch;
      const generated=await generateRig({description:'Adapter le son avec les captures disponibles',kind:'genre',target,rig:source},[amp,cab,absent],localDeviceEquipment(),[],undefined,target==='valeton'?pack.donors:[]);
      assert.deepEqual(generated.blocks.map(item=>item.resourceId),[amp.id,cab.id]);
      if(target==='headrush')assert.doesNotThrow(()=>headrushBinding(generated,[amp,cab]));
      else assert.ok(validatePrst(composeValetonPrst(generated,pack.template,{resources:[amp,cab]},pack.donors.map(item=>Buffer.from(item.dataBase64,'base64')))));
    }
  }finally{
    globalThis.fetch=prior.fetch;
    for(const [key,value]of [['FRETWISE_CONFIG_DIR',prior.config],['FRETWISE_RIG_AI_SECRETS_FILE',prior.secrets],['OPENAI_API_KEY',prior.key]]){if(value===undefined)delete process.env[key!];else process.env[key!]=value;}
    rmSync(directory,{recursive:true,force:true});
  }
});
