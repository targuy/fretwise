import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ExportHistoryVault,exportRecord } from '../electron/export-history.js';
import { makeBlock,newRig,type ToneResource } from '../src/domain.js';
import { headrushEquipment } from '../electron/headrush.js';

test('export journal preserves exported model, exact capture and settings independently of later edits',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-export-'));
  try {
    const catalogue=headrushEquipment(),model=catalogue.find(item=>item.id==='headrush:Neural Amp Modeler')!;
    const resource:ToneResource={id:'capture-test',name:'Marshall JCM800 + V30',kind:'nam',role:'amp_cab',description:'Full rig',url:'',retrievedAt:new Date().toISOString(),metadata:{},bindings:[{target:'headrush',fileName:'Neural Amp Modeler/User/Jcm800.nam',confirmed:true}]};
    const rig={...newRig(),name:'Back in Black',revision:3,blocks:[{...makeBlock(model),resourceId:resource.id,settings:{Doubling:false}}]};
    const bytes=Buffer.from('exact exported bytes'),record=exportRecord(rig,catalogue,[resource],{target:'headrush',mode:'file',exportName:'#RS Back in Black',filePath:'C:\\Exports\\BackInBlack.binding.json',bytes});
    const vault=new ExportHistoryVault(directory);await vault.append(record);
    rig.name='Edited';rig.blocks[0].settings.Doubling=true;resource.bindings[0].fileName='different.nam';
    const reopened=new ExportHistoryVault(directory),saved=(await reopened.list(rig.id))[0];
    assert.equal(saved.rigName,'Back in Black');assert.equal(saved.rigRevision,3);assert.equal(saved.exportName,'#RS Back in Black');
    assert.equal(saved.chain[0].settings.Doubling,false);assert.equal(saved.chain[0].resource?.role,'amp_cab');
    assert.equal(saved.chain[0].resource?.binding?.fileName,'Neural Amp Modeler/User/Jcm800.nam');
    assert.equal(saved.fileSha256,createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(await reopened.list('another-rig'),[]);
    await assert.rejects(vault.append({...record,exportName:'overwrite'}),/EEXIST/);
    assert.equal(JSON.parse(await readFile(join(directory,`${record.id}.json`),'utf8')).exportName,'#RS Back in Black');
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('journal identifies native selectors and excludes opaque source binaries',()=>{
  const catalogue=headrushEquipment(),model=catalogue.find(item=>item.id==='headrush:Amp')!;
  const rig={...newRig(),blocks:[{...makeBlock(model),settings:{Type:'82 Lead 800 100W',GainA:42,Doubling:false}}],
    native:{target:'valeton' as const,profile:'gp150_native_1128_capture_01' as const,dataBase64:'opaque-source-never-log',sha256:'f'.repeat(64),slot:105}};
  const record=exportRecord(rig,catalogue,[],{target:'headrush',mode:'device',exportName:'#RS Back in Black'});
  assert.match(record.chain[0].modelName,/82 Lead 800 100W/);assert.equal(record.chain[0].settings.GainA,42);
  assert.ok(!JSON.stringify(record).includes('opaque-source-never-log'));assert.equal(record.fileSha256,undefined);
});
