import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDonors, persistDonors } from '../electron/donor-bank.js';
import { crc16 } from '../electron/devices.js';
import type { ValetonDonor } from '../electron/devices.js';

function donor(index=0):ValetonDonor {
  const data=Buffer.alloc(1128);
  for(const [position,value] of [[0,0x3011],[2,1124],[8,0x3010],[10,1112],[12,0x1500],
    [16,0xffff],[18,12],[32,0x3020],[34,80],[116,0x3030],[118,828],[948,0x3050],[950,12],
    [964,0x3060],[966,112],[1080,0x3070],[1082,4],[1088,0x3080],[1090,36]]) data.writeUInt16LE(value,position);
  data[60]=index;for(let i=0;i<12;i++)data[120+i]=i;
  data.writeUInt16BE(crc16(data.subarray(12,1124)),14);
  return {sha256:createHash('sha256').update(data).digest('hex'),dataBase64:data.toString('base64'),fileName:`source${index}.prst`,modelIds:['untrusted']};
}

test('missing donor bank is empty; atomically saved snapshots survive restart and deduplicate',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-bank-')),path=join(directory,'bank.json');
  try {
    assert.deepEqual(await loadDonors(path),[]);
    const first=await persistDonors(path,[],[donor(),donor()]);assert.equal(first.length,1);
    assert.ok(!first[0].modelIds.includes('untrusted'));
    const second=await persistDonors(path,first,[donor(1)]);assert.equal(second.length,2);
    assert.deepEqual(await loadDonors(path),second);assert.deepEqual(await readdir(directory),['bank.json']);
  } finally {await rm(directory,{recursive:true,force:true});}
});
test('invalid donor cannot change an existing bank or leave temporary artifacts',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-bank-')),path=join(directory,'bank.json');
  try {
    const current=await persistDonors(path,[],[donor()]),before=await readFile(path);
    await assert.rejects(persistDonors(path,current,[{...donor(1),sha256:'0'.repeat(64)}]),/Empreinte/);
    assert.deepEqual(await readFile(path),before);assert.deepEqual(await readdir(directory),['bank.json']);
    const many=Array.from({length:200},(_,index)=>donor(index+1));
    await assert.rejects(persistDonors(path,current,many),/200 sources uniques/);
    assert.deepEqual(await readFile(path),before);
  } finally {await rm(directory,{recursive:true,force:true});}
});
test('oversized and malformed banks produce honest errors without mutation',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-bank-')),path=join(directory,'bank.json');
  try {
    await writeFile(path,Buffer.alloc(1024*1024+1));await assert.rejects(loadDonors(path),/1 Mio/);
    await writeFile(path,'not json');await assert.rejects(loadDonors(path),/JSON banque/);
    assert.equal((await readFile(path)).toString(),'not json');
    await writeFile(path,JSON.stringify([null]));await assert.rejects(loadDonors(path),/Entrée donneur/);
  } finally {await rm(directory,{recursive:true,force:true});}
});
test('rename failure cleans only its own temp file and preserves existing target',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rigstudio-bank-')),path=join(directory,'target');
  try {
    await mkdir(path);await writeFile(join(path,'keep.txt'),'keep');
    await assert.rejects(persistDonors(path,[],[donor()]));
    assert.equal((await readFile(join(path,'keep.txt'))).toString(),'keep');
    assert.deepEqual(await readdir(directory),['target']);
  } finally {await rm(directory,{recursive:true,force:true});}
});
