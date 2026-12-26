/** Pure, offline plan for a user-declared reference bank. Never opens a database or device. */
import { createHash } from 'node:crypto';
import referenceBank from '../resources/reference-nams/2026-10-24.json' with { type: 'json' };
import type { ToneResource } from '../src/domain.js';
import { validateResource } from '../electron/store.js';

export interface ReferenceNamEntry { number:number; genre:string; amp:string; name:string; usage:string }
export interface ReferenceNamBank {
  schemaVersion:'rigstudio.user-reference-nams.v1'; id:string; declaredAt:string; source:string;
  role:'amp_cab'; declaredInstalledTargets:('headrush'|'valeton')[]; numberMeaning:string; valetonSlotsMatchNumbers?:boolean;
  entries:ReferenceNamEntry[];
}
export interface ReferenceNamImportOptions { now?:string; invalidatePreviousValetonNamBindings?:boolean }
export interface ReferenceNamImportPlan {
  resourcesToSave:ToneResource[]; referenceIds:string[]; addedIds:string[]; invalidatedIds:string[];
  counts:{bankSize:number;added:number;existingPreserved:number;valetonNamBindingsInvalidated:number;unchanged:number};
}
function record(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Banque de références NAM invalide.');
  return value as Record<string,unknown>;
}
function text(value:unknown,max=1000):string {
  if(typeof value!=='string'||!value.trim()||value.length>max)throw new Error('Texte de référence NAM absent ou trop long.');
  return value; // Preserve the user's spelling, punctuation and styles exactly.
}
export function loadReferenceNamBank(value:unknown):ReferenceNamBank {
  const row=record(value),id=text(row.id,120),declaredAt=text(row.declaredAt,10);
  if(row.schemaVersion!=='rigstudio.user-reference-nams.v1'||row.role!=='amp_cab'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)||
    !/^\d{4}-\d{2}-\d{2}$/.test(declaredAt)||!Number.isFinite(Date.parse(declaredAt))||new Date(declaredAt).toISOString().slice(0,10)!==declaredAt)
    throw new Error('Identité, date ou rôle de banque NAM invalide.');
  if(!Array.isArray(row.declaredInstalledTargets)||row.declaredInstalledTargets.length!==2||new Set(row.declaredInstalledTargets).size!==2||
    !row.declaredInstalledTargets.every(target=>target==='headrush'||target==='valeton'))throw new Error('Destinations déclarées de banque NAM invalides.');
  if(row.valetonSlotsMatchNumbers!==undefined&&typeof row.valetonSlotsMatchNumbers!=='boolean')throw new Error('Confirmation des slots NAM GP-150 invalide.');
  if(!Array.isArray(row.entries)||row.entries.length!==20)throw new Error('La banque de références doit contenir exactement 20 NAM.');
  const seen=new Set<number>();
  const entries=row.entries.map(value=>{
    const entry=record(value),number=entry.number;
    if(typeof number!=='number'||!Number.isInteger(number)||number<1||number>20||seen.has(number))throw new Error('Numéro de référence NAM invalide ou dupliqué.');
    seen.add(number);
    return {number,genre:text(entry.genre),amp:text(entry.amp),name:text(entry.name,300),usage:text(entry.usage)};
  });
  return {schemaVersion:'rigstudio.user-reference-nams.v1',id,declaredAt,source:text(row.source),role:'amp_cab',
    declaredInstalledTargets:[...row.declaredInstalledTargets] as ('headrush'|'valeton')[],numberMeaning:text(row.numberMeaning),
    ...(row.valetonSlotsMatchNumbers===undefined?{}:{valetonSlotsMatchNumbers:row.valetonSlotsMatchNumbers}),entries};
}
export const REFERENCE_NAM_BANK:ReferenceNamBank=loadReferenceNamBank(referenceBank);

