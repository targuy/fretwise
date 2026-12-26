/** Local preferences and OS-encrypted credentials. Public methods never return key material. */
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { AICredentialStatus, AIKeyProvider, AIProviderId, AppSettings, Locale } from '../src/domain.js';
import { AI_PROVIDER_IDS as providers, MODEL_ID, isAIProvider, normalizeBaseUrl, providerInfo } from '../src/ai-providers.js';

const locales:Locale[]=['fr','en','zh','ja','es','pt','de'];
const object=(value:unknown):Record<string,unknown>=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Paramètres invalides.');
  return value as Record<string,unknown>;
};

/** Bounded, symlink-free reads; no private JSON or parse detail is included in errors. */
export function readPrivateJson(path:string):Record<string,unknown> {
  try {
    let component=resolve(path);
    while(true) {
      try {if(lstatSync(component).isSymbolicLink())throw new Error('unsafe');}
      catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      const parent=dirname(component);if(parent===component)break;component=parent;
    }
    const info=lstatSync(path);
    if(!info.isFile()||info.size>65536)throw new Error('invalid');
    const bytes=readFileSync(path);if(bytes.length>65536)throw new Error('invalid');
    return object(JSON.parse(bytes.toString('utf8')));
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT')return {};
    throw new Error('Configuration locale illisible.');
  }
}

function publish(path:string,value:unknown):void {
  // Validate existing ancestry before replacing a destination. Never follow a linked settings file.
  readPrivateJson(path);
  mkdirSync(dirname(path),{recursive:true});
  const temporary=`${path}.${randomUUID()}.tmp`;let descriptor:number|undefined;
  try {
    descriptor=openSync(temporary,'wx',0o600);writeFileSync(descriptor,JSON.stringify(value));fsyncSync(descriptor);
    closeSync(descriptor);descriptor=undefined;renameSync(temporary,path);
  } finally {if(descriptor!==undefined)closeSync(descriptor);if(existsSync(temporary))unlinkSync(temporary);}
}

const configDirectory=()=>process.env.FRETWISE_CONFIG_DIR||join(homedir(),'.fretwise');
export function validateSettings(value:unknown):AppSettings {
  const row=object(value),ai=object(row.ai);
  if(Object.keys(row).some(key=>!['language','ownedDevices','ai','revision'].includes(key))||!locales.includes(row.language as Locale)||
    !Array.isArray(row.ownedDevices)||row.ownedDevices.length>3||new Set(row.ownedDevices).size!==row.ownedDevices.length||
    row.ownedDevices.some(device=>!['headrush','valeton','tone3000'].includes(device))||
    !Number.isSafeInteger(row.revision)||Number(row.revision)<0||
    Object.keys(ai).some(key=>!['provider','openaiModel','anthropicModel','webSearch','models','baseUrls'].includes(key))||
    ai.provider!=='manual'&&!isAIProvider(ai.provider)||typeof ai.webSearch!=='boolean')throw new Error('Paramètres invalides.');
  for(const key of ['openaiModel','anthropicModel'])if(typeof ai[key]!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(ai[key]))throw new Error('Nom de modèle IA invalide.');
  const result=structuredClone(row) as unknown as AppSettings;
  // Optional maps: a settings file written before these providers existed stays valid.
  if(ai.models!==undefined)for(const [provider,model] of Object.entries(object(ai.models))) {
    if(!isAIProvider(provider)||provider==='openai'||provider==='anthropic')throw new Error('Paramètres invalides.');
    if(typeof model!=='string'||model&&!MODEL_ID.test(model))throw new Error('Nom de modèle IA invalide.');
  }
  if(ai.baseUrls!==undefined)for(const [provider,address] of Object.entries(object(ai.baseUrls))) {
    // Only a server chosen by the user has an address to choose: a key never leaves its own service.
    if(!isAIProvider(provider)||providerInfo(provider).defaultUrl===undefined||typeof address!=='string')throw new Error('Paramètres invalides.');
    result.ai.baseUrls![provider]=normalizeBaseUrl(provider,address);
  }
  return result;
}

/** First-run compatibility imports preferences only, never credentials. */
export function legacyPreferences():AppSettings {
  const old=readPrivateJson(join(configDirectory(),'rig-ai.json'));
  if(old.web_search!==undefined&&typeof old.web_search!=='boolean')throw new Error('Préférence de recherche IA invalide.');
  return validateSettings({language:'fr',ownedDevices:['headrush','valeton','tone3000'],revision:0,ai:{
    provider:old.mode??'manual',openaiModel:old.openai_model??'gpt-5.6-terra',anthropicModel:old.anthropic_model??'claude-sonnet-4-6',webSearch:old.web_search!==false,
  }});
}

