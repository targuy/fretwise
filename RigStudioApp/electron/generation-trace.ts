/** Main-process generation evidence. Credential values and binary captures never belong here. */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile, link, unlink } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import type { AdaptationVariant, DesignTarget, Equipment, GenerationTraceSummary, Rig, Setting, ToneResource } from '../src/domain.js';
import { contentHash, type ContextManifest, type generationContextSnapshots } from './ai-context.js';
import { resourceEligibleForAI, resourceUsableForBlock, equipmentStage, equipmentResourceKind, resourceRole } from '../src/resource-policy.js';
import { assertHeadRushModelSelections } from './headrush.js';
import type { ResearchReceipt } from './research-cache.js';

export interface GenerationAlternative { equipmentId:string; resourceId?:string; settings?:Record<string,Setting>; reason:string }
export interface GenerationBlockDecision { blockIndex:number; reason:string; alternatives:GenerationAlternative[]; noAlternativeReason?:string }
export interface GenerationTrace {
  schemaVersion:'rigstudio.generation.v1'; id:string; createdAt:string; provider:string; model:string; target:DesignTarget;
  variant?:AdaptationVariant;
  status:'accepted'|'rejected'; rigId:string; rigSha256:string; errors?:string[];
  validation?:{schema:boolean;native:boolean};
  /** Original dated research survives targeted corrections without another provider call. */
  researchEvidence?:ResearchReceipt;
  request:{instructions:string;prompt:string;payload:Record<string,unknown>};
  response:{raw:string;sources:string[];httpStatus?:number;redacted?:boolean;sha256?:string}; manifest:ContextManifest;
  snapshots:ReturnType<typeof generationContextSnapshots>;
  selection:{blocks:Rig['blocks'];blockDecisions:GenerationBlockDecision[];resourceDecisions:unknown;inheritedSettings?:Array<{blockIndex:number;parameterKeys:string[]}>};
}
export type GenerationTraceSink=(trace:GenerationTrace)=>Promise<void>;
const MAX_TRACE_BYTES=16*1024*1024;
// Provider response is limited to 2 MiB. JSON escaping can expand each byte to
// six bytes; selection repeats only the bounded validated subset of that answer,
// plus a dated research receipt bounded separately to 512 KiB.
const TRACE_RESPONSE_RESERVE=12*1024*1024+1024*1024;
export function assertTraceBudget(input:Pick<GenerationTrace,'request'|'snapshots'|'manifest'>):void {
  if(Buffer.byteLength(JSON.stringify(input))+TRACE_RESPONSE_RESERVE>MAX_TRACE_BYTES)
    throw new Error('Contexte de traçabilité IA trop volumineux. Aucune requête envoyée ; réduisez les descriptions de la bibliothèque.');
}
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/** Compare musical content after edits; database revision and generated block UUIDs are irrelevant. */
export function rigGenerationHash(rig:Rig):string {
  return contentHash({name:rig.name,description:rig.description,kind:rig.kind,tags:rig.tags,notes:rig.notes,
    blocks:rig.blocks.map(({id:_id,...block})=>block),native:rig.native?{sha256:rig.native.sha256,slot:rig.native.slot}:undefined,
    toneNative:rig.toneNative?{sha256:rig.toneNative.sha256}:undefined,
    ...(rig.adaptation?.variant?{variant:rig.adaptation.variant}:{})});
}
export function generationTraceSummary(trace:GenerationTrace):GenerationTraceSummary {
  if(trace.status!=='accepted')throw new Error('Une génération rejetée ne peut pas être associée à un rig.');
  return {id:trace.id,createdAt:trace.createdAt,provider:trace.provider,model:trace.model,
    catalogueSha256:trace.manifest.catalogueSha256,resourcesSha256:trace.manifest.resourcesSha256,rigSha256:trace.rigSha256,
    ...(trace.variant?{variant:trace.variant}:{})};
}
function reason(value:unknown):string {
  if(typeof value!=='string'||value.trim().length<20||value.length>1600)throw new Error('Justification IA absente ou trop courte : expliquer chaque choix et ses alternatives.');
  return value.trim();
}
function record(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Décision IA structurée invalide.');
  return value as Record<string,unknown>;
}
// These catalogue identities are second instances of the same amp/cab/file
// player, not different musical models. Never strip suffixes from arbitrary IDs.
const SECOND_INSTANCES=new Set(['Amp','Cab','ReValver Cab','IR','IR (1024)','Neural Amp Modeler'].map(name=>`headrush:${name} 2`));
function musicalModelId(id:string):string {return SECOND_INSTANCES.has(id)?id.slice(0,-2):id;}
function effectiveRole(model:Equipment,resource:ToneResource|undefined):string {
  return resource&&equipmentResourceKind(model)?resourceRole(resource):equipmentStage(model);
}
function resourceIdentity(resource:ToneResource|undefined,target:DesignTarget):string|undefined {
  if(!resource)return undefined;
  if(resource.localFile)return `${resource.kind}:sha256:${resource.localFile.sha256}`;
  const binding=resource.bindings.find(item=>item.target===target);
  if(binding?.fileName)return `${resource.kind}:${target}:${binding.fileName}`;
  if(binding?.slot!==undefined)return `${resource.kind}:${target}:slot:${binding.slot}`;
  return resource.id;
}
/** Every chosen block gets an explanation and real alternatives, or an explicit limitation. */
export function validateBlockDecisions(value:unknown,rig:Rig,equipment:Equipment[],resources:ToneResource[],target:DesignTarget):GenerationBlockDecision[] {
  if(!Array.isArray(value)||value.length!==rig.blocks.length)throw new Error('L’IA doit expliquer le choix de chaque bloc (blockDecisions).');
  const seen=new Set<number>();
  const result=value.map(item=>{
    const row=record(item),index=row.blockIndex;
    if(typeof index!=='number'||!Number.isInteger(index)||index<0||index>=rig.blocks.length||seen.has(index))throw new Error('Index de décision IA invalide ou dupliqué.');
    seen.add(index);const block=rig.blocks[index],selected=equipment.find(model=>model.id===block.equipmentId)!;
    const selectedResource=resources.find(resource=>resource.id===block.resourceId);
    if(!Array.isArray(row.alternatives)||row.alternatives.length>5)throw new Error('Liste d’alternatives IA invalide.');
    let duplicateCount=0;
    let incompatibleRoleCount=0;
    let invalidSettingCount=0;
    const alternatives=row.alternatives.flatMap(item=>{
      const alternative=record(item),model=equipment.find(model=>model.id===alternative.equipmentId);
      if(!model)throw new Error('Alternative IA absente du catalogue.');
      const answer:GenerationAlternative={equipmentId:model.id,reason:reason(alternative.reason)};
      let alternativeResource:ToneResource|undefined;
      if(alternative.resourceId!==undefined){
        const resource=resources.find(resource=>resource.id===alternative.resourceId);
        if(!resource||!resourceEligibleForAI(resource,target)||!resourceUsableForBlock(resource,model,{requireInstalled:true}))throw new Error('Alternative NAM/IR non éligible pour cette cible.');
        answer.resourceId=resource.id;alternativeResource=resource;
      }
      if(alternative.settings!==undefined){
        answer.settings={};
        for(const [key,value] of Object.entries(record(alternative.settings))){
          const parameter=model.parameters.find(parameter=>parameter.key===key);
          // An alternative is a suggestion beside a valid chosen block: a setting outside the
          // catalogue (a sibling model's key, a label for a numeric knob) is dropped and disclosed,
          // never applied, instead of discarding the whole validated rig.
          if(!parameter||typeof value!==typeof parameter.default||typeof value==='number'&&(!Number.isFinite(value)||parameter.min!==undefined&&value<parameter.min||parameter.max!==undefined&&value>parameter.max)||typeof value==='string'&&parameter.options&&!parameter.options.includes(value)) {
            invalidSettingCount++;continue;
          }
          answer.settings[key]=value as Setting;
        }
      }
      if(model.id.startsWith('headrush:'))assertHeadRushModelSelections({blocks:[{...block,equipmentId:model.id,enabled:true,settings:answer.settings??{},resourceId:answer.resourceId}]},equipment);
      if(equipmentResourceKind(model)&&!answer.resourceId)throw new Error('Alternative NAM/IR sans ressource installée et éligible.');
      const stage=effectiveRole(selected,selectedResource),otherStage=effectiveRole(model,alternativeResource);
      if(stage!=='other'&&otherStage!=='other'&&stage!==otherStage) {
        incompatibleRoleCount++;return [];
      }
      if(musicalModelId(answer.equipmentId)===musicalModelId(block.equipmentId)&&resourceIdentity(alternativeResource,target)===resourceIdentity(selectedResource,target)&&Object.entries(answer.settings??{}).every(([key,value])=>block.settings[key]===value)) {
        duplicateCount++;return [];
      }
      return [answer];
    });
    const decision:GenerationBlockDecision={blockIndex:index,reason:reason(row.reason),alternatives};
    // A redundant comparison is not a broken signal chain. Keep the raw provider
    // answer in the trace and explicitly disclose its lack of a distinct proposal.
    if(duplicateCount)decision.reason+=` Comparaison IA corrigée : ${duplicateCount} proposition(s) identique(s) au choix retenu écartée(s).`;
    if(incompatibleRoleCount)decision.reason+=` Comparaison IA corrigée : ${incompatibleRoleCount} proposition(s) de rôle musical incompatible écartée(s) ; aucun remplacement automatique.`;
    if(invalidSettingCount)decision.reason+=` Comparaison IA corrigée : ${invalidSettingCount} réglage(s) d’alternative hors catalogue écarté(s).`;
    if(!alternatives.length)decision.noAlternativeReason=duplicateCount||incompatibleRoleCount
      ? 'Les comparaisons IA étaient identiques ou de rôle incompatible ; aucune alternative distincte validée dans cette réponse.'
      : reason(row.noAlternativeReason);
    return decision;
  });
  return result.sort((a,b)=>a.blockIndex-b.blockIndex);
}
export function assertTraceSafe(trace:GenerationTrace,secrets:string[]=[]):void {
  if(!trace||typeof trace!=='object'||Array.isArray(trace))throw new Error('Trace IA invalide.');
  const serialized=JSON.stringify(trace);
  if(Buffer.byteLength(serialized)>MAX_TRACE_BYTES)throw new Error('Trace IA trop volumineuse.');
  if(secrets.some(secret=>secret&&serialized.includes(secret))||/"(?:authorization|x-api-key|apiKey|api_key|dataBase64)"\s*:/i.test(serialized))throw new Error('Trace IA refusée : donnée confidentielle détectée.');
  if(trace.schemaVersion!=='rigstudio.generation.v1'||!ID.test(trace.id)||!/^\d{4}-\d{2}-\d{2}T/.test(trace.createdAt)||!['accepted','rejected'].includes(trace.status))throw new Error('Trace IA invalide.');
}
async function safeParents(path:string):Promise<void> {
  let current=resolve(path);
  while(true){try{const info=await lstat(current);if(info.isSymbolicLink()||!info.isDirectory())throw new Error('Dossier de traces non sûr.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const parent=dirname(current);if(parent===current)break;current=parent;}
}
export class GenerationTraceVault {
  constructor(private readonly directory:string){}
  async save(trace:GenerationTrace):Promise<void> {
    assertTraceSafe(trace);await safeParents(this.directory);await mkdir(this.directory,{recursive:true});await safeParents(this.directory);
    const file=join(this.directory,`${trace.id}.json`),temporary=join(this.directory,`.${trace.id}.${randomUUID()}.tmp`);
    try {await writeFile(temporary,JSON.stringify(trace),{flag:'wx',mode:0o600});await link(temporary,file);}
    finally {await unlink(temporary).catch(()=>undefined);}
  }
  async read(id:string):Promise<GenerationTrace> {
    if(!ID.test(id))throw new Error('Identifiant de trace IA invalide.');await safeParents(this.directory);
    const file=join(this.directory,`${id}.json`),info=await lstat(file);
    if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>MAX_TRACE_BYTES)throw new Error('Fichier de trace IA non sûr.');
    const raw=await readFile(file);if(raw.byteLength>MAX_TRACE_BYTES)throw new Error('Trace IA trop volumineuse.');
    let trace:GenerationTrace;try{trace=JSON.parse(raw.toString('utf8')) as GenerationTrace;}catch{throw new Error('Trace IA illisible.');}
    assertTraceSafe(trace);if(trace.id!==id)throw new Error('Identité de trace IA incohérente.');return trace;
  }
}
