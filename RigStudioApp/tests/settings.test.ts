import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CredentialStore, SettingsStore, validateSettings, type SecureStorage } from '../electron/settings.js';
import type { AppSettings, Locale } from '../src/domain.js';

const initial=():AppSettings=>({language:'fr',ownedDevices:['headrush','valeton','tone3000'],revision:0,
  ai:{provider:'openai',openaiModel:'fixture-openai',anthropicModel:'fixture-anthropic',webSearch:false}});
const fakeCrypto:SecureStorage={available:()=>true,
  encrypt:text=>Buffer.from([...Buffer.from(text)].map(byte=>byte^0xa7)),
  decrypt:bytes=>Buffer.from([...bytes].map(byte=>byte^0xa7)).toString()};
const syntheticKey='synthetic-private-test-value-12345';

test('preferences survive restart, locale update preserves AI/device fields and stale changes fail',()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-settings-')),path=join(directory,'settings.json');
  try {
    const store=new SettingsStore(path,initial());
    const changed=store.save({...store.get(),ownedDevices:['valeton'],ai:{...initial().ai,provider:'anthropic',webSearch:true}});
    const localized=store.setLanguage('ja',changed.revision);
    assert.equal(localized.language,'ja');assert.deepEqual(localized.ai,changed.ai);assert.deepEqual(localized.ownedDevices,['valeton']);
    assert.equal(localized.revision,2);assert.deepEqual(new SettingsStore(path).get(),localized);
    const before=readFileSync(path);
    assert.throws(()=>store.save(changed),/modifiés ailleurs/);assert.throws(()=>store.setLanguage('de',changed.revision),/modifiés ailleurs/);
    assert.deepEqual(readFileSync(path),before);
    for(const language of ['fr','en','zh','ja','es','pt','de'] as Locale[])assert.equal(store.setLanguage(language,store.get().revision).language,language);
    const returned=store.get();returned.ownedDevices.push('headrush');assert.deepEqual(store.get().ownedDevices,['valeton']);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('invalid preferences cannot inject secrets, unknown devices or invalid provider/model values',()=>{
  for(const patch of [{language:'ru'},{ownedDevices:['valeton','valeton']},{ownedDevices:['unknown']},{revision:-1},{key:syntheticKey},
    {ai:{...initial().ai,provider:['openai']}},{ai:{...initial().ai,openaiModel:'model\nAuthorization'}},{ai:{...initial().ai,webSearch:'true'}},
    {ai:{...initial().ai,key:syntheticKey}}])assert.throws(()=>validateSettings({...initial(),...patch}),/invalid/);
});

test('first-run legacy preferences import without copying credentials and local edits remain independent',()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-settings-legacy-')),legacy=join(directory,'legacy'),path=join(directory,'settings.json');
  const previous={config:process.env.FRETWISE_CONFIG_DIR,secrets:process.env.FRETWISE_RIG_AI_SECRETS_FILE};
  try {
    mkdirSync(legacy);process.env.FRETWISE_CONFIG_DIR=legacy;process.env.FRETWISE_RIG_AI_SECRETS_FILE=join(legacy,'keys.json');
    const old={mode:'anthropic',openai_model:'old-openai',anthropic_model:'old-anthropic',web_search:false};
    writeFileSync(join(legacy,'rig-ai.json'),JSON.stringify(old));writeFileSync(process.env.FRETWISE_RIG_AI_SECRETS_FILE,JSON.stringify({OPENAI_API_KEY:syntheticKey}));
    const secretsBefore=readFileSync(process.env.FRETWISE_RIG_AI_SECRETS_FILE),prefsBefore=readFileSync(join(legacy,'rig-ai.json'));
    const store=new SettingsStore(path);assert.equal(store.get().ai.provider,'anthropic');assert.equal(store.get().ai.anthropicModel,'old-anthropic');
    assert.ok(!readFileSync(path,'utf8').includes(syntheticKey));
    store.save({...store.get(),ai:{...store.get().ai,provider:'manual'}});
    assert.equal(new SettingsStore(path).get().ai.provider,'manual');
    assert.deepEqual(readFileSync(process.env.FRETWISE_RIG_AI_SECRETS_FILE),secretsBefore);assert.deepEqual(readFileSync(join(legacy,'rig-ai.json')),prefsBefore);
  } finally {
    if(previous.config===undefined)delete process.env.FRETWISE_CONFIG_DIR;else process.env.FRETWISE_CONFIG_DIR=previous.config;
    if(previous.secrets===undefined)delete process.env.FRETWISE_RIG_AI_SECRETS_FILE;else process.env.FRETWISE_RIG_AI_SECRETS_FILE=previous.secrets;
    rmSync(directory,{recursive:true,force:true});
  }
});

test('key lifecycle encrypts locally, overrides legacy, disables fallback on removal and explicitly reuses it',()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-credentials-')),path=join(directory,'credentials.json');
  const fallback=()=>({key:'synthetic-legacy-only-67890',source:'legacy' as const});
  try {
    const store=new CredentialStore(path,fakeCrypto,fallback);
    assert.deepEqual(store.status().openai,{configured:true,source:'legacy'});
    const saved=store.configure({provider:'openai',action:'save',key:syntheticKey});
    assert.deepEqual(saved.openai,{configured:true,source:'local'});assert.ok(!JSON.stringify(saved).includes(syntheticKey));
    assert.ok(!readFileSync(path,'utf8').includes(syntheticKey));assert.equal(store.key('openai'),syntheticKey);
    assert.equal(new CredentialStore(path,fakeCrypto,fallback).key('openai'),syntheticKey);
    assert.deepEqual(store.configure({provider:'openai',action:'remove'}).openai,{configured:false,source:'disabled'});
    assert.equal(store.key('openai'),'');assert.ok(!readFileSync(path,'utf8').includes(Buffer.from(fakeCrypto.encrypt(syntheticKey)).toString('base64')));
    assert.deepEqual(store.configure({provider:'openai',action:'reuse'}).openai,{configured:true,source:'legacy'});
    assert.equal(store.key('openai'),fallback().key);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('encryption unavailable or failed decrypt never writes plaintext or silently falls back',()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-key-failure-')),path=join(directory,'credentials.json');
  const fallback=()=>({key:'synthetic-legacy-only-67890',source:'environment' as const});
  try {
    const working=new CredentialStore(path,fakeCrypto,fallback);working.configure({provider:'openai',action:'save',key:syntheticKey});
    const before=readFileSync(path);
    const unavailable=new CredentialStore(path,{...fakeCrypto,available:()=>false},fallback);
    assert.throws(()=>unavailable.configure({provider:'openai',action:'save',key:'another-synthetic-key-5555'}),/aucun stockage en clair/);
    assert.deepEqual(readFileSync(path),before);assert.deepEqual(unavailable.status().openai,{configured:false,source:'local'});
    assert.throws(()=>unavailable.key('openai'),/indisponible/);
    const broken=new CredentialStore(path,{...fakeCrypto,decrypt:()=>{throw new Error(syntheticKey);}},fallback);
    assert.throws(()=>broken.key('openai'),error=>error instanceof Error&&!error.message.includes(syntheticKey)&&error.message.includes('illisible'));
    assert.ok(!JSON.stringify(broken.status()).includes(syntheticKey));
    assert.throws(()=>working.configure({provider:'openai',action:['remove']}),/invalide/);
  } finally {rmSync(directory,{recursive:true,force:true});}
});
