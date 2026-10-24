/** Musical review built from immutable generation evidence, not today's mutable catalogue. */
import type { GenerationReview, Rig } from '../src/domain.js';
import { generationTraceSummary, rigGenerationHash, type GenerationTrace } from './generation-trace.js';

export function reviewGeneration(trace:GenerationTrace,rig:Rig):GenerationReview {
  const reasons:Record<string,string>={'ai-disabled':'Écartée par votre préférence IA','role-unknown':'Rôle sonore à confirmer',
    'kind-role-incompatible':'Type de fichier et rôle incompatibles','embedded-captures-fixed':'Captures fixées par le preset source',
    'installation-not-confirmed':'Installation non confirmée pour cet appareil','no-compatible-player':'Aucun lecteur compatible sur cette cible',
    'ambiguous-device-installation':'Association au fichier GP-150 ambiguë : vérifier le slot'};
  const resources=trace.manifest.resources;
  const modelName=(equipmentId:string,settings:Record<string,unknown>={})=>{
    const model=trace.snapshots.catalogue.find(item=>item.id===equipmentId);
    const identities=(model?.parameters??[]).filter(parameter=>parameter.required &&
      (!parameter.visibleWhen || parameter.visibleWhen.values.includes(settings[parameter.visibleWhen.key] as string|number|boolean)));
    return [model?.name??equipmentId.replace(/^[^:]+:/,''),...identities.flatMap(parameter=>{
      const value=settings[parameter.key];
      if(typeof value==='string')return [`${parameter.key}: ${value}`];
      if(typeof value==='boolean'&&parameter.booleanLabels)return [parameter.booleanLabels[value?1:0]];
      return [];
    })].join(' · ');
  };
  const resourceName=(id?:string)=>resources.find(item=>item.id===id)?.name;
  return {
    summary:generationTraceSummary(trace),matchesCurrentRig:rigGenerationHash(rig)===trace.rigSha256,
    offeredResources:resources.filter(item=>item.eligible).length,
    excludedResources:resources.filter(item=>!item.eligible).map(item=>({name:item.name,reasons:item.reasons.map(reason=>reasons[reason]??reason)})),
    blocks:trace.selection.blocks.map((block,index)=>{
      const decision=trace.selection.blockDecisions.find(item=>item.blockIndex===index);
      return {name:block.name,model:modelName(block.equipmentId,block.settings),resource:resourceName(block.resourceId),reason:decision?.reason??'',
        ...(trace.selection.inheritedSettings?.some(item=>item.blockIndex===index)?{inheritedSettings:
          trace.selection.inheritedSettings.find(item=>item.blockIndex===index)!.parameterKeys.map(key=>
            trace.snapshots.catalogue.find(model=>model.id===block.equipmentId)?.parameters.find(parameter=>parameter.key===key)?.label??key)}:{}),
        alternatives:decision?.alternatives.length?decision.alternatives.map(item=>
          [modelName(item.equipmentId,item.settings),resourceName(item.resourceId),item.reason].filter(Boolean).join(' — ')):
          decision?.noAlternativeReason?[decision.noAlternativeReason]:[]};
    }),sources:trace.response.sources,
  };
}
