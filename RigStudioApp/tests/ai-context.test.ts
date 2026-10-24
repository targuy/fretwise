import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAIContext,packEquipment,contentHash,requiredEquipmentChoices } from '../electron/ai-context.js';
import { headrushEquipment } from '../electron/headrush.js';
import type { ToneResource } from '../src/domain.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock,newRig } from '../src/domain.js';

const resources:ToneResource[]=Array.from({length:427},(_,index)=>({id:`test-resource-${index}`,name:`Capture ${index}`,kind:index<37?'nam':'ir',
  description:index<127?'':'Fichier listé sur le HeadRush Core ; contenu sonore non analysé.',role:index<127?'unknown':'cab',aiEnabled:true,
  url:'',retrievedAt:'2026-10-23T12:00:00.000Z',metadata:{source:'observed-device-inventory',confidence:'unqualified'},
  bindings:[{target:'headrush',confirmed:true,fileName:index<37?`Neural Amp Modeler/User/model-${index}.nam`:`Impulse Responses/cab-${index}.wav`}]}));

test('Back in Black musical context is byte-identical for empty, JCM800 and unrelated capture inventories',()=>{
  const base={description:'Back in Black — AC/DC, rythmique sèche, crunch britannique',kind:'song' as const,language:'fr' as const,target:'reference' as const,equipment:[...REFERENCE_CATALOG,...headrushEquipment()]};
  const jcm={...resources[0],id:'jcm800',name:'Marshall Jcm800 + V30 1960',role:'amp_cab' as const};
  const tweed={...jcm,id:'tweed',name:'Fender Tweed Deluxe'};
  const empty=buildAIContext({...base,resources:[]});
  for(const inventory of [[jcm],[tweed],resources]){
    const result=buildAIContext({...base,resources:inventory});
    assert.equal(result.prompt,empty.prompt);assert.deepEqual(result.manifest,empty.manifest);
  }
  const prompt=JSON.parse(empty.prompt);
  assert.equal(prompt.stage,'musical-design');
  assert.deepEqual(prompt.resources,[]);assert.deepEqual(prompt.excludedResources,[]);assert.deepEqual(prompt.retainedResources,[]);
  assert.ok(!prompt.equipment.some((model:{id:string})=>model.id==='nam-player'||model.id==='ir-loader'||model.id.startsWith('headrush:')));
});

test('old capture block, source metadata and notes do not leak through a reference regeneration',()=>{
  const nam=makeBlock(REFERENCE_CATALOG.find(model=>model.id==='nam-player')!);
  const previous={...newRig(),name:'Back in Black',blocks:[{...nam,name:'PRIVATE CAPTURE',resourceId:resources[0].id}],notes:'Installed private capture details',
    native:{dataBase64:'OPAQUE BINARY'},generationTrace:{id:'OLD TRACE'}};
  const context=buildAIContext({description:'Back in Black',kind:'song',language:'fr',target:'reference',equipment:REFERENCE_CATALOG,resources,
    rig:previous,additional:{sourcePreset:{name:'PRIVATE DONOR'}}});
  assert.doesNotMatch(context.prompt,/PRIVATE CAPTURE|Installed private|OPAQUE BINARY|OLD TRACE|PRIVATE DONOR|test-resource-/);
  assert.deepEqual(JSON.parse(context.prompt).rig.blocks,[]);
});

// Independent decoder proves that shared data retains exact values, not merely IDs.
function unpack(prompt:Record<string,any>,id:number):any {
  const [shape,...values]=prompt.resourceDefinitions[id];
  const decode=(value:any):any=>Array.isArray(value)&&value[0]==='r'?unpack(prompt,value[1]):Array.isArray(value)&&value[0]==='t'?value.slice(1).map((index:number)=>prompt.resourceTextFragments[index]).join(''):value;
  return shape===-1?values.map(decode):shape===-2?decode(values[0]):Object.fromEntries(values.map((value:any,index:number)=>[prompt.resourceObjectKeys[shape][index],decode(value)]));
}

test('full native catalogue and 427 files retain all choices, descriptions and exclusions below context ceiling',()=>{
  const equipment=headrushEquipment();
  const result=buildAIContext({description:'Back In Black '+ 'x'.repeat(6500),kind:'song',language:'fr',target:'headrush',equipment,resources});
  const prompt=JSON.parse(result.prompt);
  assert.equal(prompt.equipment.length,equipment.length);
  assert.equal(prompt.resources.length,300);assert.equal(prompt.excludedResources.length,127);
  assert.equal(result.manifest.resources.length,427);assert.equal(result.manifest.resources.filter(item=>item.eligible).length,300);
  assert.ok(result.manifest.promptBytes<400*1024,`${result.manifest.promptBytes} bytes`);
  assert.ok(prompt.excludedResources.map((item:{exclusionRef?:number;kind:string;excludedReasons:string[]})=>item.exclusionRef===undefined?item:unpack(prompt,item.exclusionRef))
    .filter((item:{kind:string})=>item.kind==='nam').every((item:{excludedReasons:string[]})=>item.excludedReasons.includes('role-unknown')));
  assert.equal(result.manifest.catalogueSha256,contentHash(equipment));assert.equal(result.manifest.resourcesSha256,contentHash(resources));
});

