import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from '../electron/headrush-catalog.json';
import { assertHeadRushModelSelections, headrushEquipment, headrushGenerationEquipment, prepareHeadrushBinding } from '../electron/headrush.js';
import { HEADRUSH_MAX_BLOCKS, HEADRUSH_UNAVAILABLE_MODELS, headrushParameterIsVisible } from '../src/headrush-models.js';
import { validateRig } from '../electron/store.js';
import { makeBlock, type Rig, type Setting } from '../src/domain.js';

const equipment=headrushEquipment();
function rig(module:string,settings:Record<string,Setting>,name=module):Rig {
  return {id:'model-qa',name:'Back In Black',description:'Rock',kind:'song',tags:[],notes:'',revision:1,
    createdAt:'2026-10-23T00:00:00.000Z',updatedAt:'2026-10-23T00:00:00.000Z',
    blocks:[{id:'block',equipmentId:`headrush:${module}`,name,enabled:true,settings}]};
}

test('Back In Black: Marshall name without Type cannot inherit a Tweed from the Core',()=>{
  const source=rig('Amp',{Doubling:false,GainA:62},'Marshall');
  const stored=validateRig(source,equipment,[]); // Legacy sparse records remain readable.
  assert.throws(()=>assertHeadRushModelSelections(stored),/Type.*Marshall.*aucune valeur héritée/);
  assert.throws(()=>prepareHeadrushBinding(stored),/Type.*Marshall/);
  stored.blocks[0].settings.Type='69 Plexiglas 100W';
  const prepared=prepareHeadrushBinding(stored);
  const binding=prepared.binding as {blocks:{params:Record<string,Setting>}[]};
  assert.equal(binding.blocks[0].params.Type,'69 Plexiglas 100W');
  assert.equal(binding.blocks[0].params.On,true);
  assert.equal(Object.hasOwn(binding.blocks[0].params,'PresetName'),false);
  assert.match(prepared.warnings.join(' '),/ancien preset.*Type\/CabType/);
});

test('cabinet and microphone identities are independent from Amp and narrative labels',()=>{
  for(const module of ['Cab','Cab 2','ReValver Cab','ReValver Cab 2']) {
    const gear=equipment.find(item=>item.id===`headrush:${module}`)!;
    const candidate=rig(module,{Doubling:false},'Greenback');
    assert.throws(()=>assertHeadRushModelSelections(candidate),/CabType.*MicType/);
    for(const key of ['CabType','MicType'])candidate.blocks[0].settings[key]=gear.parameters.find(p=>p.key===key)!.options![0];
    assert.doesNotThrow(()=>prepareHeadrushBinding(candidate));
    candidate.blocks[0].settings.CabType='Marshall';
    assert.throws(()=>assertHeadRushModelSelections(candidate),/Choix HeadRush inconnu/);
  }
});

test('doubling must be deliberate and both selected models are explicit',()=>{
  const candidate=rig('Amp',{Type:'69 Plexiglas 100W'});
  assert.throws(()=>assertHeadRushModelSelections(candidate),/Doubling/);
  candidate.blocks[0].settings.Doubling=false;
  assert.doesNotThrow(()=>assertHeadRushModelSelections(candidate));
  candidate.blocks[0].settings.Doubling=true;
  assert.throws(()=>assertHeadRushModelSelections(candidate),/Type2|DoubleMode/);
  Object.assign(candidate.blocks[0].settings,{Type2:'82 Lead 800 100W',DoubleMode:false});
  assert.doesNotThrow(()=>assertHeadRushModelSelections(candidate));
  const gear=equipment.find(item=>item.id==='headrush:Amp')!;
  assert.deepEqual(gear.parameters.find(p=>p.key==='Doubling')!.booleanLabels,['Single','Double']);
  assert.deepEqual(gear.parameters.find(p=>p.key==='DoubleMode')!.booleanLabels,['Stereo','Switch']);
  for(const key of ['Type2','GainA2','DoubleMode']) {
    const p=gear.parameters.find(p=>p.key===key)!;
    assert.equal(headrushParameterIsVisible(p,{Doubling:false}),false);
    assert.equal(headrushParameterIsVisible(p,{Doubling:true}),true);
  }
  candidate.blocks[0].enabled=false;candidate.blocks[0].settings={};
  assert.throws(()=>assertHeadRushModelSelections(candidate),/Type.*Doubling|Doubling.*Type/);
});

