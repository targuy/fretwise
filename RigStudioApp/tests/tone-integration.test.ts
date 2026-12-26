import test from 'node:test';
import { withDecisions } from './ai-fixtures.js';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ToneSourceVault, readBoundedToneFile, writeNewTonePreset } from '../electron/tone-source-vault.js';
import { decodeTonePresetRig, composeTonePresetRig, tonePresetEquipment } from '../electron/tone-native.js';
import { encodeTonePreset, parseTonePreset, setToneProperty, toneEmbeddedDigests, type ToneTree } from '../electron/tone-preset.js';
import { Store, validateRig } from '../electron/store.js';
import { generateRig } from '../electron/ai.js';
import { inferDesignTarget, withToneSource, toneExportIssue, adaptationDraft } from '../src/rig-workflow.js';
import { newRig, TONE_PRESET_MAX_BYTES, type Equipment, type Rig, type ToneNativeSource } from '../src/domain.js';

function tree(type: string, properties: Record<string, string|number|boolean> = {}, children: ToneTree[] = []): ToneTree {
  const node: ToneTree = {type, properties: [], children};
  for (const [key, value] of Object.entries(properties)) {
    if (typeof value === 'number' && key !== 'schemaVersion') node.properties.push({name:key, value:{type:'double', value}});
    else setToneProperty(node, key, value);
  }
  return node;
}
function fixture(): Buffer {
  const nam = tree('ChainBlock', {id:'original-nam-id', type:'nam', enabled:true, inputGain:0.5, mix:0.8});
  nam.properties.push({name:'modelData', value:{type:'binary', data:Buffer.from('EMBEDDED-MODEL-MUST-STAY-LOCAL')}});
  return encodeTonePreset({format:'T3KB', trailing:Buffer.alloc(0), root:tree('T3KPreset', {schemaVersion:1, name:'Original', id:'1'.repeat(32)}, [
    tree('Params', {}, [tree('Param', {id:'inputLevel', value:0.5})]),
    tree('ChainSnapshot', {}, [tree('ChainBlocks', {}, [nam])]),
  ])});
}
function sourceFor(bytes: Uint8Array): ToneNativeSource {
  return {profile:'tone3000-preset-v1',sha256:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.byteLength,fileName:'Private source.t3kpreset'};
}
function sourcedRig(): Rig {
  const bytes = fixture();
  return {...decodeTonePresetRig(bytes),toneNative:sourceFor(bytes)};
}

