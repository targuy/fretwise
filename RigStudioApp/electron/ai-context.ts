/** Lossless context packing. No model, enum option or resource is silently dropped. */
import { createHash } from 'node:crypto';
import type { AdaptationVariant, DesignTarget, Equipment, Locale, Rig, ToneResource, Setting, Parameter } from '../src/domain.js';
import { generationResourcePolicy, resourceRole, resourceInstalledForTarget, resourceIsAIEnabled, resourceUsableForBlock, equipmentResourceKind } from '../src/resource-policy.js';

export const AI_CONTEXT_VERSION='rigstudio.context.v3';
export const MAX_AI_PROMPT_BYTES=512*1024;
export function canonicalJSON(value:unknown):string {
  const normalize=(item:unknown):unknown=>Array.isArray(item)?item.map(normalize):item&&typeof item==='object'
    ?Object.fromEntries(Object.entries(item).filter(([,value])=>value!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>[key,normalize(value)])):item;
  return JSON.stringify(normalize(value));
}
export const contentHash=(value:unknown):string=>createHash('sha256').update(canonicalJSON(value)).digest('hex');
export interface ResourceManifestEntry {
  id:string; name:string; kind:ToneResource['kind']; role:ReturnType<typeof resourceRole>;
  eligible:boolean; reasons:string[]; retained:boolean; source?:string; confidence:string;
  descriptionPresent:boolean; resourceSha256:string;
}
export interface ContextManifest {
  version:typeof AI_CONTEXT_VERSION; catalogueSha256:string; resourcesSha256:string;
  equipmentIds:string[]; resources:ResourceManifestEntry[];
  promptBytes:number; equipmentPacked:boolean; resourceTextPacked:boolean;
  excludedEquipment?:Array<{equipmentId:string;reason:string}>;
  projection:string[];
}
const metadataKeys=['source','gearType','capturedAt','observedAt','provenance','confidence','roleConfidence','descriptionConfidence',
  'descriptionSource','contentKnown','installationVerified','categories','keywords','tags','gear','amp','cab','microphone','captureSettings','musicalNotes','attribution'] as const;
