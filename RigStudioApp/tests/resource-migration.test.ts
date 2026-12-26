import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../electron/store.js';
import { migrateResourceEvidence } from '../electron/resource-migration.js';
import type { ToneResource } from '../src/domain.js';

test('resource migration backs up exact bytes, preserves declarations and is idempotent',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'rigstudio-evidence-migration-'));
  const path=join(directory,'library.sqlite'),store=new Store(path);
  try {
    await store.initialize();
    const resource:ToneResource={id:'tone3000:987654321',url:'https://www.tone3000.com/tones/987654321',name:'Personal capture',description:'My manual listening notes.',kind:'nam',role:'unknown',aiEnabled:false,
      metadata:{source:'user',roleUserConfirmed:true,descriptionUserConfirmed:true},retrievedAt:'2026-10-23T22:00:00.000Z',bindings:[{target:'headrush',confirmed:true,fileName:'Neural Amp Modeler/User/Personal.nam'}]};
    store.saveResource(resource);
    const before=readFileSync(path);
    const report=await migrateResourceEvidence(store,path);
    assert.equal(report.changed,1);
    const backup=readdirSync(directory).find(name=>name.startsWith('library.sqlite.before-evidence-v1-'))!;
    assert.deepEqual(readFileSync(join(directory,backup)),before);
    const updated=store.listResources()[0];
    assert.equal(updated.role,'unknown');assert.equal(updated.aiEnabled,false);
    assert.equal(updated.description,resource.description);assert.deepEqual(updated.bindings,resource.bindings);
    const migrated=readFileSync(path);
    assert.equal((await migrateResourceEvidence(store,path)).changed,0);
    assert.deepEqual(readFileSync(path),migrated);
    assert.equal(readdirSync(directory).filter(name=>name.includes('.before-evidence-v1-')).length,1);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});