export class SettingsStore {
  private value:AppSettings;
  constructor(readonly path:string,initial?:AppSettings) {
    if(existsSync(path))this.value=validateSettings(readPrivateJson(path));
    else {
      let seed=initial;
      if(!seed)try {seed=legacyPreferences();}catch {seed={language:'fr',ownedDevices:['headrush','valeton','tone3000'],revision:0,
        ai:{provider:'manual',openaiModel:'gpt-5.6-terra',anthropicModel:'claude-sonnet-4-6',webSearch:true}};}
      this.value=validateSettings(seed);publish(path,this.value);
    }
  }
  get():AppSettings {return structuredClone(this.value);}
  save(value:unknown):AppSettings {
    const next=validateSettings(value);
    // Reread disk also detects a stale second store instance; publication is synchronous in main.
    const current=validateSettings(readPrivateJson(this.path));
    if(next.revision!==current.revision)throw new Error('Paramètres modifiés ailleurs. Rechargez avant d’enregistrer.');
    next.revision++;publish(this.path,next);this.value=next;return this.get();
  }
  setLanguage(language:unknown,revision:unknown):AppSettings {
    const current=validateSettings(readPrivateJson(this.path));
    return this.save({...current,language,revision});
  }
}

export interface SecureStorage {
  available():boolean;
  encrypt(value:string):Uint8Array;
  decrypt(value:Uint8Array):string;
}
interface CredentialRecord {schema:1;providers:Partial<Record<AIKeyProvider,{mode:'disabled'}|{mode:'local';encrypted:string}>>}
type LegacyCredential={key:string;source:'legacy'|'environment'|'none'};
function validKey(value:unknown):string {
  if(typeof value!=='string'||!/^[\x21-\x7e]{16,512}$/.test(value.trim()))throw new Error('Clé IA invalide.');
  return value.trim();
}
export function legacyCredential(provider:AIKeyProvider):LegacyCredential {
  // A key found elsewhere on the computer is never sent to an address typed by the user.
  if(providerInfo(provider).defaultUrl!==undefined)return {key:'',source:'none'};
  const variable=`${provider.toUpperCase()}_API_KEY`,environment=process.env[variable];
  if(environment)return {key:validKey(environment),source:'environment'};
  const secrets=readPrivateJson(process.env.FRETWISE_RIG_AI_SECRETS_FILE||join(configDirectory(),'rig-ai-secrets.json'));
  const key=secrets[variable];return key?{key:validKey(key),source:'legacy'}:{key:'',source:'none'};
}

export class CredentialStore {
  constructor(readonly path:string,private readonly secure:SecureStorage,
    private readonly fallback:(provider:AIKeyProvider)=>LegacyCredential=legacyCredential){}

  private read():CredentialRecord {
    const value=readPrivateJson(this.path);
    if(!existsSync(this.path))return {schema:1,providers:{}};
    if(value.schema!==1||Object.keys(value).some(key=>!['schema','providers'].includes(key)))throw new Error('Stockage des clés invalide.');
    const entries=object(value.providers);
    for(const [provider,value] of Object.entries(entries)) {
      const entry=object(value);
      if(!isAIProvider(provider)||typeof entry.mode!=='string'||!['local','disabled'].includes(entry.mode)||
        Object.keys(entry).some(key=>!['mode','encrypted'].includes(key))||
        (entry.mode==='local'&&(typeof entry.encrypted!=='string'||entry.encrypted.length>16384||Buffer.from(entry.encrypted,'base64').toString('base64')!==entry.encrypted||!entry.encrypted))||
        (entry.mode==='disabled'&&entry.encrypted!==undefined))throw new Error('Stockage des clés invalide.');
    }
    return value as unknown as CredentialRecord;
  }

  key(provider:AIKeyProvider):string {
    const entry=this.read().providers[provider];
    if(entry?.mode==='disabled')return '';
    if(entry?.mode==='local') {
      if(!this.secure.available())throw new Error('Chiffrement système indisponible. Aucune clé locale lisible.');
      try {return validKey(this.secure.decrypt(Buffer.from(entry.encrypted,'base64')));}
      catch {throw new Error('Clé locale illisible. Ressaisissez-la dans les paramètres.');}
    }
    return this.fallback(provider).key;
  }

  status():AICredentialStatus {
    const result={} as AICredentialStatus;
    for(const provider of providers) {
      try {
        const entry=this.read().providers[provider];
        const source=entry?.mode??this.fallback(provider).source;
        let configured=false;try {configured=Boolean(this.key(provider));}catch { /* Public state never includes decrypt errors. */ }
        result[provider]={configured,source};
      } catch {result[provider]={configured:false,source:'none'};}
    }
    return result;
  }

  configure(value:unknown):AICredentialStatus {
    const input=object(value),provider=input.provider as AIKeyProvider;
    if(!providers.includes(provider)||typeof input.action!=='string'||!['save','remove','reuse'].includes(input.action)||Object.keys(input).some(key=>!['provider','action','key'].includes(key)))throw new Error('Action de clé IA invalide.');
    const document=this.read();
    if(input.action==='save') {
      const key=validKey(input.key);
      if(!this.secure.available())throw new Error('Chiffrement système indisponible. Clé non enregistrée ; aucun stockage en clair.');
      let encrypted:Uint8Array;
      try {encrypted=this.secure.encrypt(key);}catch {throw new Error('Chiffrement de la clé impossible.');}
      if(!encrypted.byteLength||encrypted.byteLength>12288)throw new Error('Chiffrement de la clé impossible.');
      document.providers[provider]={mode:'local',encrypted:Buffer.from(encrypted).toString('base64')};
    } else {
      if(input.key!==undefined)throw new Error('Clé inattendue pour cette action.');
      if(input.action==='remove')document.providers[provider]={mode:'disabled'};else delete document.providers[provider];
    }
    publish(this.path,document);return this.status();
  }
}
