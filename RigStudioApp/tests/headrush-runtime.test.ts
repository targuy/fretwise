import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadrushConnectionStore, validateHeadrushHost } from '../electron/headrush-connection.js';
import { HeadrushWorker, configureHeadrushRuntime, requestHeadrush } from '../electron/headrush-runtime.js';

test('connection permits canonical device addresses and rejects URL/path/port confusion',()=>{
  assert.equal(validateHeadrushHost(' HeadRushCore.local:080 '),'headrushcore.local:80');
  for(const value of ['http://192.168.1.36','user@host','host/path','host?query','host#x','host:0','host:65536','999.1.1.1','host..local','-host','host-', 'host\n.evil','[::1]']) {
    assert.throws(()=>validateHeadrushHost(value),/Adresse/);
  }
});

test('connection retains explicit permission and revision while never re-reading old settings',()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-connection-'));
  try {
    const file=join(directory,'connection.json');let migrations=0;
    const initial=new HeadrushConnectionStore(file,()=>{migrations++;return '192.168.1.36';});
    assert.equal(initial.get().allowWrite,false);
    const saved=initial.save({...initial.get(),allowWrite:true});
    assert.throws(()=>initial.save({...saved,revision:0}),/modifiée/);
    const reopened=new HeadrushConnectionStore(file,()=>{throw new Error('Old Studio must not be read');});
    assert.deepEqual(reopened.get(),saved);assert.equal(migrations,1);
    const invalid=join(directory,'invalid.json');writeFileSync(invalid,'{}');
    assert.throws(()=>new HeadrushConnectionStore(invalid),/invalide/);
    const target=join(directory,'blocked.json'),failed=new HeadrushConnectionStore(target);
    mkdirSync(target);assert.throws(()=>failed.save({...failed.get(),allowWrite:true}));
    assert.equal(failed.get().allowWrite,false);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

function fakeWorker():{worker:HeadrushWorker;received:()=>string[];clean:()=>void} {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-worker-')),script=join(directory,'fake.cjs'),log=join(directory,'received.log');
  writeFileSync(script,`const readline=require('node:readline');
let queue=Promise.resolve();
readline.createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  require('node:fs').appendFileSync(${JSON.stringify(log)},m.action+'\\n');
  queue=queue.then(async()=>{
  if(m.mode==='hang')await new Promise(()=>{});
  if(m.mode==='delay')await new Promise(resolve=>setTimeout(resolve,350));
  if(m.mode==='oversize'){process.stdout.write('x'.repeat(4*1024*1024+1));return;}
  if(m.mode==='invalid'){process.stdout.write('not json\\n');return;}
  if(m.mode==='error'){process.stdout.write(JSON.stringify({id:m.id,error:'Device refused'})+'\\n');return;}
  const result={action:m.action,id:m.id,secretPresent:Boolean(process.env.OPENAI_API_KEY),host:m.host,allowWrite:m.allowWrite,dataDir:m.dataDir,connectionRevision:m.connectionRevision};
  const out=JSON.stringify({id:m.id,result})+'\\n';process.stdout.write(out.slice(0,10));process.stdout.write(out.slice(10));
  });
});`);
  const worker=new HeadrushWorker(process.execPath,{args:[script],timeoutMs:500});
  return {worker,received:()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n'):[],clean:()=>{worker.close();rmSync(directory,{recursive:true,force:true});}};
}

test('native stdio isolates credentials, frames partial replies and cannot override envelope/context',async()=>{
  const fake=fakeWorker(),previous=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='test-private-not-forwarded';
  try {
    configureHeadrushRuntime({request:fake.worker.request,connection:()=>({host:'core.local',allowWrite:false,revision:8}),dataDirectory:'controlled'});
    const result=await requestHeadrush('status',{id:'attacker',action:'apply',host:'other',allowWrite:true,dataDir:'other'});
    assert.equal(result.action,'status');assert.notEqual(result.id,'attacker');assert.equal(result.secretPresent,false);
    assert.equal(result.host,'core.local');assert.equal(result.allowWrite,false);assert.equal(result.dataDir,'controlled');assert.equal(result.connectionRevision,8);
    await assert.rejects(fake.worker.request('status',{mode:'error'}),/Device refused/);
    assert.equal((await fake.worker.request('ping',{})).action,'ping');
  } finally {if(previous===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previous;fake.clean();}
});

test('oversized/malformed responses and a timeout terminate the process without replay',async()=>{
  for(const mode of ['oversize','invalid','hang']) {
    const fake=fakeWorker();
    try {
      await assert.rejects(fake.worker.request(mode==='hang'?'apply':'status',{mode}),/volumineuse|invalide|non confirmé/);
      // A subsequent read starts an empty session: no previous mutation is resent.
      assert.equal((await fake.worker.request('ping',{})).action,'ping');
      await assert.rejects(fake.worker.request('validate',{payload:'x'.repeat(1024*1024)}),/Requête.*volumineuse/);
    } finally {fake.clean();}
  }
});

test('sequential worker gives each queued operation its full timeout after dispatch',async()=>{
  const fake=fakeWorker();
  try {
    await fake.worker.request('ping',{});
    const operations=await Promise.all([
      fake.worker.request('apply',{mode:'delay'}),
      fake.worker.request('status',{mode:'delay'}),
    ]);
    assert.deepEqual(operations.map(value=>value.action),['apply','status']);
    assert.deepEqual(fake.received(),['ping','apply','status']);
  } finally {fake.clean();}
});

test('active timeout rejects bounded queue without sending it or replaying requests',async()=>{
  const fake=fakeWorker();
  try {
    await fake.worker.request('ping',{});
    const active=fake.worker.request('apply',{mode:'hang'});
    const queued=Array.from({length:31},()=>fake.worker.request('status',{}));
    // Attach handlers immediately: the active failure rejects the entire queue.
    const outcomes=Promise.allSettled([active,...queued]);
    await assert.rejects(fake.worker.request('status',{}),/File de requêtes.*pleine/);
    const results=await outcomes;
    assert.ok(results.every(result=>result.status==='rejected'&&/non confirmé/.test(result.reason.message)));
    assert.deepEqual(fake.received(),['ping','apply']);
    assert.equal((await fake.worker.request('ping',{})).action,'ping');
    assert.deepEqual(fake.received(),['ping','apply','ping']);
  } finally {fake.clean();}
});