function evidence(resource:ToneResource):Record<string,unknown> {
  const selected=Object.fromEntries(metadataKeys.filter(key=>Object.hasOwn(resource.metadata,key)).map(key=>[key,resource.metadata[key]]));
  const enrichment=resource.metadata.enrichment;
  if(enrichment&&typeof enrichment==='object'&&!Array.isArray(enrichment)){
    const row=enrichment as Record<string,unknown>,classification=row.classification;
    selected.enrichment={...Object.fromEntries(['description','titles','keywords','sourceLinks','warnings','fileIdentityVerified'].filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])),
      classification:classification&&typeof classification==='object'?Object.fromEntries(Object.entries(classification).filter(([key])=>['role','status'].includes(key))):undefined};
  }
  return selected;
}
function resourceProjection(resource:ToneResource,target:DesignTarget) {
  const proof=evidence(resource),enrichment=proof.enrichment as Record<string,unknown>|undefined;
  const generatedDescription=enrichment?.description as {text?:unknown;status?:unknown}|undefined;
  const musicalEvidence={
    ...Object.fromEntries(['source','confidence','categories','keywords','tags','gear','amp','cab','microphone','captureSettings','musicalNotes'].filter(key=>Object.hasOwn(proof,key)).map(key=>[key,proof[key]])),
    ...(enrichment?{classification:enrichment.classification,descriptionStatus:generatedDescription?.status,
      ...(typeof generatedDescription?.text==='string'&&generatedDescription.text!==resource.description?{sourceDescription:generatedDescription.text}:{}),
      titles:enrichment.titles,keywords:enrichment.keywords,sourceLinks:enrichment.sourceLinks,warnings:enrichment.warnings,fileIdentityVerified:enrichment.fileIdentityVerified}:{}),
  };
  return {id:resource.id,name:resource.name,kind:resource.kind,description:resource.description,
    role:resourceRole(resource),gearType:resourceRole(resource),url:resource.url,creator:resource.creator,license:resource.license,
    evidence:musicalEvidence,bindings:resource.bindings.filter(binding=>target==='reference'||binding.target===target)
      .map(({target,slot,confirmed})=>({target,slot,confirmed})),installedForTarget:resourceInstalledForTarget(resource,target)};
}
/** Local evidence keeps installation paths and all public musical text; never NAM/IR bytes or arbitrary opaque metadata. */
export function generationContextSnapshots(equipment:Equipment[],resources:ToneResource[]) {
  return {catalogue:equipment,resources:resources.map(({id,url,name,description,kind,creator,license,retrievedAt,bindings,revision,role,aiEnabled,localFile,...rest})=>({
    id,url,name,description,kind,creator,license,retrievedAt,bindings,revision,role,aiEnabled,localFile,
    metadata:evidence({...rest,id,url,name,description,kind,retrievedAt,bindings} as ToneResource)}))};
}
export function resourceManifest(resources:ToneResource[],equipment:Equipment[],target:DesignTarget,previous?:Rig):ResourceManifestEntry[] {
  const policy=generationResourcePolicy(resources,equipment,target);
  return resources.map(resource=>{
    const reasons:string[]=[];
    if(!resourceIsAIEnabled(resource))reasons.push('ai-disabled');
    if(resourceRole(resource)==='unknown')reasons.push('role-unknown');
    if(resource.kind==='unknown'||resource.kind==='snaptone'||resource.kind==='ir'&&resourceRole(resource)!=='cab')reasons.push('kind-role-incompatible');
    const observed=resource.metadata.valetonObservation;
    if(target==='valeton'&&observed&&typeof observed==='object'&&
      (observed as Record<string,unknown>).status==='observed-ambiguous')reasons.push('ambiguous-device-installation');
    if(target==='tone3000')reasons.push('embedded-captures-fixed');
    else if(!resourceInstalledForTarget(resource,target))reasons.push('installation-not-confirmed');
    if(!equipment.some(model=>resourceUsableForBlock(resource,model,{requireInstalled:true})))reasons.push('no-compatible-player');
    return {id:resource.id,name:resource.name,kind:resource.kind,role:resourceRole(resource),
      eligible:policy.resources.some(item=>item.id===resource.id)&&!reasons.length,reasons,
      retained:!!previous?.blocks.some(block=>block.resourceId===resource.id),
      source:typeof resource.metadata.source==='string'?resource.metadata.source:undefined,
      confidence:typeof resource.metadata.confidence==='string'?resource.metadata.confidence:'unqualified',
      descriptionPresent:!!resource.description.trim(),resourceSha256:contentHash(resource)};
  });
}

/** Column order of a packed reference source; the optional selector comes last so it can be trimmed. */
export const REFERENCE_SOURCE_COLUMNS=['target','equipmentId','name','sourceText','selectorKey','selectorValue'] as const;
type ReferenceSource=NonNullable<Equipment['referenceSources']>[number];
/** Reference provenance as positional rows: the repeated object keys were about half its size. */
function referenceSourceRow({target,equipmentId,name,source,selector}:ReferenceSource,text:(value:string)=>number):(string|number)[] {
  return [target,equipmentId,name,text(source),...(selector?[selector.key,selector.value]:[])];
}

