/** Shared musical-resource policy. No files, audio payloads, device calls or name guessing. */
import type { AdaptationVariant, Block, DesignTarget, Equipment, Rig, ToneResource } from './domain';

export type ResourceRole = 'amp' | 'cab' | 'amp_cab' | 'unknown';
export function resourceRole(resource:ToneResource):ResourceRole {
  const explicit=(resource as ToneResource & {role?:unknown}).role;
  const value=explicit===undefined?resource.metadata.gearType:explicit;
  return value==='amp'||value==='cab'||value==='amp_cab'?value:'unknown';
}
export function resourceIsAIEnabled(resource:ToneResource):boolean {
  return (resource as ToneResource & {aiEnabled?:boolean}).aiEnabled!==false;
}

/** Exact native player identities; physical amp/cab references are not file loaders. */
export function equipmentResourceKind(equipment:Pick<Equipment,'id'>):'nam'|'ir'|undefined {
  const id=equipment.id;
  if(id==='nam-player'||/^headrush:Neural Amp Modeler(?: 2)?$/.test(id)||id==='tone3000:nam')return 'nam';
  if(id==='ir-loader'||/^headrush:IR(?: \(1024\))?(?: 2)?$/.test(id)||id==='tone3000:ir')return 'ir';
  const native=/^valeton:(\d+):(\d+)$/.exec(id);
  if(native){const module=Number(native[1]),uid=Number(native[2]);
    if(module===3&&uid>=0x10000000&&uid<=0x10000013)return 'nam';
    if(module===6&&uid>=0x0a100000&&uid<=0x0a100013)return 'ir';
  }
  return undefined;
}

export function resourceInstalledForTarget(resource:ToneResource,target:DesignTarget):boolean {
  if(target==='reference')return true;
  if(target==='tone3000')return false; // Embedded native capture replacement is not qualified.
  const bindings=resource.bindings.filter(binding=>binding.target===target&&binding.confirmed);
  if(bindings.length!==1)return false;
  const binding=bindings[0];
  if(target==='valeton')return Number.isInteger(binding.slot)&&binding.slot!>=1&&binding.slot!<=20;
  const path=binding.fileName;
  if(typeof path!=='string'||path.includes('\\')||path.split('/').some(part=>!part||part==='.'||part==='..'))return false;
  return resource.kind==='nam'?/^Neural Amp Modeler\/(?:User|Tone 3000)\/.+\.nam$/i.test(path):resource.kind==='ir'&&/^Impulse Responses\/.+\.wav$/i.test(path);
}

export function resourceUsableForBlock(resource:ToneResource,equipment:Pick<Equipment,'id'>,options:{requireInstalled?:boolean}={}):boolean {
  const kind=equipmentResourceKind(equipment);
  if(!kind||kind!==resource.kind||equipment.id.startsWith('tone3000:'))return false;
  if(!options.requireInstalled)return true;
  const target:DesignTarget=equipment.id.startsWith('headrush:')?'headrush':equipment.id.startsWith('valeton:')?'valeton':'reference';
  return resourceInstalledForTarget(resource,target);
}

/** A role is necessary for automatic amp/cab composition. Unknown remains manual metadata. */
export function resourceEligibleForAI(resource:ToneResource,target:DesignTarget):boolean {
  const role=resourceRole(resource);
  return resourceIsAIEnabled(resource)&&role!=='unknown'&&
    (resource.kind==='nam'||resource.kind==='ir'&&role==='cab')&&resourceInstalledForTarget(resource,target);
}

type Stage='amp'|'cab'|'other';
export function equipmentStage(equipment:Pick<Equipment,'id'> & Partial<Pick<Equipment,'category'|'valetonModel'>>):Stage {
  const id=equipment.id;
  if(equipment.valetonModel?.kind.toLowerCase()==='none')return 'other';
  if(/^headrush:(?:Amp(?: 2)?|ReValver Amp)$/.test(id))return 'amp';
  if(/^headrush:(?:Cab(?: 2)?|ReValver Cab(?: 2)?|IR(?: \(1024\))?(?: 2)?)$/.test(id))return 'cab';
  const native=/^valeton:(\d+):(\d+)$/.exec(id);
  if(native&&Number(native[2])!==0x06000003){if(Number(native[1])===4)return 'amp';if(Number(native[1])===6)return 'cab';}
  if(id==='ir-loader'||id==='tone3000:ir')return 'cab';
  if(equipment.category==='Amplificateur')return 'amp';
  if(equipment.category==='Baffle'||equipment.category==='IR')return 'cab';
  return 'other';
}

