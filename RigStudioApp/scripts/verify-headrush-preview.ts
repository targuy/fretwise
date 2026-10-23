/** Integration check: local staging and read-only device preview; deliberately no apply import. */
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { previewHeadrush } from '../electron/devices.js';
import type { Rig } from '../src/domain.js';

const outputDirectory=resolve('artifacts');
const startedAt=new Date().toISOString();
const rig:Rig={id:randomUUID(),name:'App Preview QA',description:'Aperçu Amp/Cab uniquement, aucune application sur appareil.',
  kind:'sound',tags:['integration-preview'],notes:'',createdAt:startedAt,updatedAt:startedAt,revision:0,blocks:[
    {id:'amp',equipmentId:'headrush:Amp',name:'82 Lead 800',enabled:true,settings:{Type:'82 Lead 800 100W',GainA:62,Bass:55,Mid:60,Treble:65}},
    {id:'cab',equipmentId:'headrush:Cab',name:'4x12 Green 25W',enabled:true,settings:{CabType:'4x12 Green 25W',MicType:'Dyn 57',OnAxis:false}},
  ]};
async function status():Promise<Record<string,unknown>> {
  const response=await fetch('http://127.0.0.1:8765/api/devices/headrush/status',{signal:AbortSignal.timeout(12000),redirect:'error'});
  if(!response.ok) throw new Error(`HeadRush status HTTP ${response.status}`);
  const full=await response.json() as Record<string,unknown>;
  return Object.fromEntries(['host','reachable','deviceName','appVersion','loadedRig','loadedDirty','saveDialogOpen','rigCount','catalogCompatible','firmwareMatches']
    .map(key=>[key,full[key]]));
}
const before=await status();
if(before.reachable!==true) throw new Error('HeadRush inaccessible; aucun aperçu tenté.');
let result:Awaited<ReturnType<typeof previewHeadrush>>|undefined;
let error:string|undefined;
try {result=await previewHeadrush(rig,[]);} catch(cause) {error=cause instanceof Error?cause.message:String(cause);}
const after=await status();
const changed=Object.keys(before).filter(key=>before[key]!==after[key]);
const artifact={schema:'rigstudio.headrush.preview-check.v1',startedAt,finishedAt:new Date().toISOString(),
  rig,before,after,changed,result,error,hardwareApplyCalled:false,hardwareStateUnchanged:changed.length===0,
  localLibraryStaged:result!==undefined};
await mkdir(outputDirectory,{recursive:true});
const output=join(outputDirectory,`headrush-preview-${startedAt.replace(/[:.]/g,'-')}.json`);
await writeFile(output,JSON.stringify(artifact,null,2));
console.log(JSON.stringify({output,ok:!error&&changed.length===0,mode:result?.preview.mode,
  applicable:result?.preview.applicable,steps:(result?.preview.steps as unknown[]|undefined)?.length,
  loadedRig:after.loadedRig,dirty:after.loadedDirty,changed,error,hardwareApplyCalled:false},null,2));
if(error||changed.length)process.exitCode=1;
