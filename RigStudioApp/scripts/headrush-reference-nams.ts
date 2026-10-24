/** Pure association plan: no device access, database access or automatic fuzzy matching. */
import type { ToneResource } from '../src/domain.js';
import { createHash } from 'node:crypto';
import { canonicalJSON, contentHash } from '../electron/ai-context.js';
import { validateResource } from '../electron/store.js';
import { validateHeadrushHost } from '../electron/headrush-connection.js';
import { buildReferenceNamResources, type ReferenceNamBank } from './reference-nam-bank.js';

export interface HeadRushReferenceBindingPlan {
  resourcesToSave:ToneResource[];
  referenceIds:string[];
  bindings:{number:number;id:string;name:string;fileName:string}[];
  counts:{bound:number;unchanged:number;created:number;updated:number;eligiblePaths:number;excludedPaths:number};
  observationSha256:string;
}
const PENDING_INSTALLATION_NOTE='Installation déclarée par l’utilisateur ; nom ou slot exact à relever avant transfert.';

function record(value:unknown,label:string):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(`${label} invalide.`);
  return value as Record<string,unknown>;
}
function text(value:unknown,label:string,max=1000):string {
  if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>max)throw new Error(`${label} absent ou invalide.`);
  return value;
}
function namPath(value:unknown):string {
  const path=text(value,'Chemin NAM HeadRush',512);
  if(!/^Neural Amp Modeler\/(?:User|Tone 3000)\/.+\.nam$/i.test(path)||
    !path.startsWith('Neural Amp Modeler/User/')&&!path.startsWith('Neural Amp Modeler/Tone 3000/')||
    /[\\:\u0000-\u001f\u007f]/.test(path)||path.split('/').some(part=>!part||part==='.'||part==='..'||part!==part.trim()))
    throw new Error('Chemin NAM HeadRush relatif canonique attendu dans User ou Tone 3000.');
  return path;
}

