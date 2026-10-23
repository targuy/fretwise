/** Direct read-only NAM/IR preview; historical inventory chooses paths, live Core proves presence. */
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {verificationRuntime} from './headrush-verification-runtime.js';
import {previewHeadrush,exportHeadrushBinding} from '../electron/headrush.js';
import {requestHeadrush} from '../electron/headrush-runtime.js';
import type {Rig,ToneResource} from '../src/domain.js';

const position=process.argv.indexOf('--inventory');
if(position<0 || !process.argv[position+1])throw new Error('--inventory <headrush.file-inventory.v1.json> requis.');
const inventory=JSON.parse(await readFile(resolve(process.argv[position+1]),'utf8'));
if(inventory.schemaVersion!=='headrush.file-inventory.v1'||!Array.isArray(inventory.entries))throw new Error('Inventaire HeadRush attendu.');
const paths=['nam_user','ir'].map(root=>inventory.entries.find((item:{rootId:string;kind:string;path:string})=>item.rootId===root&&item.kind==='file')?.path);
if(paths.some(path=>typeof path!=='string'))throw new Error('Choisir un inventaire contenant NAM User et IR.');
const now=new Date().toISOString();
const resources:ToneResource[]=paths.map((path,index)=>({id:randomUUID(),url:'',name:'Read-only resource check',description:'Historical path; live presence must be verified.',kind:index===0?'nam':'ir',metadata:{},retrievedAt:now,bindings:[{target:'headrush',fileName:path,confirmed:true}]}));
const rig:Rig={id:randomUUID(),name:'Resource Preview QA',description:'Read-only NAM/IR preview',kind:'sound',tags:[],notes:'',createdAt:now,updatedAt:now,revision:0,
  blocks:resources.map((resource,index)=>({id:randomUUID(),name:resource.kind,equipmentId:index===0?'headrush:Neural Amp Modeler':'headrush:IR',enabled:true,settings:{Doubling:false},resourceId:resource.id}))};
const runtime=await verificationRuntime();
try {
  const exported=await exportHeadrushBinding(rig,resources);
  if(!exported.message.includes('non vérifiée'))throw new Error('Offline export must declare inventory unverified.');
  const before=await requestHeadrush('status');
  const preview=await previewHeadrush(rig,resources);
  const after=await requestHeadrush('status');
  const changed=['loadedId','loadedRig','loadedDirty','saveDialogOpen','rigCount'].filter(key=>before[key]!==after[key]);
  if(changed.length||after.reachable!==true||after.loadedDirty!==false)throw new Error('Read-only state check failed.');
  const artifact=resolve('artifacts',`headrush-resources-${now.replace(/[:.]/g,'-')}.json`);
  await writeFile(artifact,JSON.stringify({ok:true,executable:runtime.executable,paths,exportMessage:exported.message,preview,before,after,changed,hardwareApplyCalled:false,nodeFetchBlocked:true},null,2));
  console.log(JSON.stringify({ok:true,artifact,resources:resources.length,steps:(preview.preview.steps as unknown[]).length,changed,hardwareApplyCalled:false},null,2));
} finally {runtime.close();}
