/** User-selected NAM/WAV files retained locally; no download, audio inference or device write. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, link, rename, unlink } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import { validateResource } from './store.js';
import { enrichResources, inspectNamEvidence } from './resource-enrichment.js';
import { calibrateNamResource } from './nam-calibration.js';

export const MAX_RESOURCE_FILE_BYTES=64*1024*1024;
const MAX_BATCH_BYTES=256*1024*1024;
type LocalFile=NonNullable<ToneResource['localFile']>;
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
class ResourceFileIntegrityError extends Error {}
const pendingRetains=new Map<string,Promise<void>>();

async function readBounded(path:string):Promise<Buffer> {
  const handle=await open(path,'r');
  try {
    const before=await handle.stat();
    if(!before.isFile()||before.size<1||before.size>MAX_RESOURCE_FILE_BYTES)throw new Error('Fichier NAM/IR attendu, de 1 octet à 64 Mio.');
    const bytes=Buffer.alloc(before.size);let position=0;
    while(position<bytes.length) {
      const part=await handle.read(bytes,position,bytes.length-position,position);
      if(!part.bytesRead)throw new Error('Fichier modifié pendant sa lecture. Recommencez l’import.');
      position+=part.bytesRead;
    }
    const extra=await handle.read(Buffer.alloc(1),0,1,position),after=await handle.stat();
    if(extra.bytesRead||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw new Error('Fichier modifié pendant sa lecture. Recommencez l’import.');
    return bytes;
  } finally {await handle.close();}
}

/** Validate the RIFF container only. Neither frequency response nor cabinet role is inferred. */
function waveContainer(bytes:Buffer):void {
  if(bytes.length<12||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)!==bytes.length-8)throw new Error('Conteneur WAV RIFF incomplet ou non pris en charge.');
  let position=12,format=false,data=false,alignment=0,dataLength=0,chunks=0;
  while(position<bytes.length) {
    if(++chunks>4096||position+8>bytes.length)throw new Error('Structure WAV invalide.');
    const type=bytes.toString('ascii',position,position+4),length=bytes.readUInt32LE(position+4),start=position+8,end=start+length;
    if(end>bytes.length||end+(length%2)>bytes.length)throw new Error('Chunk WAV tronqué.');
    if(type==='fmt ') {
      if(format||length<16||bytes.readUInt16LE(start+2)<1||bytes.readUInt32LE(start+4)<1||bytes.readUInt16LE(start+12)<1)throw new Error('Format WAV invalide.');
      format=true;alignment=bytes.readUInt16LE(start+12);
    } else if(type==='data') {
      if(data||length<1)throw new Error('Données WAV absentes ou ambiguës.');
      data=true;dataLength=length;
    }
    position=end+(length%2);
  }
  if(!format||!data||dataLength%alignment!==0)throw new Error('Chunks fmt/data WAV absents ou incomplets.');
}

function inspect(bytes:Buffer,format:LocalFile['format']):Record<string,unknown> {
  if(format==='wav') {waveContainer(bytes);return {containerValidation:'riff-wave-structure',compatibilityVerified:false};}
  let model:unknown;
  try {model=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,''));}
  catch {throw new Error('Fichier .nam : objet JSON UTF-8 attendu.');}
  if(!model||typeof model!=='object'||Array.isArray(model))throw new Error('Fichier .nam : objet JSON attendu.');
  // Structural JSON validation deliberately does not claim a supported NAM architecture.
  return {containerValidation:'json-object',compatibilityVerified:false,namEvidence:inspectNamEvidence(bytes)};
}

export class ResourceFileVault {
  constructor(readonly directory:string){}

  /** Retain exact recovered bytes once, regardless of disk/archive/software origin. */
  async importBytes(bytes: Uint8Array, fileName: string, existing: ToneResource[]): Promise<ToneResource> {
    const format = extname(fileName).toLowerCase() === '.nam' ? 'nam' : extname(fileName).toLowerCase() === '.wav' ? 'wav' : undefined;
    if (!format || !bytes.byteLength || bytes.byteLength > MAX_RESOURCE_FILE_BYTES || basename(fileName) !== fileName) throw new Error('Fichier NAM/IR récupéré invalide.');
    const content = Buffer.from(bytes), inspection = inspect(content, format);
    const file: LocalFile = { sha256: sha(content), byteLength: content.length, fileName, format };
    const id = `local:${file.sha256}`, previous = existing.find(item => item.id === id);
    const resource = validateResource(enrichResources([previous ? { ...previous, localFile: previous.localFile ?? file, metadata: { ...previous.metadata, ...inspection } } : {
      id, url: '', name: file.fileName, description: 'Fichier conservé localement. Rôle sonore et compatibilité à renseigner et vérifier.',
      kind: format === 'nam' ? 'nam' : 'ir', role: 'unknown', aiEnabled: true, localFile: file,
      metadata: { source: 'local-file', ...inspection, contentKnown: false, installationVerified: false },
      retrievedAt: new Date().toISOString(), bindings: [], revision: 0,
    }]).resources[0]);
    await this.retain(content, file);
    return format === 'nam' ? calibrateNamResource(resource, content) : resource;
  }

  private path(file:LocalFile):string {
    if(!/^[a-f0-9]{64}$/.test(file.sha256)||!['nam','wav'].includes(file.format))throw new Error('Référence de fichier local invalide.');
    return join(this.directory,`${file.sha256}.${file.format}`);
  }