/** Hash contract: contentHash(observation), the canonical JSON hash, not the file's raw bytes. */
export function planHeadRushReferenceBindings(
  bank:ReferenceNamBank,existing:readonly ToneResource[],observation:unknown,mapping:unknown,
):HeadRushReferenceBindingPlan {
  const references=buildReferenceNamResources(bank),referenceIds=references.map(resource=>resource.id);
  const observed=record(observation,'Observation HeadRush'),device=record(observed.device,'Identité HeadRush');
  if(observed.schemaVersion!=='rigstudio.headrush-nam-names.v1'||observed.ok!==true||
    observed.hardwareWriteCalled!==false||observed.transferQualified!==false||observed.scopeComplete!==true||
    !Array.isArray(observed.changedStateFields)||observed.changedStateFields.length)
    throw new Error('Observation HeadRush sans écriture et sans changement requise.');
  const capturedAt=text(observed.capturedAt,'Date de relevé HeadRush',64);
  const day=capturedAt.slice(0,10),calendarDay=Date.parse(`${day}T00:00:00.000Z`);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(capturedAt)||!Number.isFinite(Date.parse(capturedAt))||
    !Number.isFinite(calendarDay)||new Date(calendarDay).toISOString().slice(0,10)!==day)
    throw new Error('Date de relevé HeadRush invalide.');
  const host=validateHeadrushHost(observed.host);
  const identity={deviceName:text(device.deviceName,'Nom du Core',300),product:text(device.product,'Produit HeadRush',40),
    appVersion:text(device.appVersion,'Version du Core',100)};
  if(identity.product!=='HV01')throw new Error('Identité HeadRush Core HV01 requise.');
  const before=record(observed.before,'État avant relevé'),after=record(observed.after,'État après relevé');
  if(canonicalJSON(before)!==canonicalJSON(after))throw new Error('Identité ou état HeadRush modifié pendant le relevé.');
  if(before.reachable!==true||before.writeEnabled!==false||typeof before.loadedId!=='string'||typeof before.loadedRig!=='string'||
    typeof before.loadedDirty!=='boolean'||typeof before.saveDialogOpen!=='boolean'||!Number.isInteger(before.rigCount)||Number(before.rigCount)<0)
    throw new Error('État de lecture HeadRush incomplet.');
  for(const [key,value] of Object.entries({host,...identity}))
    if(before[key]!==value)throw new Error(`Identité HeadRush incohérente : ${key}.`);
  if(!Array.isArray(observed.files)||!observed.files.length)throw new Error('Liste de fichiers NAM HeadRush absente.');
  const files=observed.files.map(namPath),fileSet=new Set(files);
  if(fileSet.size!==files.length)throw new Error('Liste de fichiers NAM HeadRush dupliquée.');
  if(!Array.isArray(observed.listings)||!observed.listings.length||observed.listings.some(item=>!item||typeof item!=='object'||Array.isArray(item)))
    throw new Error('Preuves de listing HeadRush absentes.');
  const listedFiles=new Set<string>(),listedDirectories=new Set<string>();
  for(const value of observed.listings){
    const listing=record(value,'Listing HeadRush');
    if(listing.fileType===0)continue; // Directory listings do not prove NAM filenames.
    if(listing.fileType!==9||!Array.isArray(listing.names))throw new Error('Listing de fichiers NAM HeadRush de type 9 requis.');
    const directory=text(listing.path,'Répertoire NAM HeadRush',512);
    // Reuse canonical relative-path validation with a harmless sentinel basename.
    namPath(`${directory}/listing-check.nam`);
    if(listedDirectories.has(directory))throw new Error('Listing NAM HeadRush dupliqué.');
    listedDirectories.add(directory);
    for(const value of listing.names){
      const name=text(value,'Nom NAM du listing',512);
      if(name.includes('/')||name.includes('\\'))throw new Error('Nom NAM simple attendu dans le listing.');
      const path=namPath(`${directory}/${name}`);
      if(listedFiles.has(path))throw new Error('Nom NAM dupliqué dans les listings.');
      listedFiles.add(path);
    }
  }
  if(listedFiles.size!==fileSet.size||files.some(path=>!listedFiles.has(path)))
    throw new Error('Les fichiers NAM ne correspondent pas aux noms réellement listés sur le HeadRush.');
  const observationSha256=contentHash(observation),map=record(mapping,'Associations de références HeadRush');
  if(map.schemaVersion!=='rigstudio.headrush-reference-nam-bindings.v1'||map.bankId!==bank.id)
    throw new Error('Banque d’associations HeadRush incorrecte.');
  if(map.observationSha256!==observationSha256)throw new Error('Empreinte de l’observation HeadRush incorrecte.');
  if(!Array.isArray(map.entries)||map.entries.length!==20)throw new Error('Exactement 20 associations HeadRush sont requises.');
  const numbers=new Set<number>(),paths=new Set<string>();
  const assignments=map.entries.map(value=>{
    const entry=record(value,'Association HeadRush'),number=entry.number;
    if(typeof number!=='number'||!Number.isInteger(number)||number<1||number>20||numbers.has(number))
      throw new Error('Indice de référence HeadRush invalide ou dupliqué : attendu 1 à 20.');
    numbers.add(number);
    if(!Array.isArray(entry.files)||!entry.files.length)throw new Error('Fichiers de référence HeadRush absents.');
    const files=entry.files.map(value=>{
      const file=record(value,'Variante HeadRush'),fileName=namPath(file.fileName);
      const matchBasis=text(file.matchBasis,'Justification de correspondance',2000),variantLabel=text(file.variantLabel,'Libellé de variante',500);
      if(paths.has(fileName))throw new Error('Fichier NAM associé à plusieurs références.');
      paths.add(fileName);
      if(!fileSet.has(fileName))throw new Error(`Fichier NAM absent du relevé : ${fileName}.`);
      if(!['amp_cab','unknown'].includes(String(file.role))||typeof file.aiEnabled!=='boolean'||file.role==='unknown'&&file.aiEnabled)
        throw new Error('Rôle et activation IA de variante incohérents.');
      if(/\[POW\]/i.test(fileName)&&(file.role!=='unknown'||file.aiEnabled!==false))
        throw new Error('Variante POW à qualifier : rôle inconnu et IA désactivée requis.');
      return {fileName,matchBasis,variantLabel,role:file.role as 'amp_cab'|'unknown',aiEnabled:file.aiEnabled};
    });
    if(files.length===1&&(files[0].role!=='amp_cab'||!files[0].aiEnabled))
      throw new Error('Variante unique non qualifiée : créer une qualification HeadRush distincte sans modifier le rôle GP-150 du parent.');
    return {number,files};
  });
  const current=new Map(existing.map(resource=>[resource.id,resource]));
  if(current.size!==existing.length)throw new Error('Identités de ressources dupliquées dans la bibliothèque.');
  const resourcesToSave:ToneResource[]=[],bindings:HeadRushReferenceBindingPlan['bindings']=[];
  let created=0,updated=0,unchanged=0,eligiblePaths=0,excludedPaths=0;
  function save(candidate:ToneResource,previous?:ToneResource):void {
    const checked=validateResource(candidate);
    if(previous&&canonicalJSON(checked)===canonicalJSON(previous)){unchanged++;return;}
    resourcesToSave.push(checked);
    if(previous)updated++;else created++;
  }
  function proof(file:{fileName:string;matchBasis:string}) {
    return {source:'filename-listing',observedAt:capturedAt,host,device:identity,observationSha256,
      fileName:file.fileName,matchBasis:file.matchBasis,contentIdentityVerified:false,transferQualified:false};
  }
  function bind(resource:ToneResource,file:{fileName:string;matchBasis:string}):ToneResource {
    const matches=resource.bindings.filter(binding=>binding.target==='headrush');
    if(matches.length>1)throw new Error('Plusieurs installations HeadRush sur la même fiche.');
    const old=matches[0];
    if(old?.confirmed&&old.fileName!==file.fileName)
      throw new Error(`Installation HeadRush déjà confirmée différente pour ${resource.name} : modification manuelle à conserver.`);
    const note=`Nom/chemin relevé sur le Core ${identity.deviceName} le ${capturedAt}. Observation ${observationSha256}. Correspondance : ${file.matchBasis}. Contenu du fichier non inspecté ; transfert non qualifié.`;
    const previousNotes=old?.notes?.replace(PENDING_INSTALLATION_NOTE,'').trim();
    const notes=previousNotes?.includes(note)?previousNotes:[previousNotes,note].filter(Boolean).join('\n');
    const binding={target:'headrush' as const,fileName:file.fileName,confirmed:true,notes};
    return {...structuredClone(resource),bindings:old?resource.bindings.map(item=>item===old?binding:structuredClone(item)):[...structuredClone(resource.bindings),binding],
      metadata:{...structuredClone(resource.metadata),headrushInstallation:proof(file)}};
  }
  for(const assignment of assignments.sort((a,b)=>a.number-b.number)){
    const index=bank.entries.findIndex(entry=>entry.number===assignment.number),id=references[index].id,resource=current.get(id);
    if(!resource)throw new Error(`Fiche NAM de référence absente de la bibliothèque : ${assignment.number}.`);
    if(resource.kind!=='nam')throw new Error(`Fiche de référence ${assignment.number} modifiée : type NAM requis.`);
    const declaration=bank.entries[index],single=assignment.files.length===1;
    const headrushBindings=resource.bindings.filter(binding=>binding.target==='headrush');
    if(headrushBindings.length>1)throw new Error('Plusieurs installations HeadRush sur la même fiche.');
    if(!single&&headrushBindings[0]?.confirmed)
      throw new Error(`Installation HeadRush déjà confirmée pour ${resource.name} : choix de variante manuel à conserver.`);
    const description=resource.description.replace('Nom/chemin HeadRush non relevé.',
      'Fichiers HeadRush relevés sur le Core ; variantes exactes décrites dans les fiches associées.');
    const variantRefs:{id:string;fileName:string;variantLabel:string}[]=[];
    for(const file of assignment.files){
      const identityKey=`user-reference-variant:${bank.id}:${file.fileName}`;
      const variantId=single?id:`studio:headrush:${createHash('sha256').update(identityKey).digest('hex').slice(0,32)}`;
      variantRefs.push({id:variantId,fileName:file.fileName,variantLabel:file.variantLabel});
      let target:ToneResource;
      if(single){
        const exactNote=`Variante HeadRush exacte : ${file.variantLabel}. Nom de fichier : ${file.fileName}. Les usages du tableau décrivent la famille ; le nom exact précise cette capture et prévaut pour son réglage (clean, crunch, micro ou boost). La variante GP-150 n’a pas été inspectée : cette précision concerne uniquement le fichier HeadRush.`;
        target=bind({...resource,description:description.includes(exactNote)?description:`${description}\n${exactNote}`},file);
      } else {
        const previous=current.get(variantId);
        if(previous&&(previous.kind!=='nam'||previous.metadata.parentReferenceId!==id))
          throw new Error(`Identité de variante déjà utilisée ou modifiée : ${file.fileName}.`);
        const candidate=previous??validateResource({id:variantId,url:'',name:file.variantLabel,kind:'nam',role:file.role,aiEnabled:file.aiEnabled,
          description:[`Variante NAM HeadRush de la référence ${declaration.name} : ${file.variantLabel}.`,
            `Genre de la référence : ${declaration.genre}. Amplificateur : ${declaration.amp}.`,
            `Usage/style de la famille : ${declaration.usage}.`,
            `Variante exacte installée : ${file.fileName}. Le nom exact (clean, crunch, micro ou boost) précise cette capture et prévaut sur le style général de la famille.`,
            file.role==='amp_cab'?'Rôle AMP+CAB déclaré par l’utilisateur pour le pack ; contenu non inspecté. Ne pas ajouter de baffle ou IR actif.':'Marquage POW : rôle à qualifier, recherche IA désactivée ; ne pas déduire la présence du baffle du pack.',
            'Référence privilégiée par l’utilisateur pour les recherches si adaptée au son demandé. Aucun contenu sonore analysé.'].join('\n'),
          retrievedAt:capturedAt,revision:0,bindings:[],metadata:{source:'studio-headrush-inventory',identity:identityKey,
            parentReferenceId:id,referenceBankId:bank.id,referenceNumber:assignment.number,variantLabel:file.variantLabel,
            confidence:file.role==='amp_cab'?'user-declared-pack':'unqualified',roleConfidence:file.role==='amp_cab'?'user-declared-pack':'unknown',
            roleUserConfirmed:file.role==='amp_cab',descriptionUserConfirmed:true,installationVerified:false,contentKnown:false,gearType:file.role,
            keywords:[declaration.genre,declaration.amp,declaration.usage,file.variantLabel],
            provenance:{kind:'user-declared-pack-with-observed-filename',bank:bank.id,parentReferenceId:id,declaredAt:bank.declaredAt,
              observedAt:capturedAt,observationSha256,source:bank.source,roleMeasured:false},
            userDeclaration:{...declaration,role:'amp_cab',appliesTo:'pack',...(file.role==='unknown'?{exception:'POW variant requires individual qualification'}:{})}}});
        target=bind(candidate,file);save(target,previous);
      }
      if(single)save(target,resource);
      if(target.aiEnabled!==false&&target.role==='amp_cab')eligiblePaths++;else excludedPaths++;
      bindings.push({number:assignment.number,id:variantId,name:target.name,fileName:file.fileName});
    }
    if(!single){
      const variantNote=`Pack installé sur HeadRush : ${assignment.files.length} variantes avec chemins confirmés dans les fiches associées. Choisir une variante pour un rig HeadRush ; aucune variante par défaut.`;
      save({...structuredClone(resource),description,
        bindings:resource.bindings.map(binding=>binding.target==='headrush'&&binding.notes?.includes(PENDING_INSTALLATION_NOTE)
          ?{...structuredClone(binding),notes:binding.notes.replace(PENDING_INSTALLATION_NOTE,variantNote)}:structuredClone(binding)),
        metadata:{...structuredClone(resource.metadata),headrushVariants:variantRefs,
          headrushVariantObservation:{source:'filename-listing',observedAt:capturedAt,device:identity,host,observationSha256,
            contentIdentityVerified:false,transferQualified:false}}},resource);
    }
  }
  return {resourcesToSave,referenceIds,bindings,counts:{bound:bindings.length,unchanged,created,updated,eligiblePaths,excludedPaths},observationSha256};
}
