import { existsSync, readFileSync, statSync, mkdirSync, openSync, writeFileSync,
  fsyncSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { object } from './store.js';

export interface HeadrushConnection { host: string; allowWrite: boolean; revision: number }

/** Accept only an explicit device hostname/IPv4 and optional TCP port. */
export function validateHeadrushHost(value: unknown): string {
  if(typeof value!=='string') throw new Error('Adresse HeadRush requise.');
  const host=value.trim().toLowerCase();
  const match=/^([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::([0-9]{1,5}))?$/.exec(host);
  if(!match || match[1].split('.').some(part=>!part || part.length>63 || part.startsWith('-') || part.endsWith('-')) ||
      (match[2] && (Number(match[2])<1 || Number(match[2])>65535)) ||
      (/^[0-9.]+$/.test(match[1]) && isIP(match[1])!==4)) {
    throw new Error('Adresse HeadRush : nom ou IPv4, port optionnel. Ne pas saisir d’URL ni de chemin.');
  }
  return match[1]+(match[2]?`:${Number(match[2])}`:'');
}

/** One-time migration of the address only. Prior write permissions are never inherited. */
export function legacyHeadrushHost(): string {
  const environment=process.env.FRETWISE_CORE_HOST;
  if(environment) return validateHeadrushHost(environment);
  const path=join(process.env.FRETWISE_CONFIG_DIR || join(homedir(),'.fretwise'),'config.json');
  try {
    if(existsSync(path) && statSync(path).isFile() && statSync(path).size<=128*1024) {
      const config=object(JSON.parse(readFileSync(path,'utf8')));
      if(config.headrush_host) return validateHeadrushHost(config.headrush_host);
    }
  } catch { /* Optional historical address only; a new installation can use mDNS. */ }
  return 'headrushcore.local';
}

export class HeadrushConnectionStore {
  private current: HeadrushConnection;
  constructor(private readonly path: string, fallbackHost:string|(()=>string)='headrushcore.local') {
    if(existsSync(path)) {
      if(statSync(path).size>4096) throw new Error('Configuration HeadRush trop volumineuse.');
      this.current=this.validate(JSON.parse(readFileSync(path,'utf8')));
    } else this.current={host:validateHeadrushHost(typeof fallbackHost==='function'?fallbackHost():fallbackHost),allowWrite:false,revision:0};
  }
  private validate(value: unknown): HeadrushConnection {
    const input=object(value);
    if(typeof input.allowWrite!=='boolean' || !Number.isSafeInteger(input.revision) || Number(input.revision)<0) {
      throw new Error('Configuration HeadRush invalide.');
    }
    return {host:validateHeadrushHost(input.host),allowWrite:input.allowWrite,revision:Number(input.revision)};
  }
  get(): HeadrushConnection { return {...this.current}; }
  save(value: unknown): HeadrushConnection {
    const candidate=this.validate(value);
    if(candidate.revision!==this.current.revision) throw new Error('Connexion modifiée : actualiser avant de sauvegarder.');
    const next={...candidate,revision:candidate.revision+1};
    mkdirSync(dirname(this.path),{recursive:true});
    const temp=`${this.path}.${randomUUID()}.tmp`;
    let fd:number|undefined;
    try {
      fd=openSync(temp,'wx',0o600);writeFileSync(fd,JSON.stringify(next,null,2));fsyncSync(fd);
      closeSync(fd);fd=undefined;renameSync(temp,this.path);this.current=next;
    } finally {if(fd!==undefined) closeSync(fd);if(existsSync(temp)) unlinkSync(temp);}
    return this.get();
  }
}