/** Shared parameter definitions retain every enum and conditional/display annotation. */
export function packEquipment(equipment:Equipment[]) {
  const enums:string[][]=[],parameters:Record<string,unknown>[]=[],parameterSets:number[][]=[],texts:string[]=[],optionDescriptions:Record<string,unknown>[]=[];
  const optionMap=new Map<string,number>(),profiles:Record<string,unknown>[]=[],profileMap=new Map<string,number>();
  const maps=[new Map<string,number>(),new Map<string,number>(),new Map<string,number>(),new Map<string,number>()];
  function intern<T>(value:T,pool:T[],map:Map<string,number>):number {
    const key=canonicalJSON(value),found=map.get(key);if(found!==undefined)return found;
    const index=pool.length;pool.push(value);map.set(key,index);return index;
  }
  const text=(value:string)=>intern(value,texts,maps[3]);
  const models=equipment.map(model=>{
    const ids=model.parameters.map(parameter=>{
      const {options,...definition}=parameter;
      return intern({...definition,...(options?{enumRef:intern(options,enums,maps[0])}:{})},parameters,maps[1]);
    });
    const {id,name,parameters:_parameters,description,modelDescriptions,referenceSources,...rest}=model;
    const profile={...rest,descriptionText:text(description),
      ...(referenceSources?{referenceSources:referenceSources.map(entry=>referenceSourceRow(entry,text))}:{}),
      ...(modelDescriptions?{modelDescriptions:Object.fromEntries(Object.entries(modelDescriptions).map(([key,values])=>[key,
        intern(Object.fromEntries(Object.entries(values).map(([value,entry])=>[value,{confidence:entry.confidence,descriptionText:text(entry.description),...(entry.source?{sourceText:text(entry.source)}:{})}])),optionDescriptions,optionMap)]))}:{})};
    // Keep exact writable keys beside the model. Resolving multiple shared tables
    // must not encourage borrowing similarly named controls from another pedal.
    return {id,name,parameterKeys:model.parameters.map(parameter=>parameter.key),
      profileRef:intern(profile,profiles,profileMap),parameterSet:intern(ids,parameterSets,maps[2])};
  });
  const parameterColumns=['key','label','default','min','max','step','unit','enumRef','required','visibleWhen','booleanLabels','description'];
  for(const parameter of parameters)for(const key of Object.keys(parameter))if(!parameterColumns.includes(key))parameterColumns.push(key);
  const tuples=parameters.map(parameter=>{const values=parameterColumns.map(key=>parameter[key]??null);while(values.at(-1)===null)values.pop();return values;});
  return {equipment:models,catalogueDefinitions:{enums,parameterColumns,parameters:tuples,parameterSets,texts,optionDescriptions,
    ...(equipment.some(model=>model.referenceSources)?{referenceSourceColumns:[...REFERENCE_SOURCE_COLUMNS]}:{}),profiles}};
}

/** Range shared by most numeric controls is stated once; the others carry their own. */
function numberRange(parameter:Parameter):string|undefined {
  if(typeof parameter.default!=='number')return undefined;
  const {min,max,step,unit}=parameter;
  return `${min??'…'}..${max??'…'}${step!==undefined?` pas ${step}`:''}${unit?` ${unit}`:''}`;
}
/** One control as text, e.g. `mictype=Dyn 57 [E3]`: key, catalogue default, then what differs from `common`. */
function settingText(parameter:Parameter,common:string,listRef:(options:string[])=>string):string {
  const {key,label,options,required,visibleWhen,booleanLabels}=parameter,range=numberRange(parameter);
  const plain=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]/g,'');
  const details:string[]=[];
  if(options){
    const inline=options.join(' | ');
    details.push(options.length<=6&&inline.length<=60&&!/[;,[\]]/.test(inline)?inline:listRef(options));
  }else if(range&&range!==common)details.push(range);
  if(booleanLabels)details.push(`false ${booleanLabels[0]} | true ${booleanLabels[1]}`);
  if(visibleWhen)details.push(`si ${visibleWhen.key}=${visibleWhen.values.join(' | ')}`);
  if(plain(label)!==plain(key))details.push(`« ${label} »`);
  return `${key}${required?'*':''}=${parameter.default}${details.length?` [${details.join(', ')}]`:''}`;
}
/** Copy-paste projection: every model, writable key, bound and choice, without prose.
 * The controls are written beside each model: a chat model asked to follow lookup tables
 * finds the identifiers but invents the controls. */
