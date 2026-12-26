import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../electron/store.js';
import { buildReferenceNamResources } from '../scripts/reference-nam-bank.js';
import { newRig } from '../src/domain.js';

test('open Store refreshes installed NAM inventory and preserves external additions on next save', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-refresh-')),path=join(directory,'library.sqlite');
  const running=new Store(path),importer=new Store(path);
  try {
    await running.initialize();
    const original=running.saveRig(newRig());
    await importer.initialize();
    const bank=importer.saveResources(buildReferenceNamResources());
    assert.equal(running.listResources().length,20);
    assert.deepEqual(running.listResources(),importer.listResources());
    running.saveRig({...original,name:'Draft kept after inventory refresh'});
    assert.deepEqual(importer.listResources().map(item=>item.id).sort(),bank.map(item=>item.id).sort());
    assert.equal(importer.listRigs()[0].name,'Draft kept after inventory refresh');
  } finally {running.close();importer.close();rmSync(directory,{recursive:true,force:true});}
});

test('foreign rig/resource edits retain revision protection and stale drafts cannot overwrite them', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-refresh-')),path=join(directory,'library.sqlite');
  const first=new Store(path),second=new Store(path);
  try {
    await first.initialize();
    const rig=first.saveRig(newRig()),resource=first.saveResource(buildReferenceNamResources()[7]);
    await second.initialize();
    second.saveRig({...rig,name:'Newer external name'});
    second.saveResource({...resource,aiEnabled:false,description:'User corrected capture role and preference.'});
    const bytes=readFileSync(path);
    assert.throws(()=>first.saveRig({...rig,name:'Stale UI draft'}),/modifié depuis/);
    assert.throws(()=>first.saveResource({...resource,aiEnabled:true}),/modifiée/);
    assert.deepEqual(readFileSync(path),bytes);
    assert.equal(first.listResources()[0].aiEnabled,false);
  } finally {first.close();second.close();rmSync(directory,{recursive:true,force:true});}
});

test('corrupt or deleted foreign database is never overwritten with stale in-memory content', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-refresh-')),path=join(directory,'library.sqlite');
  const store=new Store(path);
  try {
    await store.initialize();const rig=store.saveRig(newRig()),valid=readFileSync(path);
    writeFileSync(path,'not a sqlite database');
    assert.throws(()=>store.listResources());assert.throws(()=>store.saveRig({...rig,name:'Cannot overwrite'}));
    assert.equal(readFileSync(path).toString(),'not a sqlite database');
    writeFileSync(path,valid);assert.equal(store.listRigs()[0].id,rig.id);
    rmSync(path);assert.throws(()=>store.saveRig({...rig,name:'Cannot recreate'}));
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});

test('foreign change during validation cannot refresh away the publication precondition', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-refresh-')),path=join(directory,'library.sqlite');
  const running=new Store(path),external=new Store(path);
  try {
    await running.initialize();const resource=running.saveResource(buildReferenceNamResources()[7]);
    await external.initialize();
    const original=running.listRigs.bind(running);let changed=false,published:Buffer|undefined;
    running.listRigs=()=>{
      if(!changed){changed=true;external.saveResource({...resource,aiEnabled:false});published=readFileSync(path);}
      return original();
    };
    assert.throws(()=>running.saveResource({...resource,description:'Local draft made before external update'}),/modifiée sur disque/);
    assert.deepEqual(readFileSync(path),published);
    assert.equal(running.listResources()[0].aiEnabled,false);
  } finally {running.close();external.close();rmSync(directory,{recursive:true,force:true});}
});