/** Known amp+cab captures already contain their cabinet. Disabled effects do not count. */
export function assertResourceChain(rig:Pick<Rig,'blocks'>,resources:ToneResource[],equipment:Equipment[]=[]):void {
  const active=rig.blocks.filter(block=>block.enabled);
  const model=(block:Block)=>equipment.find(item=>item.id===block.equipmentId)??{id:block.equipmentId};
  const resource=(block:Block)=>resources.find(item=>item.id===block.resourceId);
  const combined=active.filter(block=>resource(block)&&resourceRole(resource(block)!)==='amp_cab');
  const cabinet=active.filter(block=>equipmentStage(model(block))==='cab'||resource(block)&&resourceRole(resource(block)!)==='cab');
  if(combined.length&&(cabinet.some(block=>!combined.includes(block))||combined.length>1)) {
    throw new Error('La capture ampli + baffle contient déjà le baffle. Désactivez le second baffle/IR ou choisissez une capture ampli seul.');
  }
  const capturedAmp=active.filter(block=>equipmentResourceKind(model(block))==='nam'&&resource(block)&&['amp','amp_cab'].includes(resourceRole(resource(block)!)));
  if(capturedAmp.length&&active.some(block=>equipmentStage(model(block))==='amp'&&!capturedAmp.includes(block))) {
    throw new Error('La capture NAM fournit déjà l’amplificateur. Désactivez l’ampli interne supplémentaire ; les pédales de drive peuvent rester actives.');
  }
}
export const assertNoCabinetStacking=assertResourceChain;

/** A displayed variant is a contract, never a label applied to an arbitrary chain. */
export function assertAdaptationVariant(rig:Pick<Rig,'blocks'>,variant:AdaptationVariant|undefined,resources:ToneResource[],equipment:Equipment[],target:DesignTarget):void {
  if(!variant)return;
  if(variant==='source') {
    if(target!=='tone3000')throw new Error('La variante source est réservée à TONE3000.');
    return;
  }
  if(target!=='headrush'&&target!=='valeton')throw new Error('Les variantes internes et NAM nécessitent HeadRush ou GP-150.');
  if(variant==='internal') {
    if(rig.blocks.some(block=>block.resourceId||equipmentResourceKind({id:block.equipmentId})))
      throw new Error('La variante modèles internes ne peut contenir aucun lecteur NAM/IR ni capture associée.');
    if(!rig.blocks.some(block=>block.enabled))throw new Error('La variante modèles internes doit contenir au moins un bloc actif.');
    return;
  }
  const activeCapture=rig.blocks.some(block=>block.enabled&&equipmentResourceKind({id:block.equipmentId})==='nam'&&
    resources.some(resource=>resource.id===block.resourceId&&resource.kind==='nam'&&resourceInstalledForTarget(resource,target)&&
      ['amp','amp_cab'].includes(resourceRole(resource))&&resourceUsableForBlock(resource,{id:block.equipmentId},{requireInstalled:true})));
  if(!activeCapture)throw new Error('La variante NAM nécessite une capture ampli ou ampli + baffle installée, qualifiée et active.');
  assertResourceChain(rig,resources,equipment);
}

export interface ResourceDecision { stage:'amp'|'cab'; reason:string; consideredResourceIds:string[] }
export interface GenerationResourcePolicy { resources:ToneResource[]; ampCandidates:ToneResource[]; cabCandidates:ToneResource[] }
export function generationResourcePolicy(resources:ToneResource[],equipment:Equipment[],target:DesignTarget):GenerationResourcePolicy {
  if(target==='reference')return {resources:[],ampCandidates:[],cabCandidates:[]};
  const eligible=resources.filter(resource=>resourceEligibleForAI(resource,target));
  const usable=eligible.filter(resource=>equipment.some(model=>resourceUsableForBlock(resource,model,{requireInstalled:true})));
  return {resources:eligible,ampCandidates:usable.filter(resource=>resource.kind==='nam'&&['amp','amp_cab'].includes(resourceRole(resource))),
    cabCandidates:usable.filter(resource=>resourceRole(resource)==='cab')};
}

