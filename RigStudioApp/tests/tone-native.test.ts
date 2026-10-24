import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { decodeTonePresetRig, composeTonePresetRig, hydrateToneOrderGroups, tonePresetEquipment } from '../electron/tone-native.js';
import { encodeTonePreset, parseTonePreset, getToneProperty, setToneProperty, toneEmbeddedDigests,
  type ToneTree, type TonePresetDocument } from '../electron/tone-preset.js';
import { validateRig } from '../electron/store.js';

const tree=(type:string,properties:Record<string,string|number|boolean>={},children:ToneTree[]=[]):ToneTree=>{
  const node:ToneTree={type,properties:[],children};
  for(const [key,value] of Object.entries(properties)) {
    // Official controls serialize as double, including zero-valued gains/frequencies.
    if(typeof value==='number'&&key!=='schemaVersion') node.properties.push({name:key,value:{type:'double',value}});
    else setToneProperty(node,key,value);
  }
  return node;
};
const param=(id:string,value:number)=>tree('Param',{id,value});
function fixture():Buffer {
  const block=tree('ChainBlock',{id:'nam-source-uuid',type:'nam',enabled:true,inputGain:0.437123456789,
    outputGain:0.5,mix:0.87,normalize:true,slimSize:0.4,toneJson:JSON.stringify({title:'Captured amplifier'})},[
    tree('Eq',{enabled:true,pre:false},[
      tree('Band',{type:'lowshelf',freqHz:100,gainDb:0,q:0.71}),
      tree('Band',{type:'bell',freqHz:250,gainDb:0,q:1}),
    ]),
  ]);
  block.properties.push({name:'modelData',value:{type:'binary',data:Buffer.from([0,255,1,2,3])}},
    {name:'futureCapture',value:{type:'opaque',marker:200,data:Buffer.from([99,11])}});
  const document:TonePresetDocument={format:'T3KH',
    header:tree('T3KPresetHeader',{name:'Original',id:'11111111111111111111111111111111'}),
    root:tree('T3KPreset',{name:'Original',id:'11111111111111111111111111111111',schemaVersion:1},[
      tree('Params',{},[param('inputLevel',0.532987654321),param('outputLevel',0.5),param('gateEnabled',1),
        param('spreadCrossover',0.5),param('transposeSemitones',0),param('futureControl',123)]),
      tree('ChainSnapshot',{stereoMode:true,routeExtension:'preserve me'},[
        tree('ChainBlocks',{},[block,tree('ChainBlock',{type:'insert',id:'insert-id',pluginPath:'opaque-plugin'})]),
        tree('RightChainBlocks',{},[tree('ChainBlock',{type:'ir',id:'ir-source-uuid',enabled:false,mix:0.2,inputGain:0.5,outputGain:0.5})]),
      ]),
    ]),trailing:Buffer.from('opaque trailer')};
  return encodeTonePreset(document);
}
const master=(doc:TonePresetDocument,id:string)=>doc.root.children.find(n=>n.type==='Params')!.children.find(n=>getToneProperty(n,'id')===id)!;
const firstBlock=(doc:TonePresetDocument)=>doc.root.children.find(n=>n.type==='ChainSnapshot')!.children.find(n=>n.type==='ChainBlocks')!.children[0];
function restoreIdentity(candidate:Buffer,source:Buffer):Buffer {
  const result=parseTonePreset(candidate),original=parseTonePreset(source);
  for(const [copy,before] of [[result.root,original.root],[result.header,original.header]]) {
    if(!copy||!before) continue;
    for(const key of ['id','name']) setToneProperty(copy,key,getToneProperty(before,key)!);
  }
  return encodeTonePreset(result);
}

test('native decode exposes qualified source controls, physical units, names and stereo identities',()=>{
  const rig=decodeTonePresetRig(fixture());
  assert.deepEqual(rig.blocks.map(b=>b.equipmentId),['tone3000:master','tone3000:nam','tone3000:ir']);
  assert.equal(new Set(rig.blocks.map(b=>b.id)).size,3);
  assert.equal(rig.blocks[1].name,'Gauche 1 · Captured amplifier');
  assert.match(rig.blocks[2].name,/Droite 1/);
  assert.equal(rig.blocks[0].settings.inputLevel,1.583407);
  assert.equal(rig.blocks[0].settings.gateEnabled,true);
  assert.equal(rig.blocks[0].settings.spreadCrossover,130);
  assert.equal(rig.blocks[0].settings.pitchSemitones,0);
  assert.equal(rig.blocks[1].settings.mix,87);
  assert.equal(rig.blocks[2].enabled,false);
  assert.equal(rig.blocks[0].settings.futureControl,undefined);
  assert.equal(rig.blocks[0].settings.pitchEnabled,undefined);
  assert.deepEqual(validateRig(rig,tonePresetEquipment(),[]),rig);
  assert.match(rig.notes,/inserts.*non éditables/);
});