export function packEquipmentCompact(equipment:Equipment[]) {
  const counts=new Map<string,number>();
  for(const model of equipment)for(const parameter of model.parameters){
    const range=numberRange(parameter);if(range)counts.set(range,(counts.get(range)??0)+1);
  }
  const common=[...counts].sort((left,right)=>right[1]-left[1])[0]?.[0]??'';
  const choiceLists:Record<string,string[]>={},references=new Map<string,string>();
  const listRef=(options:string[])=>{
    const key=canonicalJSON(options),found=references.get(key);if(found)return found;
    const name=`E${references.size+1}`;references.set(key,name);choiceLists[name]=options;return name;
  };
  // Grouped by category: hundreds of models would otherwise repeat the same field names.
  const byCategory:Record<string,Record<string,[name:string,settings:string]>>={};
  for(const model of equipment)
    (byCategory[model.category||'Autre']??={})[model.id]=[model.name,model.parameters.map(parameter=>settingText(parameter,common,listRef)).join('; ')];
  return {equipment:{byCategory},catalogueDefinitions:{defaultRange:common,choiceLists}};
}
/** Enough for a pasted conversation to choose a capture by its role and musical description. */
function compactResourceProjection(resource:ToneResource,target:DesignTarget) {
  const description=resource.description.trim();
  return {id:resource.id,name:resource.name,kind:resource.kind,role:resourceRole(resource),
    ...(description?{description:description.length>400?`${description.slice(0,397)}...`:description}:{}),
    installedForTarget:resourceInstalledForTarget(resource,target)};
}

export interface ContextInput {
  description:string;kind:Rig['kind'];target:DesignTarget;language:Locale;rig?:unknown;previous?:Rig;
  variant?:AdaptationVariant;
  equipment:Equipment[];resources:ToneResource[];additional?:Record<string,unknown>;
  /** Complete target catalogue shared across variants; eligibility remains in equipment. */
  cacheEquipment?:Equipment[];
  researchEvidence?:{researchedAt:string;responseText:string;sources:string[]};
  /** Copy-paste mode: a catalogue without prose, small enough for a chat window. */
  compact?:boolean;
}
/** Only musical reference blocks enter first-stage design, including when editing an old adaptation. */
function referenceRigContext(value:unknown,equipment:Equipment[]):unknown {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const rig=value as Partial<Rig>,allowed=new Set(equipment.map(model=>model.id));
  const blocks=(rig.blocks??[]).filter(block=>allowed.has(block.equipmentId)&&!block.resourceId)
    .map(({name,equipmentId,enabled,settings})=>({name,equipmentId,enabled,settings}));
  const purelyMusical=(rig.blocks??[]).every(block=>allowed.has(block.equipmentId)&&!block.resourceId)&&!rig.adaptation;
  return {name:rig.name,description:rig.description,kind:rig.kind,tags:rig.tags,
    ...(purelyMusical?{notes:rig.notes}:{}),blocks};
}
/** Required identities stay directly readable even when the full catalogue is packed.
 * No defaults: every value must be chosen explicitly in both blocks and alternatives. */
