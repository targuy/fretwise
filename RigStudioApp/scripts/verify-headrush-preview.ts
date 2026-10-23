/** Integration check: embedded-engine read-only preview; deliberately no apply import. */
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { previewHeadrush } from '../electron/devices.js';
import { requestHeadrush } from '../electron/headrush-runtime.js';
import { verificationRuntime } from './headrush-verification-runtime.js';
import type { Rig } from '../src/domain.js';

const outputDirectory=resolve('artifacts');
const startedAt=new Date().toISOString();
const rig:Rig={id:randomUUID(),name:'App Preview QA',description:'Aperçu Amp/Cab uniquement, aucune application sur appareil.',
  kind:'sound',tags:['integration-preview'],notes:'',createdAt:startedAt,updatedAt:startedAt,revision:0,blocks:[
    {id:'amp',equipmentId:'headrush:Amp',name:'82 Lead 800',enabled:true,settings:{Doubling:false,Type:'82 Lead 800 100W',GainA:62,Bass:55,Mid:60,Treble:65}},
    {id:'cab',equipmentId:'headrush:Cab',name:'4x12 Green 25W',enabled:true,settings:{Doubling:false,CabType:'4x12 Green 25W',MicType:'Dyn 57',OnAxis:false}},
  ]};
async function status():Promise<Record<string,unknown>> {
  const full=await requestHeadrush('status');
  return Object.fromEntries(['host','reachable','deviceName','appVersion','loadedRig','loadedId','loadedDirty','saveDialogOpen','rigCount','catalogCompatible','firmwareMatches']
    .map(key=>[key,full[key]]));
}
const runtime=await verificationRuntime();
try {
const before=await status();
if(before.reachable!==true) throw new Error('HeadRush inaccessible; aucun aperçu tenté.');
let result:Awaited<ReturnType<typeof previewHeadrush>>|undefined;
let error:string|undefined;
try {result=await previewHeadrush(rig,[]);} catch(cause) {error=cause instanceof Error?cause.message:String(cause);}
const after=await status();
const changed=Object.keys(before).filter(key=>before[key]!==after[key]);
const artifact={schema:'rigstudio.headrush.preview-check.v1',startedAt,finishedAt:new Date().toISOString(),
  runtime:{executable:runtime.executable,dataDirectory:runtime.dataDirectory,host:runtime.host,allowWrite:false,nodeFetchBlocked:true},
  rig,before,after,changed,result,error,hardwareApplyCalled:false,hardwareStateUnchanged:changed.length===0,
  localLibraryStaged:false};
await mkdir(outputDirectory,{recursive:true});
const output=join(outputDirectory,`headrush-preview-${startedAt.replace(/[:.]/g,'-')}.json`);
await writeFile(output,JSON.stringify(artifact,null,2));
console.log(JSON.stringify({output,ok:!error&&changed.length===0,mode:result?.preview.mode,
  applicable:result?.preview.applicable,steps:(result?.preview.steps as unknown[]|undefined)?.length,
  loadedRig:after.loadedRig,dirty:after.loadedDirty,changed,error,hardwareApplyCalled:false},null,2));
if(error||changed.length)process.exitCode=1;
} finally {runtime.close();}
