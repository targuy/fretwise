import { randomUUID,createHash } from 'node:crypto';
import { mkdir,readFile,readdir,lstat,writeFile,link,unlink } from 'node:fs/promises';
import { dirname,join,resolve } from 'node:path';
import type { Equipment,Rig,ToneResource } from '../src/domain.js';
import type { RigExportRecord } from '../src/export-history.js';
import { rigGenerationHash } from './generation-trace.js';
import { resourceRole } from '../src/resource-policy.js';

type Outcome=Pick<RigExportRecord,'target'|'mode'|'exportName'|'presetSlot'|'filePath'> & {bytes?:Uint8Array};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const LIMIT=512*1024;
export function exportRecord(rig:Rig,equipment:Equipment[],resources:ToneResource[],outcome:Outcome):RigExportRecord {
  const {bytes,...result}=outcome;
  return {id:randomUUID(),createdAt:new Date().toISOString(),rigId:rig.id,rigRevision:rig.revision,rigName:rig.name,
    rigSha256:rigGenerationHash(rig),variant:rig.adaptation?.variant,...result,
    ...(bytes?{fileSha256:createHash('sha256').update(bytes).digest('hex')}:{}),
    chain:rig.blocks.map(block=>{
      const model=equipment.find(item=>item.id===block.equipmentId),resource=resources.find(item=>item.id===block.resourceId);
      const selectors=['Type','CabType','MicType'].flatMap(key=>typeof block.settings[key]==='string'?[String(block.settings[key])]:[]);
      return {name:block.name,equipmentId:block.equipmentId,modelName:[model?.name??block.equipmentId,...selectors].join(' · '),
        enabled:block.enabled,settings:structuredClone(block.settings),...(resource?{resource:{id:resource.id,name:resource.name,
          role:resourceRole(resource),binding:structuredClone(resource.bindings.find(binding=>binding.target===outcome.target))}}:{})};
    })};
}
async function safeDirectory(path:string):Promise<void> {
  let current=resolve(path);
  while(true){
    try {const info=await lstat(current);if(info.isSymbolicLink()||!info.isDirectory())throw new Error('Dossier d’historique non sûr.');}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const parent=dirname(current);if(parent===current)break;current=parent;
  }
}
function validate(value:unknown):RigExportRecord {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Historique d’export invalide.');
  const row=value as RigExportRecord;
  if(!UUID.test(row.id)||typeof row.rigId!=='string'||!row.rigId||!Number.isSafeInteger(row.rigRevision)||row.rigRevision<0||
    !/^\d{4}-\d{2}-\d{2}T/.test(row.createdAt)||!Number.isFinite(Date.parse(row.createdAt))||
    !/^[a-f0-9]{64}$/.test(row.rigSha256)||!['headrush','valeton','tone3000','json','pdf'].includes(row.target)||
    !['file','device'].includes(row.mode)||typeof row.exportName!=='string'||typeof row.rigName!=='string'||
    !Array.isArray(row.chain)||row.chain.length>40||row.chain.some(block=>!block||typeof block.modelName!=='string'||typeof block.enabled!=='boolean'||
      !block.settings||typeof block.settings!=='object'||Array.isArray(block.settings))||
    (row.fileSha256!==undefined&&!/^[a-f0-9]{64}$/.test(row.fileSha256)))throw new Error('Historique d’export invalide.');
  return row;
}
/** Append-only local journal. No source binary, credentials or mutable file references are required to read it. */
export class ExportHistoryVault {
  constructor(readonly directory:string){}
  async append(record:RigExportRecord):Promise<void> {
    validate(record);const raw=JSON.stringify(record);
    if(Buffer.byteLength(raw)>LIMIT)throw new Error('Historique d’export trop volumineux.');
    await safeDirectory(this.directory);await mkdir(this.directory,{recursive:true});await safeDirectory(this.directory);
    const file=join(this.directory,`${record.id}.json`),temporary=join(this.directory,`.${randomUUID()}.tmp`);
    try {await writeFile(temporary,raw,{flag:'wx',mode:0o600});await link(temporary,file);}
    finally {await unlink(temporary).catch(()=>undefined);}
  }
  async list(rigId:string):Promise<RigExportRecord[]> {
    if(typeof rigId!=='string'||rigId.length>128)throw new Error('Identifiant de rig invalide.');
    await safeDirectory(this.directory);
    let names:string[];try{names=await readdir(this.directory);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
    const records:RigExportRecord[]=[];
    for(const name of names.filter(name=>UUID.test(name.slice(0,-5))&&name.endsWith('.json'))){
      const file=join(this.directory,name),info=await lstat(file);
      if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>LIMIT)throw new Error('Fichier d’historique non sûr.');
      const raw=await readFile(file);if(raw.byteLength>LIMIT)throw new Error('Historique d’export trop volumineux.');
      const record=validate(JSON.parse(raw.toString('utf8')));
      if(name!==`${record.id}.json`)throw new Error('Identité d’historique incohérente.');
      if(record.rigId===rigId)records.push(record);
    }
    return records.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  }
}