test('preset vault deduplicates concurrent imports and verifies immutable content on every reuse', async () => {
  const directory = await mkdtemp(join(tmpdir(),'rigstudio-tone-vault-'));
  try {
    const vault = new ToneSourceVault(join(directory,'sources')), bytes = fixture();
    const sources = await Promise.all([vault.retain(bytes,'First.t3kpreset'),vault.retain(bytes,'Second.t3kpreset')]);
    assert.equal(sources[0].sha256,sources[1].sha256);
    assert.deepEqual(await readdir(vault.directory),[`${sources[0].sha256}.t3kpreset`]);
    assert.deepEqual(await vault.read(sources[1]),bytes);
    const path = join(vault.directory,`${sources[0].sha256}.t3kpreset`);
    const tampered = Buffer.from(bytes); tampered[tampered.length-1] ^= 1;
    await writeFile(path,tampered);
    await assert.rejects(vault.read(sources[0]),/Empreinte/);
    await assert.rejects(vault.retain(bytes,'Third.t3kpreset'),/Empreinte/);
    assert.deepEqual(await readFile(path),tampered,'A damaged source must never be silently overwritten');
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('preset vault rejects missing, traversal and oversized references before loading model bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(),'rigstudio-tone-bounds-'));
  try {
    const vault = new ToneSourceVault(directory), source = sourceFor(fixture());
    await assert.rejects(vault.read(source),/JSON.*ne contient pas/);
    await assert.rejects(vault.read({...source,sha256:'../outside'}),/invalide/);
    await assert.rejects(vault.read({...source,byteLength:TONE_PRESET_MAX_BYTES+1}),/invalide/);
    const oversized = join(directory,'oversized.t3kpreset');
    const file = await open(oversized,'wx');
    try { await file.truncate(TONE_PRESET_MAX_BYTES+1); } finally { await file.close(); }
    await assert.rejects(readBoundedToneFile(oversized),/128 Mio/);
    const empty = join(directory,'empty.t3kpreset'); await writeFile(empty,Buffer.alloc(0));
    await assert.rejects(readBoundedToneFile(empty),/128 Mio/);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('native export publishes a complete new file exclusively and never overwrites on collision', async () => {
  const directory = await mkdtemp(join(tmpdir(),'rigstudio-tone-export-'));
  try {
    const path = join(directory,'Preset été.t3kpreset'), first = Buffer.from('first'), second = Buffer.from('second');
    const results = await Promise.allSettled([writeNewTonePreset(path,first),writeNewTonePreset(path,second)]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    const accepted = await readFile(path); assert.ok(accepted.equals(first)||accepted.equals(second));
    await assert.rejects(writeNewTonePreset(path,Buffer.from('replacement')),/existe déjà/);
    assert.deepEqual(await readFile(path),accepted);
    assert.deepEqual(await readdir(directory),['Preset été.t3kpreset'],'Temporary publications are cleaned');
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('SQLite keeps small source references and sparse settings without embedding preset models', async () => {
  const directory = await mkdtemp(join(tmpdir(),'rigstudio-tone-store-'));
  const path = join(directory,'library.sqlite'), equipment = tonePresetEquipment();
  let store = new Store(path,equipment);
  try {
    const rig = sourcedRig(), gp = Buffer.alloc(1128,32);
    rig.native = {target:'valeton',profile:'gp150_native_1128_capture_01',dataBase64:gp.toString('base64'),sha256:createHash('sha256').update(gp).digest('hex'),slot:17};
    await store.initialize(); const saved = store.saveRig(rig); store.close();
    store = new Store(path,equipment); await store.initialize();
    assert.deepEqual(store.listRigs(),[saved]);
    assert.deepEqual(saved.blocks[0].settings,{inputLevel:0});
    assert.equal(saved.toneNative?.sha256,rig.toneNative?.sha256);
    assert.deepEqual(saved.native,rig.native);
    assert.ok(!JSON.stringify(saved).includes('EMBEDDED-MODEL-MUST-STAY-LOCAL'));
    for (const field of [{dataBase64:'forbidden'},{path:'C:/private.t3kpreset'}]) {
      assert.throws(()=>validateRig({...rig,toneNative:{...rig.toneNative,...field}},equipment,[]),/source TONE3000|Source TONE3000/);
    }
  } finally { store.close(); await rm(directory,{recursive:true,force:true}); }
});

test('source association keeps musical chain, adaptation copies, and target inference honest', () => {
  const source = sourcedRig(), musical = newRig();
  musical.blocks = [{id:'amp',equipmentId:'reference-amp',name:'Reference amp',enabled:true,settings:{gain:5}}];
  const associated = withToneSource(musical,source);
  assert.deepEqual(associated.blocks,musical.blocks);
  assert.equal(associated.id,musical.id);
  assert.equal(inferDesignTarget(associated),'reference');
  assert.match(toneExportIssue(associated)!,/Adaptez/);
  const copy = adaptationDraft(source);
  assert.notEqual(copy.id,source.id); assert.equal(copy.revision,0);
  assert.deepEqual(copy.toneNative,source.toneNative);
  assert.equal(inferDesignTarget(source),'tone3000'); assert.equal(toneExportIssue(source),undefined);
});

test('AI uses sanitized source controls only, preserves native identities and refuses topology changes', async () => {
  const directory = await mkdtemp(join(tmpdir(),'rigstudio-tone-ai-'));
  const previous = {fetch:globalThis.fetch,config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE,key:process.env.OPENAI_API_KEY};
  try {
    process.env.FRETWISE_CONFIG_DIR=directory; process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(directory,'secret.json'); delete process.env.OPENAI_API_KEY;
    await writeFile(join(directory,'rig-ai.json'),JSON.stringify({mode:'openai',openai_model:'fixture-model',web_search:false}));
    await writeFile(join(directory,'secret.json'),JSON.stringify({OPENAI_API_KEY:'local-fixture-key'}));
    const bytes=fixture(), source=sourcedRig(), template=decodeTonePresetRig(bytes), equipment=tonePresetEquipment();
    const hostile={...source,opaque:'ARBITRARY-OPAQUE-INPUT',blocks:source.blocks.map(block=>({...block,modelBytes:'ARBITRARY-BLOCK-BYTES'}))};
    let candidate: Rig = {...source,name:'Lead copy',blocks:structuredClone(source.blocks)};
    candidate.blocks[0].settings.inputLevel=-3;
    let calls=0;
    globalThis.fetch=(async(_url,options)=>{
      calls++;
      const request=JSON.parse(String(options?.body)), raw=request.input[0].content as string, prompt=JSON.parse(raw);
      for(const forbidden of ['EMBEDDED-MODEL-MUST-STAY-LOCAL','ARBITRARY-OPAQUE-INPUT','ARBITRARY-BLOCK-BYTES',source.toneNative!.sha256,source.toneNative!.fileName]) assert.ok(!raw.includes(forbidden),forbidden);
      assert.deepEqual(prompt.rig.toneNative,{profile:'tone3000-preset-v1'});
      assert.deepEqual(prompt.fixedSourceChain,template.blocks); assert.deepEqual(prompt.resources,[]);
      return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions(candidate))}]}]}));
    }) as typeof fetch;
    const generate=()=>generateRig({description:'More warmth',kind:'sound',rig:hostile,target:'tone3000'},[],equipment,[],template);
    const generated=await generate();
    assert.deepEqual(generated.toneNative,source.toneNative); assert.deepEqual(generated.blocks.map(block=>block.id),source.blocks.map(block=>block.id));
    const output=composeTonePresetRig(generated,bytes,{name:generated.name});
    assert.deepEqual(toneEmbeddedDigests(parseTonePreset(output)),toneEmbeddedDigests(parseTonePreset(bytes)));
    assert.equal(decodeTonePresetRig(output).blocks[0].settings.inputLevel,-3);
    for(const mutate of [
      (value:Rig)=>value.blocks.pop(),
      (value:Rig)=>value.blocks.reverse(),
      (value:Rig)=>{value.blocks[1].id='invented';},
      (value:Rig)=>{value.blocks[1].resourceId='tone3000:other';},
      (value:Rig)=>{value.blocks[0].settings.pitchEnabled=true;},
    ]) {
      candidate={...source,name:'Copy',blocks:structuredClone(source.blocks)}; mutate(candidate);
      await assert.rejects(generate(),/TONE3000/);
    }
    assert.equal(calls,6,'Only the mocked provider was used');
    const reference:Equipment={id:'reference-amp',name:'Amp',manufacturer:'Reference',category:'Amplificateur',description:'',targets:[],parameters:[{key:'gain',label:'Gain',default:5,min:0,max:10}]};
    globalThis.fetch=(async()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(withDecisions({...source,name:'Musical reference',blocks:[{equipmentId:reference.id,name:'Amp',enabled:true,settings:{gain:6}}]}))}]}]}))) as typeof fetch;
    const musical=await generateRig({description:'Describe sound',kind:'sound',rig:source,target:'reference'},[],[...equipment,reference]);
    assert.deepEqual(musical.toneNative,source.toneNative); assert.equal(inferDesignTarget(musical),'reference');
  } finally {
    globalThis.fetch=previous.fetch;
    for(const [name,value] of [['FRETWISE_CONFIG_DIR',previous.config],['FRETWISE_RIG_AI_SECRETS_FILE',previous.secrets],['OPENAI_API_KEY',previous.key]]) {
      if(value===undefined)delete process.env[name!]; else process.env[name!]=value;
    }
    await rm(directory,{recursive:true,force:true});
  }
});
