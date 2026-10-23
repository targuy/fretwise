/** Atomic local persistence for explicitly imported GP-150 donor snapshots. */
import { open, mkdir, rename, unlink } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { valetonDonorEquipmentIds } from './devices.js';
import type { ValetonDonor } from './devices.js';

const MAX_BYTES = 1024 * 1024;

function validated(value: unknown): ValetonDonor[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Banque GP-150 invalide : 200 sources maximum.');
  const result = new Map<string, ValetonDonor>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Entrée donneur invalide.');
    const donor = item as ValetonDonor;
    if (typeof donor.fileName !== 'string' || !donor.fileName.trim() || donor.fileName.length > 255 || /[\x00-\x1f]/.test(donor.fileName)) {
      throw new Error('Nom de donneur invalide.');
    }
    const modelIds = valetonDonorEquipmentIds([donor]);
    result.set(donor.sha256, {sha256:donor.sha256,dataBase64:donor.dataBase64,fileName:basename(donor.fileName),modelIds});
  }
  return [...result.values()];
}

/** Missing bank means an empty bank. Corruption is reported and never overwritten here. */
export async function loadDonors(path: string): Promise<ValetonDonor[]> {
  let handle;
  try {handle=await open(path,'r');}
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT') return [];throw error;}
  try {
    const info=await handle.stat();
    if(!info.isFile() || info.size>MAX_BYTES) throw new Error('Banque GP-150 trop volumineuse : 1 Mio maximum.');
    const buffer=Buffer.alloc(MAX_BYTES+1);
    let length=0;
    while(length<buffer.length) {
      const {bytesRead}=await handle.read(buffer,length,buffer.length-length,length);
      if(!bytesRead) break;
      length+=bytesRead;
    }
    if(length>MAX_BYTES) throw new Error('Banque GP-150 trop volumineuse : 1 Mio maximum.');
    let parsed:unknown;
    try {parsed=JSON.parse(buffer.subarray(0,length).toString('utf8'));}
    catch {throw new Error('JSON banque GP-150 invalide.');}
    return validated(parsed);
  } finally {await handle.close();}
}

/** Validate the entire merged bank before changing disk; rename is the commit point. */
export async function persistDonors(path: string, current: ValetonDonor[], added: ValetonDonor[]): Promise<ValetonDonor[]> {
  const old=validated(current), incoming=validated(added), byHash=new Map(old.map(d=>[d.sha256,d]));
  for(const donor of incoming) byHash.set(donor.sha256,donor);
  if(byHash.size>200) throw new Error('Banque GP-150 limitée à 200 sources uniques.');
  const merged=[...byHash.values()], bytes=Buffer.from(JSON.stringify(merged));
  if(bytes.length>MAX_BYTES) throw new Error('Banque GP-150 trop volumineuse : 1 Mio maximum.');
  await mkdir(dirname(path),{recursive:true});
  const temporary=join(dirname(path),`.${basename(path)}.${randomUUID()}.tmp`);
  let wrote=false;
  try {
    const file=await open(temporary,'wx');wrote=true;
    try {await file.writeFile(bytes);await file.sync();} finally {await file.close();}
    await rename(temporary,path);wrote=false;
  } finally {
    if(wrote) await unlink(temporary).catch(()=>undefined);
  }
  return merged;
}
