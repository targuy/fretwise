/** Short-lived musical research receipts. No credentials or persisted user data. */
import { createHash } from 'node:crypto';
import type { Locale, Rig } from '../src/domain.js';

export const RESEARCH_CACHE_TTL_MS=30*60*1000;
const MAX_RECEIPTS=20;
const MAX_RECEIPT_BYTES=512*1024;

export interface ResearchSubject {
  provider:string; model:string; language:Locale; description:string; kind:Rig['kind'];
  rig?:Pick<Rig,'name'|'description'|'kind'|'tags'|'notes'>;
}
export interface ResearchReceipt {
  subjectKey:string; researchedAt:string; responseText:string; sources:string[];
}

/** Exact semantic identity; revisions, block settings and adaptation UUIDs do not define a song. */
export function researchSubjectKey(subject:ResearchSubject):string {
  return createHash('sha256').update(JSON.stringify({provider:subject.provider,model:subject.model,
    language:subject.language,description:subject.description.trim(),kind:subject.kind,
    rig:subject.rig?{name:subject.rig.name,description:subject.rig.description,kind:subject.rig.kind,tags:subject.rig.tags,notes:subject.rig.notes}:undefined})).digest('hex');
}

export class ResearchCache {
  private readonly receipts=new Map<string,ResearchReceipt>();
  clear():void {this.receipts.clear();}
  delete(subject:ResearchSubject):void {this.receipts.delete(researchSubjectKey(subject));}
  get(subject:ResearchSubject,now=Date.now()):ResearchReceipt|undefined {
    const key=researchSubjectKey(subject),receipt=this.receipts.get(key);
    if(!receipt)return undefined;
    const age=now-Date.parse(receipt.researchedAt);
    if(!Number.isFinite(age)||age<0||age>=RESEARCH_CACHE_TTL_MS){this.receipts.delete(key);return undefined;}
    return structuredClone(receipt);
  }
  /** Only callers which verified a completed actual search may submit a receipt. */
  put(subject:ResearchSubject,responseText:string,sources:string[],now=Date.now()):ResearchReceipt|undefined {
    if(!responseText.trim()||!sources.length)return undefined;
    const receipt:ResearchReceipt={subjectKey:researchSubjectKey(subject),researchedAt:new Date(now).toISOString(),responseText,sources:[...sources]};
    if(Buffer.byteLength(JSON.stringify(receipt))>MAX_RECEIPT_BYTES)return undefined;
    this.receipts.delete(receipt.subjectKey);this.receipts.set(receipt.subjectKey,receipt);
    while(this.receipts.size>MAX_RECEIPTS)this.receipts.delete(this.receipts.keys().next().value!);
    return structuredClone(receipt);
  }
  /** Generated rig identity is a second route to the same original researched request. */
  alias(subject:ResearchSubject,receipt:ResearchReceipt):void {
    if(!this.getByReceipt(receipt))return;
    const key=researchSubjectKey(subject);
    this.receipts.set(key,{...structuredClone(receipt),subjectKey:key});
    while(this.receipts.size>MAX_RECEIPTS)this.receipts.delete(this.receipts.keys().next().value!);
  }
  private getByReceipt(receipt:ResearchReceipt):boolean {
    const age=Date.now()-Date.parse(receipt.researchedAt);
    return Number.isFinite(age)&&age>=0&&age<RESEARCH_CACHE_TTL_MS;
  }
}
