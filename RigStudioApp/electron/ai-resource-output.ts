/** Strict wire format for native resource choices; native settings remain lossless. */
type JsonSchema=Record<string,unknown>;
const forbiddenKeys=new Set(['__proto__','prototype','constructor']);
const objectSchema=(properties:Record<string,JsonSchema>):JsonSchema=>({type:'object',properties,
  required:Object.keys(properties),additionalProperties:false});
const arraySchema=(items:JsonSchema):JsonSchema=>({type:'array',items});
const stringSchema:JsonSchema={type:'string'};
const nullableString:JsonSchema={type:['string','null']};

/** Resource enum appears once in $defs; no catalogue, alias or setting is truncated. */
export function buildResourceOutputFormat(allowedAliases:string[]):{type:'json_schema';name:string;strict:true;schema:JsonSchema} {
  const aliases=[...new Set(allowedAliases)];
  if(!aliases.length||aliases.some(value=>typeof value!=='string'||!value.length))
    throw new Error('Choix de ressources structurés absents ou invalides.');
  // The stage enum contributes two values to the provider's global 1,000-value limit.
  if(aliases.length+2>1000)throw new Error('Trop de choix de ressources pour le format structuré. Aucun choix n’a été supprimé.');
  if(aliases.reduce((sum,value)=>sum+value.length,0)>15000&&aliases.length>250)
    throw new Error('Identifiants de ressources trop longs pour le format structuré. Aucun choix n’a été supprimé.');
  const settings=arraySchema(objectSchema({key:stringSchema,value:{anyOf:[{type:'string'},{type:'number'},{type:'boolean'}]}}));
  const resourceId:JsonSchema={anyOf:[{$ref:'#/$defs/resourceAlias'},{type:'null'}]};
  const alternative=objectSchema({equipmentId:stringSchema,resourceId,settings,reason:stringSchema});
  const schema=objectSchema({
    name:stringSchema,description:stringSchema,tags:arraySchema(stringSchema),notes:stringSchema,
    blocks:arraySchema(objectSchema({equipmentId:stringSchema,name:stringSchema,enabled:{type:'boolean'},settings,resourceId})),
    resourceDecisions:arraySchema(objectSchema({stage:{type:'string',enum:['amp','cab']},reason:stringSchema,
      consideredResourceIds:arraySchema({$ref:'#/$defs/resourceAlias'})})),
    blockDecisions:arraySchema(objectSchema({blockIndex:{type:'integer'},reason:stringSchema,
      alternatives:arraySchema(alternative),noAlternativeReason:nullableString})),
    moduleResolutions:arraySchema(objectSchema({module:stringSchema,reason:stringSchema})),
    unavailableReason:nullableString,
  });
  schema.$defs={resourceAlias:{type:'string',enum:aliases}};
  return {type:'json_schema',name:'rigstudio_resource_rig',strict:true,schema};
}

function record(value:unknown,label:string):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error(`${label} : objet attendu.`);
  return value as Record<string,unknown>;
}

function normalizeSettings(value:unknown):Record<string,string|number|boolean> {
  const rows:Array<[string,unknown]>=Array.isArray(value)?value.map(item=>{
    const row=record(item,'Réglage IA');
    if(Object.keys(row).length!==2||!Object.hasOwn(row,'key')||!Object.hasOwn(row,'value')||typeof row.key!=='string')
      throw new Error('Réglage IA structuré invalide : key et value requis.');
    return [row.key,row.value];
  }):Object.entries(record(value,'Réglages IA'));
  const seen=new Set<string>();
  for(const [key,item] of rows){
    if(!key||forbiddenKeys.has(key)||seen.has(key))throw new Error('Clé de réglage IA interdite ou dupliquée.');
    if(!['string','number','boolean'].includes(typeof item)||typeof item==='number'&&!Number.isFinite(item))
      throw new Error('Valeur de réglage IA invalide : texte, nombre fini ou booléen attendu.');
    seen.add(key);
  }
  return Object.fromEntries(rows) as Record<string,string|number|boolean>;
}

/** Decode settings tuples without coercion; null markers only remove optional wire fields. */
export function normalizeResourceCandidate(value:Record<string,unknown>):Record<string,unknown> {
  const candidate=structuredClone(value);
  const normalizeChoice=(value:unknown)=>{
    const choice=record(value,'Bloc ou alternative IA');
    if(choice.settings!==undefined)choice.settings=normalizeSettings(choice.settings);
    if(choice.resourceId===null)delete choice.resourceId;
  };
  if(Array.isArray(candidate.blocks))candidate.blocks.forEach(normalizeChoice);
  if(Array.isArray(candidate.blockDecisions))for(const value of candidate.blockDecisions){
    const decision=record(value,'Décision IA');
    if(Array.isArray(decision.alternatives))decision.alternatives.forEach(normalizeChoice);
    if(decision.noAlternativeReason===null)delete decision.noAlternativeReason;
  }
  if(candidate.unavailableReason===null)delete candidate.unavailableReason;
  return candidate;
}