test('unchanged display-rounded values never rewrite original double words or opaque routing',()=>{
  const source=fixture(),saved=Buffer.from(source),rig=decodeTonePresetRig(source);
  const candidate=composeTonePresetRig(rig,source,{name:'Edited copy'}),doc=parseTonePreset(candidate);
  assert.deepEqual(source,saved);
  assert.deepEqual(restoreIdentity(candidate,source),source);
  assert.match(getToneProperty(doc.root,'id') as string,/^[a-f0-9]{32}$/);
  assert.notEqual(getToneProperty(doc.root,'id'),getToneProperty(parseTonePreset(source).root,'id'));
  assert.equal(getToneProperty(doc.root,'id'),getToneProperty(doc.header!,'id'));
  assert.equal(getToneProperty(doc.header!,'name'),'Edited copy');
});

test('changes only selected native settings, retains numeric booleans and legacy parameter names',()=>{
  const source=fixture(),rig=decodeTonePresetRig(source);
  Object.assign(rig.blocks[0].settings,{inputLevel:-3,outputLevel:-6,gateEnabled:false,spreadCrossover:260,pitchSemitones:-2});
  Object.assign(rig.blocks[1].settings,{inputGain:2,outputGain:-2,mix:85,'eq.0.gainDb':-1.5,'eq.1.freqHz':750,'eq.pre':true});
  rig.blocks[2].enabled=true;
  const doc=parseTonePreset(composeTonePresetRig(rig,source));
  assert.equal(getToneProperty(master(doc,'inputLevel'),'value'),0.4375);
  assert.equal(getToneProperty(master(doc,'outputLevel'),'value'),0.375);
  assert.equal(getToneProperty(master(doc,'gateEnabled'),'value'),0);
  assert.equal(getToneProperty(master(doc,'spreadCrossover'),'value'),0.75);
  assert.equal(getToneProperty(master(doc,'transposeSemitones'),'value'),-2);
  assert.equal(master(doc,'pitchSemitones'),undefined);
  const block=firstBlock(doc),eq=block.children.find(n=>n.type==='Eq')!;
  assert.equal(getToneProperty(block,'inputGain'),2/48+0.5);
  assert.equal(getToneProperty(block,'outputGain'),-2/48+0.5);
  assert.equal(getToneProperty(block,'mix'),0.85);
  assert.equal(getToneProperty(eq,'pre'),true);
  assert.equal(getToneProperty(eq.children[0],'gainDb'),-1.5);
  assert.equal(getToneProperty(eq.children[1],'freqHz'),750);
  assert.equal(getToneProperty(block,'id'),'nam-source-uuid');
  assert.deepEqual(toneEmbeddedDigests(doc),toneEmbeddedDigests(parseTonePreset(source)));
});

test('omitted source settings remain intact and new controls cannot be injected',()=>{
  const source=fixture(),rig=decodeTonePresetRig(source);
  delete rig.blocks[0].settings.inputLevel;
  assert.deepEqual(restoreIdentity(composeTonePresetRig(rig,source),source),source);
  rig.blocks[0].settings.pitchEnabled=true;
  assert.throws(()=>composeTonePresetRig(rig,source),/absent ou non qualifié/);
});