test('packed parameter schemas restore every enum, boolean label, bound and required condition exactly',()=>{
  const equipment=headrushEquipment(),packed=packEquipment(equipment),definitions=packed.catalogueDefinitions;
  for(const original of equipment){
    const row=packed.equipment.find(item=>item.id===original.id)!;
    const parameters=definitions.parameterSets[row.parameterSet].map(id=>{
      const definition=Object.fromEntries(definitions.parameters[id].flatMap((value,index)=>value===null?[]:[[definitions.parameterColumns[index],value]]));
      const {enumRef,...parameter}=definition;
      return {...parameter,...(typeof enumRef==='number'?{options:definitions.enums[enumRef]}:{})};
    });
    assert.deepEqual(parameters,JSON.parse(JSON.stringify(original.parameters)));assert.equal(definitions.texts[definitions.profiles[row.profileRef].descriptionText as number],original.description);
  }
  assert.ok(definitions.parameterSets.length<equipment.length);
});

test('long descriptions are never clipped; impossible context fails explicitly before a request',()=>{
  const equipment=headrushEquipment(),resource={...resources[127],description:'BEGIN '+ 'words '.repeat(400)+' END'};
  const result=buildAIContext({description:'test',kind:'sound',language:'fr',target:'headrush',equipment,resources:[resource]});
  const prompt=JSON.parse(result.prompt),row=prompt.resources[0];
  assert.equal(row.detailRef===undefined?row.description:unpack(prompt,row.detailRef).description,resource.description);
  assert.throws(()=>buildAIContext({description:'x'.repeat(600*1024),kind:'sound',language:'fr',target:'headrush',equipment,resources:[]}),/Aucun choix n’a été supprimé/);
});

test('enriched resources preserve confidence, titles, public URLs and full descriptions without duplicate description evidence',()=>{
  const enriched=resources.map((resource,index)=>({...resource,metadata:{...resource.metadata,enrichment:{classification:{role:resource.role,status:'documented'},description:{text:resource.description,status:'documented'},titles:[`Capture ${index}`],keywords:['British','dry',`Cab ${index}`],sourceLinks:['https://example.org/documentation'],warnings:['Audio has not been compared.'],fileIdentityVerified:false}}}));
  const result=buildAIContext({description:'x'.repeat(12000),kind:'song',language:'fr',target:'headrush',equipment:headrushEquipment(),resources:enriched,rig:{name:'Previous design',notes:'n'.repeat(20000)}});
  const prompt=JSON.parse(result.prompt);
  assert.ok(result.manifest.promptBytes<400*1024);
  const detail=unpack(prompt,prompt.resources[0].detailRef);
  assert.equal(detail.description,enriched[127].description);assert.equal(detail.evidence.descriptionStatus,'documented');
  assert.equal(detail.evidence.sourceDescription,undefined);assert.deepEqual(detail.evidence.titles,['Capture 127']);
  assert.deepEqual(detail.evidence.sourceLinks,['https://example.org/documentation']);assert.equal(detail.evidence.fileIdentityVerified,false);
  assert.equal(prompt.resourcePolicy.cabCandidateIndices.length,300);
  assert.ok(prompt.resourcePolicy.cabCandidateIndices.every((index:number)=>index>=0&&index<prompt.resources.length));
});

test('binary/local file data and arbitrary metadata do not enter prompt while provenance and confidence do',()=>{
  const resource={...resources[127],metadata:{source:'source-proof',confidence:'unqualified',opaque:'PRIVATE MODEL BLOB',API_KEY:'PRIVATE KEY'},localFile:{sha256:'a'.repeat(64),byteLength:50,fileName:'private.nam',format:'nam' as const}};
  const result=buildAIContext({description:'test',kind:'sound',language:'fr',target:'headrush',equipment:headrushEquipment(),resources:[resource]});
  assert.match(result.prompt,/source-proof/);assert.match(result.prompt,/unqualified/);
  assert.doesNotMatch(result.prompt,/PRIVATE MODEL BLOB|PRIVATE KEY|private\.nam/);
});

test('required native identities remain explicit without defaults for chosen blocks and alternatives',()=>{
  const equipment=headrushEquipment();
  const choices=requiredEquipmentChoices(equipment);
  for(const id of ['headrush:Neural Amp Modeler','headrush:IR']){
    assert.deepEqual(choices[id].requiredSettings.Doubling,{valueType:'boolean',allowedValues:[false]});
    assert.equal(choices[id].resourceId?.required,true);assert.equal(choices[id].resourceId?.installedForTarget,true);
  }
  const amp=choices['headrush:Amp'];
  assert.equal(amp.requiredSettings.Type.valueType,'string');
  assert.deepEqual(amp.requiredSettings.Type.allowedValues,equipment.find(model=>model.id==='headrush:Amp')!.parameters.find(parameter=>parameter.key==='Type')!.options);
  assert.deepEqual(amp.requiredSettings.Type2.visibleWhen,{key:'Doubling',values:[true]});
  assert.equal(Object.hasOwn(amp.requiredSettings.Type,'default'),false);
  const context=JSON.parse(buildAIContext({description:'Back In Black',kind:'song',target:'headrush',language:'fr',equipment,resources}).prompt);
  assert.deepEqual(context.requiredEquipmentChoices,choices);
  assert.ok(context.catalogueDefinitions,'Full catalogue is packed; mandatory choices stay readable');
});