/** Compatible with existing Studio resource identities; the source is explicitly a declaration, not observation. */
export function buildReferenceNamResources(bank:ReferenceNamBank=REFERENCE_NAM_BANK,now?:string):ToneResource[] {
  const checked=loadReferenceNamBank(bank),timestamp=now??`${checked.declaredAt}T00:00:00.000Z`;
  return checked.entries.map(entry=>{
    const identity=`user-declared:${checked.id}:${entry.number}`;
    const id=`studio:headrush:${createHash('sha256').update(identity).digest('hex').slice(0,32)}`;
    return validateResource({id,url:'',name:entry.name,kind:'nam',role:'amp_cab',aiEnabled:true,revision:0,
      description:[`Référence NAM AMP+CAB déclarée par l’utilisateur : ${entry.name}.`,
        `Genre : ${entry.genre}`,`Amplificateur : ${entry.amp}`,`Usage/style : ${entry.usage}`,
        'Référence privilégiée par l’utilisateur pour les recherches si adaptée au son demandé.',
        'La capture inclut ampli et baffle selon la déclaration utilisateur : ne pas ajouter de baffle ou IR actif.',
        checked.valetonSlotsMatchNumbers===true
          ?`Slot NAM GP-150 ${entry.number} confirmé par l’utilisateur selon l’index du tableau ; ce numéro n’est pas un slot de preset. Nom/chemin HeadRush non relevé. Aucun fichier inspecté ni contenu sonore analysé.`
          :'Fichier, noms et slots non relevés ; aucun contenu sonore analysé.'].join('\n'),
      retrievedAt:timestamp,
      bindings:checked.declaredInstalledTargets.map(target=>target==='valeton'&&checked.valetonSlotsMatchNumbers===true
        ?{target,slot:entry.number,confirmed:true,notes:`Slot NAM GP-150 ${entry.number} confirmé par l’utilisateur : index du tableau. Aucune lecture de l’appareil effectuée.`}
        :{target,confirmed:false,notes:'Installation déclarée par l’utilisateur ; nom ou slot exact à relever avant transfert.'}),
      metadata:{source:'studio-headrush-inventory',identity,confidence:'user-declared',roleConfidence:'user-declared',
        roleUserConfirmed:true,descriptionUserConfirmed:true,installationVerified:false,contentKnown:false,
        keywords:[entry.genre,entry.amp,entry.usage],gearType:'amp_cab',
        provenance:{kind:'user-declaration',bank:checked.id,declaredAt:checked.declaredAt,source:checked.source,
          number:entry.number,numberMeaning:checked.numberMeaning,declaredInstalledTargets:[...checked.declaredInstalledTargets],
          ...(checked.valetonSlotsMatchNumbers===undefined?{}:{valetonSlotsMatchNumbers:checked.valetonSlotsMatchNumbers})},
        userDeclaration:{...entry,role:'amp_cab'},
      },
    });
  });
}

/** Existing reference cards are immutable to this import; later user corrections always win. */
export function planReferenceNamImport(bank:ReferenceNamBank,existing:readonly ToneResource[],options:ReferenceNamImportOptions={}):ReferenceNamImportPlan {
  const references=buildReferenceNamResources(bank,options.now),referenceIds=references.map(resource=>resource.id),referenceSet=new Set(referenceIds);
  const existingIds=new Set(existing.map(resource=>resource.id));
  if(existingIds.size!==existing.length)throw new Error('Bibliothèque contenant des identités de ressource dupliquées.');
  const added=references.filter(resource=>!existingIds.has(resource.id)),invalidated:ToneResource[]=[];
  if(options.invalidatePreviousValetonNamBindings){
    for(const resource of existing){
      if(referenceSet.has(resource.id)||resource.kind!=='nam')continue;
      const old=resource.bindings.find(binding=>binding.target==='valeton'&&binding.confirmed);
      if(!old)continue;
      const history=resource.metadata.referenceNamBankHistory;
      if(history!==undefined&&!Array.isArray(history))throw new Error('Historique de déclaration NAM invalide ; aucune donnée remplacée.');
      invalidated.push(validateResource({...resource,
        bindings:resource.bindings.map(binding=>binding===old?{...binding,confirmed:false}:binding),
        metadata:{...resource.metadata,referenceNamBankHistory:[...(history??[]),{
          event:'valeton-nam-installation-invalidated',at:options.now??`${bank.declaredAt}T00:00:00.000Z`,bankId:bank.id,
          reason:'Nouvelle banque NAM déclarée par l’utilisateur ; ancien emplacement Valeton à vérifier avant transfert.',
          previousBinding:structuredClone(old),previousRevision:resource.revision??0,
        }]},
      }));
    }
  }
  return {resourcesToSave:[...added,...invalidated],referenceIds,addedIds:added.map(resource=>resource.id),invalidatedIds:invalidated.map(resource=>resource.id),
    counts:{bankSize:references.length,added:added.length,existingPreserved:references.length-added.length,
      valetonNamBindingsInvalidated:invalidated.length,unchanged:existing.length-invalidated.length}};
}