test('unsupported schema, topology, capture reassignment, invalid controls and global bypass refused',()=>{
  const source=fixture();
  const changed=(mutate:(rig:ReturnType<typeof decodeTonePresetRig>)=>void)=>{
    const rig=decodeTonePresetRig(source);mutate(rig);return ()=>composeTonePresetRig(rig,source);
  };
  assert.throws(changed(r=>r.blocks.pop()),/ajout ou suppression/);
  assert.throws(changed(r=>r.blocks.reverse()),/ordre/);
  assert.throws(changed(r=>r.blocks[1].equipmentId='tone3000:ir'),/modèle changé/);
  assert.throws(changed(r=>r.blocks[1].resourceId='tone3000:123'),/réaffectation/);
  assert.throws(changed(r=>r.blocks[0].enabled=false),/contrôles généraux/);
  assert.throws(changed(r=>r.blocks[1].settings.mix=101),/hors plage/);
  assert.throws(changed(r=>r.blocks[0].settings.gateEnabled=1),/booléen/);
  assert.throws(changed(r=>r.blocks[1].settings['eq.0.type']='bell'),/choix inconnu/);
  for(const version of [0,2]) {
    const doc=parseTonePreset(source);setToneProperty(doc.root,'schemaVersion',version);
    assert.throws(()=>decodeTonePresetRig(encodeTonePreset(doc)),/schéma non qualifiée/);
  }
  const doc=parseTonePreset(source);doc.root.properties=doc.root.properties.filter(p=>p.name!=='schemaVersion');
  assert.throws(()=>decodeTonePresetRig(encodeTonePreset(doc)),/schéma non qualifiée/);
});

const factory=process.env.TONE3000_FACTORY_DIR??'C:/ProgramData/TONE3000/Presets/Factory';
test('legacy TONE rigs hydrate routing groups without changing musical content or revisions',()=>{
  const bytes=fixture(),original=decodeTonePresetRig(bytes);
  const legacy={...original,blocks:original.blocks.map(({toneOrderGroup:_group,...block})=>block)};
  const before=JSON.stringify(legacy);
  assert.deepEqual(hydrateToneOrderGroups(legacy,bytes),original);
  assert.equal(JSON.stringify(legacy),before);
  legacy.blocks[1].id='wrong';
  assert.throws(()=>hydrateToneOrderGroups(legacy,bytes),/source incohérent/);
});
test('native reorder preserves complete capture nodes and settings while rejecting insert and stereo crossings',()=>{
  const doc=parseTonePreset(fixture());
  const lane=doc.root.children.find(n=>n.type==='ChainSnapshot')!.children.find(n=>n.type==='ChainBlocks')!;
  const next=firstBlock(parseTonePreset(fixture()));
  setToneProperty(next,'id','second-nam');setToneProperty(next,'mix',0.31);
  lane.children.splice(1,0,next);
  const source=encodeTonePreset(doc),rig=decodeTonePresetRig(source);
  const before=rig.blocks.map(block=>block.id);
  [rig.blocks[1],rig.blocks[2]]=[rig.blocks[2],rig.blocks[1]];
  const saved=validateRig(rig,tonePresetEquipment(),[]);
  const exported=composeTonePresetRig(saved,source);
  const decoded=decodeTonePresetRig(exported);
  assert.deepEqual(decoded.blocks.map(block=>block.id),[before[0],before[2],before[1],before[3]]);
  assert.equal(decoded.blocks[1].settings.mix,31);
  const outLane=parseTonePreset(exported).root.children.find(n=>n.type==='ChainSnapshot')!.children.find(n=>n.type==='ChainBlocks')!;
  assert.deepEqual(outLane.children,[next,lane.children[0],lane.children[2]]);
  [rig.blocks[2],rig.blocks[3]]=[rig.blocks[3],rig.blocks[2]];
  assert.throws(()=>composeTonePresetRig(rig,source),/ordre incompatible/);
  // A third NAM beyond an opaque insert cannot cross that insert.
  const after=firstBlock(parseTonePreset(fixture()));setToneProperty(after,'id','after-insert');lane.children.push(after);
  const barrierBytes=encodeTonePreset(doc),barrier=decodeTonePresetRig(barrierBytes);
  [barrier.blocks[2],barrier.blocks[3]]=[barrier.blocks[3],barrier.blocks[2]];
  assert.throws(()=>composeTonePresetRig(barrier,barrierBytes),/ordre incompatible/);
});
test('local factory corpus survives decode, store validation and native no-op without float drift',{skip:!existsSync(factory)},()=>{
  const paths=readdirSync(factory).filter(name=>name.endsWith('.t3kpreset'));
  assert.ok(paths.length>0);
  for(const name of paths) {
    const source=readFileSync(join(factory,name));
    const rig=validateRig(decodeTonePresetRig(source),tonePresetEquipment(),[]);
    const candidate=composeTonePresetRig(rig,source,{name:`QA ${rig.name}`});
    assert.deepEqual(restoreIdentity(candidate,source),source,name);
    assert.deepEqual(toneEmbeddedDigests(parseTonePreset(candidate)),toneEmbeddedDigests(parseTonePreset(source)),name);
  }
});
