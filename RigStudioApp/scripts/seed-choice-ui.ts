/** Synthetic UI evidence only. Never seed the user's library or call a provider/device. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../electron/store.js';
import { headrushEquipment } from '../electron/headrush.js';
import { buildAIContext, generationContextSnapshots } from '../electron/ai-context.js';
import { GenerationTraceVault, generationTraceSummary, rigGenerationHash, type GenerationTrace } from '../electron/generation-trace.js';
import type { Rig, Setting } from '../src/domain.js';

const artifacts=resolve(dirname(fileURLToPath(import.meta.url)),'../artifacts');
const directory=resolve(process.env.RIGSTUDIO_DATA_DIR || '');
const inside=relative(artifacts,directory);
if(!process.env.RIGSTUDIO_DATA_DIR||!inside||inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside))throw new Error('Choice smoke seed requires an isolated artifacts directory.');
if(existsSync(join(directory,'library.sqlite')))throw new Error('Choice smoke never overwrites an existing library.');
mkdirSync(directory,{recursive:true});
const equipment=headrushEquipment();
const amp=equipment.find(item=>item.id==='headrush:Amp')!;
const types=amp.parameters.find(parameter=>parameter.key==='Type')!.options!;
const type=types.find(value=>/800/.test(value)) ?? types[0];
const alternative=types.find(value=>/Plexi/i.test(value)&&value!==type) ?? types.find(value=>value!==type)!;
const settings:Record<string,Setting>=Object.fromEntries(amp.parameters.filter(parameter=>!parameter.visibleWhen).map(parameter=>[parameter.key,parameter.default]));
settings.Type=type;settings.Doubling=false;
const now=new Date().toISOString();
const rig:Rig={id:randomUUID(),name:'QA choix documentés',description:'Fixture isolée : crunch britannique précis. Aucun appel IA.',kind:'sound',tags:['QA isolée'],notes:'Données synthétiques destinées au contrôle visuel, pas une qualification sonore.',createdAt:now,updatedAt:now,revision:0,
  blocks:[{id:randomUUID(),name:'Ampli britannique QA',equipmentId:amp.id,enabled:true,settings}]};
const context=buildAIContext({description:rig.description,kind:rig.kind,target:'headrush',language:'fr',equipment,resources:[]});
const reason='Ce modèle est retenu pour un crunch britannique précis et une attaque lisible. Justification synthétique pour vérifier la présentation.';
const trace:GenerationTrace={schemaVersion:'rigstudio.generation.v1',id:randomUUID(),createdAt:now,provider:'fixture',model:'qa-sans-appel-ia',target:'headrush',status:'accepted',rigId:rig.id,rigSha256:rigGenerationHash(rig),
  request:{instructions:'Fixture de contrôle visuel hors ligne.',prompt:context.prompt,payload:{}},response:{raw:'{"fixture":true}',sources:[]},manifest:context.manifest,snapshots:generationContextSnapshots(equipment,[]),
  selection:{blocks:structuredClone(rig.blocks),resourceDecisions:[],blockDecisions:[{blockIndex:0,reason,alternatives:[{equipmentId:amp.id,settings:{...settings,Type:alternative},reason:'Alternative réelle du catalogue ; texture plus ouverte, écartée dans cette fixture pour conserver une attaque plus serrée.'}]}]}};
const vault=new GenerationTraceVault(join(directory,'generation-traces'));
await vault.save(trace);
const store=new Store(join(directory,'library.sqlite'),equipment);
try {
  await store.initialize();
  const saved=store.saveRig({...rig,generationTrace:generationTraceSummary(trace)});
  const missing:Rig={...rig,id:randomUUID(),name:'QA modèle obligatoire absent',blocks:[{...rig.blocks[0],id:randomUUID(),name:'Modèle à choisir',settings:{Doubling:false}}]};
  const savedMissing=store.saveRig(missing);
  writeFileSync(join(directory,'choice-fixture.json'),JSON.stringify({rigId:saved.id,missingRigId:savedMissing.id,traceId:trace.id,type,alternative,reason},null,2));
  process.stdout.write(JSON.stringify({isolatedDirectory:directory,rigs:2,traceId:trace.id,type,alternative})+'\n');
} finally {store.close();}