export function requiredEquipmentChoices(equipment:Equipment[]):Record<string,{
  requiredSettings:Record<string,{valueType:string;allowedValues?:Setting[];min?:number;max?:number;visibleWhen?:Parameter['visibleWhen']}>;
  resourceId?:{required:boolean;kind:'nam'|'ir';installedForTarget:boolean};
}> {
  return Object.fromEntries(equipment.flatMap(model=>{
    const kind=equipmentResourceKind(model),required=model.parameters.filter(parameter=>parameter.required);
    if(!required.length&&!kind)return [];
    return [[model.id,{
      requiredSettings:Object.fromEntries(required.map(parameter=>[parameter.key,{
        valueType:typeof parameter.default,
        ...(parameter.options?{allowedValues:parameter.options}:typeof parameter.default==='boolean'?{allowedValues:kind&&model.id.startsWith('headrush:')&&parameter.key==='Doubling'?[false]:[false,true]}:{}),
        ...(parameter.min!==undefined?{min:parameter.min}:{}),...(parameter.max!==undefined?{max:parameter.max}:{}),
        ...(parameter.visibleWhen?{visibleWhen:parameter.visibleWhen}:{}),
      }])),
      ...(kind?{resourceId:{required:true,kind,installedForTarget:true}}:{}),
    }]];
  }));
}
export function buildAIContext(input:ContextInput):{prompt:string;stablePrompt:string;dynamicPrompt:string;manifest:ContextManifest} {
  const reference=input.target==='reference';
  if(reference) {
    const equipment=input.equipment.filter(model=>model.targets.length===0&&!equipmentResourceKind(model));
    // Stage 1 sees no device, inventory or variant policy. A correction of its own
    // rejected proposal is not device context: without it the model is told to repair
    // settings it can no longer see, and loses the whole design over one value.
    const correction=input.additional?.parameterCorrection;
    input={...input,equipment,cacheEquipment:equipment,resources:[],previous:undefined,
      additional:correction?{parameterCorrection:correction}:undefined,
      rig:referenceRigContext(input.rig,equipment)};
  }
  if(input.variant==='internal')input={...input,resources:[],previous:undefined,
    equipment:input.equipment.filter(model=>!equipmentResourceKind(model))};
  const catalogueSha256=contentHash(input.equipment),resourcesSha256=contentHash(input.resources);
  const manifestResources=resourceManifest(input.resources,input.equipment,input.target,input.previous);
  const policy=generationResourcePolicy(input.resources,input.equipment,input.target);
  const admitted=new Set(manifestResources.filter(item=>item.eligible).map(item=>item.id));
  const compact=input.compact===true,packed=compact||Buffer.byteLength(JSON.stringify(input.equipment))>64*1024;
  const project=compact?compactResourceProjection:resourceProjection;
  const payload:Record<string,unknown>={schemaVersion:AI_CONTEXT_VERSION,stage:reference?'musical-design':'device-adaptation',description:input.description,kind:input.kind,target:input.target,...(input.variant?{variant:input.variant}:{}),
    language:input.language,rig:input.rig,...(compact?packEquipmentCompact(input.equipment):packed?packEquipment(input.equipment):{equipment:input.equipment}),
    // The compact catalogue marks required controls itself.
    ...(compact?{}:{requiredEquipmentChoices:requiredEquipmentChoices(input.equipment)}),
    resources:input.resources.filter(resource=>admitted.has(resource.id)).map(resource=>project(resource,input.target)),
    excludedResources:compact?[]:manifestResources.filter(resource=>!admitted.has(resource.id)).map(({id,name,kind,role,reasons,source,confidence})=>({id,name,kind,role,excludedReasons:reasons,source,confidence})),
    retainedResources:input.resources.filter(resource=>input.previous?.blocks.some(block=>block.resourceId===resource.id)).map(resource=>project(resource,input.target)),
    resourcePolicy:{ampCandidateIds:policy.ampCandidates.map(resource=>resource.id),cabCandidateIds:policy.cabCandidates.map(resource=>resource.id),
      preference:reference?'Conception musicale indépendante de la bibliothèque NAM/IR et des appareils détenus.':input.variant==='internal'?'Variante modèles internes exclusivement : aucun NAM/IR ni priorité aux captures.':
        'Modèles internes et captures NAM sont deux versions de même importance ; aucune priorité automatique. Respecter la variante demandée puis laisser l’utilisateur choisir.',
      installedOnly:input.target!=='reference',fixedEmbeddedCaptures:input.target==='tone3000'},
    catalogueSha256,resourcesSha256,...(input.researchEvidence?{researchEvidence:input.researchEvidence}:{}),...input.additional};
  // Deduplicate descriptions/evidence/bindings without truncation when needed.
  let prompt=JSON.stringify(payload),resourceTextPacked=false;
  // A large equipment catalogue alone is not a reason to encode tiny resource
  // lists through several lookup tables. Pack only a materially large inventory.
  if(!compact && Buffer.byteLength(prompt)>192*1024 && Buffer.byteLength(JSON.stringify([payload.resources,payload.retainedResources,payload.excludedResources]))>32*1024) {
    const definitions:unknown[]=[],map=new Map<string,number>(),fragments:string[]=[],fragmentMap=new Map<string,number>();
    const shapes:string[][]=[],shapeMap=new Map<string,number>();
    const fragment=(value:string)=>{const found=fragmentMap.get(value);if(found!==undefined)return found;const id=fragments.length;fragments.push(value);fragmentMap.set(value,id);return id;};
    // Share whole records, nested evidence and exact sentence fragments. Long descriptions
    // commonly differ only in one model/microphone sentence; no text is summarized away.
    const intern=(value:unknown):number=>{
      const key=JSON.stringify(value),found=map.get(key);if(found!==undefined)return found;
      const id=definitions.length;map.set(key,id);definitions.push(null);
      const pack=(item:unknown):unknown=>{
        if(typeof item==='string'&&item.length>3)return ['t',...item.split(/([.!?]\s+)/).filter(Boolean).map(fragment)];
        if(item&&typeof item==='object')return ['r',intern(item)];
        return item;
      };
      if(Array.isArray(value))definitions[id]=[-1,...value.map(pack)];
      else if(value&&typeof value==='object'){
        const entries=Object.entries(value).filter(([,item])=>item!==undefined),keys=entries.map(([key])=>key),shapeKey=JSON.stringify(keys);
        let shape=shapeMap.get(shapeKey);if(shape===undefined){shape=shapes.length;shapes.push(keys);shapeMap.set(shapeKey,shape);}
        definitions[id]=[shape,...entries.map(([,item])=>pack(item))];
      }else definitions[id]=[-2,pack(value)];
      return id;
    };
    for(const key of ['resources','retainedResources']) {
      payload[key]=(payload[key] as Record<string,unknown>[]).map(({description,evidence,bindings,url,creator,license,kind,role,installedForTarget,gearType:_gearType,...row})=>({...row,
        detailRef:intern({kind,role,installedForTarget,description,evidence,bindings,url,creator,license})}));
    }
    payload.excludedResources=(payload.excludedResources as Record<string,unknown>[]).map(({id,name,...details})=>({id,name,exclusionRef:intern(details)}));
    payload.resourceDefinitions=definitions;payload.resourceObjectKeys=shapes;payload.resourceTextFragments=fragments;
    const rows=payload.resources as Array<{id:string}>,resourcePolicy=payload.resourcePolicy as Record<string,unknown>;
    for(const stage of ['amp','cab']){
      const ids=resourcePolicy[`${stage}CandidateIds`] as string[];
      resourcePolicy[`${stage}CandidateIndices`]=ids.map(id=>rows.findIndex(row=>row.id===id));delete resourcePolicy[`${stage}CandidateIds`];
    }
    resourceTextPacked=true;prompt=JSON.stringify(payload);
  }
  const promptBytes=Buffer.byteLength(prompt);
  if(promptBytes>MAX_AI_PROMPT_BYTES)throw new Error(`Contexte IA complet trop volumineux (${promptBytes} octets, maximum ${MAX_AI_PROMPT_BYTES}). Aucun choix n’a été supprimé. Réduisez la demande ou les descriptions de la bibliothèque.`);
  // Only immutable catalogue data precedes the breakpoint. Request text, IDs,
  // timestamps, inventories, variant policy and corrections follow it unchanged.
  const cacheEquipment=input.cacheEquipment??input.equipment;
  const stablePrompt=JSON.stringify({schemaVersion:AI_CONTEXT_VERSION,
    ...(Buffer.byteLength(JSON.stringify(cacheEquipment))>64*1024?packEquipment(cacheEquipment):{equipment:cacheEquipment}),
    requiredEquipmentChoices:requiredEquipmentChoices(cacheEquipment)});
  const {equipment:_equipment,catalogueDefinitions:_definitions,requiredEquipmentChoices:_required,...dynamic}=payload;
  const dynamicPrompt=JSON.stringify({...dynamic,allowedEquipmentIds:input.equipment.map(item=>item.id)});
  return {prompt,stablePrompt,dynamicPrompt,manifest:{version:AI_CONTEXT_VERSION,catalogueSha256,resourcesSha256,equipmentIds:input.equipment.map(item=>item.id),
    resources:manifestResources,promptBytes,equipmentPacked:packed,resourceTextPacked,
    ...(Array.isArray(input.additional?.excludedEquipment)?{excludedEquipment:input.additional.excludedEquipment as Array<{equipmentId:string;reason:string}>}:{}),
    projection:['Every available equipment ID, qualified parameter and enum option retained. Shared data interned without clipping.',
      'Eligible resources carry full descriptions and allowlisted musical metadata, including enrichment confidence and public sources.',
      'Excluded resources carry ID, name, role, provenance and explicit reasons. Full musical descriptions remain in local snapshots.',
      'Local file paths, image URLs and arbitrary opaque metadata are omitted from the prompt; installation paths remain in local snapshots.']}};
}
