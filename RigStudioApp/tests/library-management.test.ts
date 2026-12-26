import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../electron/store.js';
import { newRig, type Equipment } from '../src/domain.js';
import { buildReferenceNamResources } from '../scripts/reference-nam-bank.js';
import { restoreValetonReferences } from '../electron/valeton-library.js';

const gear: Equipment[] = [{id:'amp',name:'Amp',manufacturer:'Reference',category:'Amplificateur',description:'',targets:[],parameters:[]}];

test('library deletion blocks referenced captures atomically, then removes selected rigs and resources together', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-delete-')),path=join(directory,'library.sqlite');
  const store=new Store(path,gear),reopened=new Store(path,gear);
  try {
    await store.initialize();
    const resource=store.saveResource(buildReferenceNamResources()[7]);
    const used=store.saveRig({...newRig(),name:'JCM800',blocks:[{id:'amp-block',equipmentId:'amp',name:'Capture',enabled:false,settings:{},resourceId:resource.id}]});
    const other=store.saveRig(newRig());
    const before=readFileSync(path);
    assert.throws(()=>store.deleteLibraryItems({rigIds:[other.id],resourceIds:[resource.id]}),/JCM800/);
    assert.deepEqual(readFileSync(path),before);
    assert.equal(store.listRigs().length,2);
    store.deleteLibraryItems({rigIds:[used.id],resourceIds:[resource.id]});
    await reopened.initialize();
    assert.deepEqual(reopened.listRigs(),[other]);
    assert.deepEqual(reopened.listResources(),[]);
  } finally {store.close();reopened.close();rmSync(directory,{recursive:true,force:true});}
});

test('deleting generic design preserves adapted rig and historical source metadata', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-delete-')),store=new Store(join(directory,'library.sqlite'));
  try {
    await store.initialize();
    const original=store.saveRig(newRig());
    const variant=store.saveRig({...newRig(),adaptation:{sourceRigId:original.id,sourceName:original.name,sourceRevision:original.revision,target:'headrush',adaptedAt:new Date().toISOString(),variant:'internal',preferred:true}});
    store.deleteLibraryItems({rigIds:[original.id],resourceIds:[]});
    assert.deepEqual(store.listRigs(),[variant]);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});

test('invalid or stale selections never delete other selected records', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-delete-')),path=join(directory,'library.sqlite'),store=new Store(path);
  try {
    await store.initialize();const rig=store.saveRig(newRig()),before=readFileSync(path);
    for(const selection of [null,{}, {rigIds:[],resourceIds:[]}, {rigIds:[rig.id,'missing'],resourceIds:[]}, {rigIds:[rig.id],resourceIds:['missing']}, {rigIds:[rig.id],resourceIds:[42]}]) {
      assert.throws(()=>store.deleteLibraryItems(selection));
      assert.deepEqual(readFileSync(path),before);
    }
    store.deleteLibraryItems({rigIds:[rig.id,rig.id],resourceIds:[]});
    assert.deepEqual(store.listRigs(),[]);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});

test('deletion reads current disk snapshot and respects newly added capture references', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-delete-')),path=join(directory,'library.sqlite');
  const first=new Store(path,gear),second=new Store(path,gear);
  try {
    await first.initialize();const resource=first.saveResource(buildReferenceNamResources()[7]);
    await second.initialize();
    second.saveRig({...newRig(),blocks:[{id:'amp-block',equipmentId:'amp',name:'Capture',enabled:true,settings:{},resourceId:resource.id}]});
    const before=readFileSync(path);
    assert.throws(()=>first.deleteLibraryItems({rigIds:[],resourceIds:[resource.id]}),/conservé/);
    assert.deepEqual(readFileSync(path),before);
  } finally {first.close();second.close();rmSync(directory,{recursive:true,force:true});}
});

test('deleted seeded resources stay deleted when the application database and startup restoration reopen', async () => {
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-delete-')),path=join(directory,'library.sqlite');
  const first=new Store(path),second=new Store(path),markers=join(directory,'reference-restores');
  const references=buildReferenceNamResources(),manifest='a'.repeat(64);
  try {
    await first.initialize();
    assert.equal(await restoreValetonReferences(markers,manifest,references,()=>first.listResources(),items=>first.saveResources(items)),20);
    first.deleteLibraryItems({rigIds:[],resourceIds:[references[7].id]});
    first.close();
    await second.initialize();
    assert.equal(await restoreValetonReferences(markers,manifest,references,()=>second.listResources(),items=>second.saveResources(items)),0);
    assert.equal(second.listResources().length,19);
    assert.ok(second.listResources().every(item=>item.id!==references[7].id));
    const deleted=new Set(second.deletedResourceIds());
    assert.deepEqual([...deleted],[references[7].id]);
    assert.equal(await restoreValetonReferences(markers,'b'.repeat(64),references.filter(item=>!deleted.has(item.id)),()=>second.listResources(),items=>second.saveResources(items)),0);
    assert.equal(second.listResources().length,19);
    // Explicit user reimport is allowed and removes its exclusion from later migrations.
    second.saveResource(references[7]);
    assert.equal(second.listResources().length,20);
    assert.deepEqual(second.deletedResourceIds(),[]);
  } finally {first.close();second.close();rmSync(directory,{recursive:true,force:true});}
});