  async read(file:LocalFile):Promise<Buffer> {
    const path=this.path(file);let info;
    try {info=await lstat(path);}
    catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')throw new Error('Copie locale NAM/IR absente. Réimportez le fichier original.');throw error;}
    if(!info.isFile()||info.isSymbolicLink()||info.size!==file.byteLength)throw new ResourceFileIntegrityError('Copie locale NAM/IR modifiée. Réimportez le fichier original.');
    const bytes=await readBounded(path);
    if(bytes.length!==file.byteLength||sha(bytes)!==file.sha256)throw new ResourceFileIntegrityError('Empreinte de copie locale NAM/IR différente. Réimportez le fichier original.');
    return bytes;
  }

  private async existing(file:LocalFile):Promise<'missing'|'valid'|'damaged'> {
    const path=this.path(file);
    let info;
    try {info=await lstat(path);}
    catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return 'missing';throw error;}
    if(!info.isFile()||info.isSymbolicLink())throw new Error('Emplacement de copie NAM/IR non régulier. Aucun élément déplacé ; rétablissez un fichier local dans la bibliothèque.');
    try {await this.read(file);return 'valid';}
    catch(error) {if(error instanceof ResourceFileIntegrityError)return 'damaged';throw error;}
  }

  private async retain(bytes:Buffer,file:LocalFile):Promise<void> {
    const key=resolve(this.path(file)),previous=pendingRetains.get(key)??Promise.resolve();
    let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve;});pendingRetains.set(key,pending);
    await previous;
    try {await this.publish(bytes,file);}
    finally {release();if(pendingRetains.get(key)===pending)pendingRetains.delete(key);}
  }

  /** Preserve damaged bytes before replacing the hash-addressed copy with verified original bytes. */
  private async publish(bytes:Buffer,file:LocalFile):Promise<void> {
    await mkdir(this.directory,{recursive:true});
    const path=this.path(file);
    if(await this.existing(file)==='valid')return;
    const temporary=`${path}.${randomUUID()}.tmp`,handle=await open(temporary,'wx',0o600);
    try {
      await handle.writeFile(bytes);await handle.sync();await handle.close();
      const current=await this.existing(file);
      if(current==='valid')return;
      if(current==='damaged') {
        const quarantine=join(this.directory,'quarantine');await mkdir(quarantine,{recursive:true});
        await rename(path,join(quarantine,`${file.sha256}.${randomUUID()}.${file.format}.damaged`));
      }
      try {await link(temporary,path);}
      catch(error) {if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;await this.read(file);}
    } finally {await handle.close().catch(()=>undefined);await unlink(temporary).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});}
  }

  /** Existing user roles, confirmations and opt-outs survive repeated imports of identical bytes. */
  async importFiles(paths:string[],existing:ToneResource[]):Promise<ToneResource[]> {
    if(!paths.length||paths.length>20)throw new Error('Importer de 1 à 20 fichiers NAM/IR à la fois.');
    const resources:ToneResource[]=[];const seen=new Set<string>();let total=0;
    for(const path of paths) {
      const extension=extname(path).toLowerCase(),format=extension==='.nam'?'nam':extension==='.wav'?'wav':undefined;
      if(!format)throw new Error('Choisir des fichiers .nam ou .wav.');
      const bytes=await readBounded(path);total+=bytes.length;
      if(total>MAX_BATCH_BYTES)throw new Error('Lot NAM/IR supérieur à 256 Mio.');
      const inspection=inspect(bytes,format),file:LocalFile={sha256:sha(bytes),byteLength:bytes.length,fileName:basename(path),format};
      const id=`local:${file.sha256}`;
      if(seen.has(id))continue;seen.add(id);
      const previous=existing.find(item=>item.id===id);
      let resource=validateResource(enrichResources([previous ? {...previous,metadata:{...previous.metadata,...inspection}} : {
        id,url:'',name:file.fileName,description:'Fichier conservé localement. Rôle sonore et compatibilité à renseigner et vérifier.',
        kind:format==='nam'?'nam':'ir',role:'unknown',aiEnabled:true,localFile:file,
        metadata:{source:'local-file',...inspection,contentKnown:false,installationVerified:false},
        retrievedAt:new Date().toISOString(),bindings:[],revision:0,
      }]).resources[0]);
      if(format==='nam')resource=validateResource(calibrateNamResource(resource,bytes));
      await this.retain(bytes,file);resources.push(resource);
    }
    return resources;
  }
}

/** Refresh remote facts while preserving every explicitly user-owned catalogue choice. */
export function mergeToneRefresh(incoming:ToneResource,previous?:ToneResource):ToneResource {
  return validateResource({...incoming,bindings:previous?.bindings??incoming.bindings,revision:previous?.revision??0,
    name:previous?.name??incoming.name,description:previous?.description??incoming.description,
    role:previous?.role??incoming.role,aiEnabled:previous?.aiEnabled??incoming.aiEnabled,
    metadata:{...previous?.metadata,...incoming.metadata,
      ...(previous?.metadata.enrichment?{enrichment:previous.metadata.enrichment}:{}),
      ...(previous?.metadata.roleUserConfirmed!==undefined?{roleUserConfirmed:previous.metadata.roleUserConfirmed}:{}),
      ...(previous?.metadata.descriptionUserConfirmed!==undefined?{descriptionUserConfirmed:previous.metadata.descriptionUserConfirmed}:{}),
    },
    ...(previous?.localFile?{localFile:previous.localFile}:{}),
  });
}