/** Enforce new selections and explicit, reviewable exceptions to resource priority. */
export function validateGeneratedResourcePolicy(rig:Rig,resources:ToneResource[],equipment:Equipment[],target:DesignTarget,
  decisions:unknown,previous?:Rig):string[] {
  if(target==='reference') {
    if(rig.blocks.some(block=>block.resourceId||equipmentResourceKind({id:block.equipmentId})))
      throw new Error('La conception musicale utilise des équipements de référence. Sélectionnez les NAM/IR lors de l’adaptation à un appareil.');
    return [];
  }
  assertResourceChain(rig,resources,equipment);
  if(target==='tone3000')return []; // Native codec enforces immutable captures and routing.
  const policy=generationResourcePolicy(resources,equipment,target);
  const prior=previous?.blocks??[],consumed=new Set<number>();
  for(const block of rig.blocks){
    const model=equipment.find(item=>item.id===block.equipmentId);
    if(!model)continue; // Catalogue validator reports this independently.
    // One previous occurrence can justify only one retained occurrence. Prefer
    // equal bypass states so a disabled block does not consume an active match.
    const matches=prior.map((item,index)=>({item,index})).filter(({item,index})=>!consumed.has(index)&&
      item.equipmentId===block.equipmentId&&item.resourceId===block.resourceId&&(item.enabled||!block.enabled));
    const match=matches.find(({item})=>item.enabled===block.enabled)??matches[0];
    const retained=match!==undefined;
    if(match)consumed.add(match.index);
    if(block.resourceId){
      const resource=resources.find(item=>item.id===block.resourceId);
      if(!resource||!resourceUsableForBlock(resource,model,{requireInstalled:true}))throw new Error('Ressource IA incompatible ou installation non confirmée pour cet appareil.');
      if(!retained&&!resourceEligibleForAI(resource,target))throw new Error('Ressource exclue des choix IA ou rôle ampli/baffle à qualifier.');
    } else if(block.enabled&&equipmentResourceKind(model)&&!retained)throw new Error('Un nouveau bloc NAM/IR IA doit désigner une ressource compatible et son installation confirmée sur la cible.');
  }
  const active=rig.blocks.filter(block=>block.enabled);
  const selected=active.flatMap(block=>resources.filter(resource=>resource.id===block.resourceId));
  const internalAmp=active.some(block=>equipmentStage(equipment.find(item=>item.id===block.equipmentId)??{id:block.equipmentId})==='amp'&&!block.resourceId);
  const internalCab=active.some(block=>equipmentStage(equipment.find(item=>item.id===block.equipmentId)??{id:block.equipmentId})==='cab'&&!block.resourceId);
  const capturedAmp=selected.some(resource=>['amp','amp_cab'].includes(resourceRole(resource)));
  const capturedCab=selected.some(resource=>['cab','amp_cab'].includes(resourceRole(resource)));
  const required:('amp'|'cab')[]=[];
  if(internalAmp&&!capturedAmp&&policy.ampCandidates.length)required.push('amp');
  if((internalCab||capturedAmp&&!capturedCab)&&!capturedCab&&policy.cabCandidates.length)required.push('cab');
  const entries=Array.isArray(decisions)?decisions:[];
  const notes:string[]=[];
  for(const stage of required){
    const candidates=stage==='amp'?policy.ampCandidates:policy.cabCandidates;
    const matching=entries.filter(value=>value&&typeof value==='object'&&(value as ResourceDecision).stage===stage);
    const decision=matching[0] as ResourceDecision|undefined;
    if(matching.length!==1||typeof decision?.reason!=='string'||decision.reason.trim().length<20||decision.reason.length>1200||
      !Array.isArray(decision.consideredResourceIds)||!decision.consideredResourceIds.length||decision.consideredResourceIds.length>40||
      decision.consideredResourceIds.some(id=>typeof id!=='string'||!candidates.some(resource=>resource.id===id))) {
      throw new Error(`Priorité NAM/IR : expliquer pourquoi les ressources ${stage==='amp'?'ampli':'baffle'} compatibles disponibles ne sont pas retenues (resourceDecisions, raison et identifiants considérés).`);
    }
    notes.push(`Choix ${stage==='amp'?'ampli':'baffle'} : ${decision.reason.trim()} Ressources considérées : ${decision.consideredResourceIds.map(id=>candidates.find(resource=>resource.id===id)!.name).join(', ')}.`);
  }
  return notes;
}
