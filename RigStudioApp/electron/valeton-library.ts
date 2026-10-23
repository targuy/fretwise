/** Installed GP-150 references supplement user data; neither replaces the other. */
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { newRig, type Rig, type ToneResource } from '../src/domain.js';
import { withValetonSource } from '../src/rig-workflow.js';
import { decodeValetonPrst, validatePrst, valetonDonorEquipmentIds, type ValetonDonor } from './devices.js';
import { validateResource } from './store.js';
import { writeNewTonePreset as publishNewFile } from './tone-source-vault.js';

/** User records win duplicate hashes and retain their original order/settings. */
export function mergeValetonLibraries(user: ValetonDonor[], references: ValetonDonor[]): ValetonDonor[] {
  if(user.length>200 || references.length>200) throw new Error('Chaque banque GP-150 est limitée à 200 sources.');
  valetonDonorEquipmentIds(user);valetonDonorEquipmentIds(references);
  const byHash=new Map<string,ValetonDonor>();
  for(const donor of [...user,...references]) if(!byHash.has(donor.sha256)) byHash.set(donor.sha256,donor);
  return [...byHash.values()];
}

/** Preserve the musical design; attach the installed immutable template only when absent. */
export function withAutomaticValetonSource(rig: Rig|undefined, template: Uint8Array): Rig {
  if(rig?.native) return rig;
  return withValetonSource(rig??newRig(),decodeValetonPrst(template));
}

/** Restore missing observations, without replacing a user's name, slot or confirmation. */
export function missingValetonReferences(existing: ToneResource[], references: ToneResource[]): ToneResource[] {
  const ids=new Set(existing.map(item=>item.id)),slots=new Set<string>();
  for(const item of existing) for(const binding of item.bindings) {
    if(binding.target==='valeton'&&binding.slot!==undefined) slots.add(`${item.kind}:${binding.slot}`);
  }
  const additions:ToneResource[]=[];
  for(const value of references) {
    const item=validateResource(value);
    if(ids.has(item.id)) continue;
    const bindings=item.bindings.filter(binding=>binding.target==='valeton'&&binding.slot!==undefined);
    if(bindings.some(binding=>slots.has(`${item.kind}:${binding.slot}`)||slots.has(`unknown:${binding.slot}`))) continue;
    additions.push({...item,revision:0});ids.add(item.id);
    for(const binding of bindings) slots.add(`${item.kind}:${binding.slot}`);
  }
  return additions;
}

/** One migration per installed manifest. Later user deletions remain intentional. */
export async function restoreValetonReferences(directory:string, manifestSha256:string, references:ToneResource[],
  current:()=>ToneResource[], save:(resources:ToneResource[])=>ToneResource[]):Promise<number> {
  if(!/^[a-f0-9]{64}$/.test(manifestSha256)) throw new Error('Empreinte de références GP-150 invalide.');
  const marker=join(directory,`valeton-${manifestSha256}.json`);
  try {const info=await lstat(marker);if(!info.isFile()||info.isSymbolicLink()) throw new Error('Journal de références invalide.');return 0;}
  catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const additions=missingValetonReferences(current(),references);
  if(additions.length) save(additions);
  await mkdir(directory,{recursive:true});
  await publishNewFile(marker,Buffer.from(JSON.stringify({manifestSha256,restored:additions.length,at:new Date().toISOString()})));
  return additions.length;
}

const inside=(root:string,path:string):boolean=>{
  const part=relative(root,path);return !part||(part!=='..'&&!part.startsWith('..'+sep)&&!isAbsolute(part));
};

export async function assertOutsideValetonReferences(path:string, protectedDirectories:string[]):Promise<void> {
  const destination=resolve(path),parent=await realpath(dirname(destination));
  let actual=join(parent,basename(destination));
  try {
    const info=await lstat(destination);
    if(info.isSymbolicLink()) throw new Error('Export vers un lien symbolique refusé. Choisissez un nouveau fichier.');
    if(info.nlink>1) throw new Error('Export vers un fichier partagé par lien physique refusé. Choisissez un nouveau fichier.');
    actual=await realpath(destination);
  } catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  for(const directory of protectedDirectories) {
    const root=resolve(directory),canonical=await realpath(root);
    if(inside(root,destination)||inside(canonical,actual)) throw new Error('Les presets de référence installés sont protégés. Exportez une nouvelle copie dans vos documents.');
  }
}

/** Export a complete new PRST. Existing sources, user presets and installed folders are immutable. */
export async function writeNewValetonPreset(path:string, bytes:Uint8Array, protectedDirectories:string[]):Promise<void> {
  const destination=resolve(path);
  if(extname(destination).toLowerCase()!=='.prst') throw new Error('Conservez l’extension .prst pour le preset GP-150.');
  const data=validatePrst(bytes);
  await assertOutsideValetonReferences(destination,protectedDirectories);
  await publishNewFile(destination,data);
}