test('effect algorithms are required while ordinary sparse settings remain optional',()=>{
  for(const [module,key,value] of [['AIR Reverb','Mode','Hall'],['Palace OD','Type','OD'],['Drop Tune','Mode','Down 1']] as const) {
    const candidate=rig(module,{});
    assert.throws(()=>prepareHeadrushBinding(candidate),/choisir explicitement/);
    candidate.blocks[0].settings[key]=value;
    assert.doesNotThrow(()=>prepareHeadrushBinding(candidate));
  }
  assert.doesNotThrow(()=>prepareHeadrushBinding(rig('Green JRC-OD',{})));
});

test('reversed proximity ranges and boolean option ordering preserve native meaning',()=>{
  for(const name of ['ReValver Cab','ReValver Cab 2']) {
    const gear=equipment.find(item=>item.id===`headrush:${name}`)!;
    for(const key of ['Proximity','Proximity2']) {
      const p=gear.parameters.find(p=>p.key===key)!;
      assert.equal(p.min,-3);assert.equal(p.max,3);assert.equal(p.default,0);
      const candidate=rig(name,Object.fromEntries(gear.parameters.map(p=>[p.key,p.default])));
      candidate.blocks[0].settings[key]=1.5;
      assert.doesNotThrow(()=>prepareHeadrushBinding(candidate));
      candidate.blocks[0].settings[key]=-3.1;
      assert.throws(()=>prepareHeadrushBinding(candidate),/hors plage/);
    }
    assert.deepEqual(gear.parameters.find(p=>p.key==='Axis')!.booleanLabels,['On','Off']);
  }
  const all=equipment.flatMap(item=>item.parameters.filter(p=>p.booleanLabels));
  assert.equal(all.length,90);
  assert.ok(all.every(p=>typeof p.default==='boolean'&&p.options===undefined));
});

test('every native identity option has musical guidance and provenance without invented options',()=>{
  for(const gear of equipment) {
    const source=catalog.blocks.find(item=>`headrush:${item.module}`===gear.id)!;
    for(const [key,descriptions] of Object.entries(gear.modelDescriptions ?? {})) {
      assert.deepEqual(Object.keys(descriptions).sort(),[...source.params.find(p=>p.name===key)!.options!].sort());
      const parameter=gear.parameters.find(p=>p.key===key)!;
      assert.deepEqual(parameter.options ?? parameter.booleanLabels,source.params.find(p=>p.name===key)!.options);
      assert.ok(Object.values(descriptions).every(item=>item.description.length>60&&item.source&&['inferred','native-label','documented'].includes(item.confidence)));
    }
  }
  const amp=equipment.find(item=>item.id==='headrush:Amp')!;
  assert.equal(Object.keys(amp.modelDescriptions!.Type).length,53);
  assert.match(amp.modelDescriptions!.Type['69 Plexiglas 100W'].description,/Marshall Super Lead Plexi.*crunch rock.*indicative/);
  assert.match(amp.modelDescriptions!.Type['69 Plexiglas 100W'].source!,/headrushfx.com/);
  assert.equal(new URL(amp.modelDescriptions!.Type['69 Plexiglas 100W'].source!).href,'https://www.headrushfx.com/products/pedalboard/index.html');
  assert.doesNotMatch(amp.modelDescriptions!.Type['82 Lead 800 Bass Mod'].description,/Orientation basse/);
  assert.equal(amp.parameters.find(p=>p.key==='GainA')!.label,'GainA');
  assert.match(amp.parameters.find(p=>p.key==='GainA')!.description!,/varier selon le modèle/);
  assert.ok(new Set(equipment.map(item=>item.description)).size>=20);
});

test('unqualified native readers are visible for inspection but cannot generate an active output',()=>{
  assert.equal(equipment.length,275);assert.equal(headrushGenerationEquipment().length,135);
  assert.equal(HEADRUSH_UNAVAILABLE_MODELS.length,9);assert.equal(HEADRUSH_MAX_BLOCKS,14);
  assert.ok(!equipment.some(item=>item.id==='headrush:ReValver Amp 2'));
  for(const module of ['Amp Clone','Pedal Clone','SuperClone','C-Verb']) {
    const gear=equipment.find(item=>item.id===`headrush:${module}`)!;
    const candidate=rig(module,makeBlock(gear).settings);
    assert.throws(()=>assertHeadRushModelSelections(candidate),/liaison qualifiée/);
  }
  const nam=rig('Neural Amp Modeler',{Doubling:false});
  assert.throws(()=>assertHeadRushModelSelections(nam),/sélectionner une ressource/);
  nam.blocks[0].resourceId='installed-nam';
  assert.doesNotThrow(()=>assertHeadRushModelSelections(nam));
  Object.assign(nam.blocks[0].settings,{Doubling:true,DoubleMode:false});
  assert.throws(()=>assertHeadRushModelSelections(nam),/deux ressources distinctes/);
});
