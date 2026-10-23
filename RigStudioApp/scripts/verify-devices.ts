/** Local capture roundtrips and native engine validation, with optional direct device reads. */
import { readFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { decodeValetonPrst, composeValetonPrst, localDeviceEquipment, probeDevices, exportDevice } from '../electron/devices.js';
import { validateRig } from '../electron/store.js';
import type { Rig } from '../src/domain.js';
import { verificationRuntime } from './headrush-verification-runtime.js';
const runtime=await verificationRuntime();
try {
const directory=resolve('../tools/valeton_gp150_lab/samples/capture_01/backup');
const equipment=localDeviceEquipment();
let valid=0;
const errors:{file:string;error:string}[]=[];
for(const file of (await readdir(directory)).filter(n=>n.endsWith('.prst'))) {
  try {
    const source=await readFile(join(directory,file)), rig=decodeValetonPrst(source);
    const persisted=validateRig(rig,equipment,[]);
    const output=composeValetonPrst(persisted,source,{name:'VERIFY'});
    if(!output.subarray(60).equals(source.subarray(60))) throw new Error('Opaque or module bytes changed');
    valid++;
  } catch(error) {errors.push({file,error:error instanceof Error?error.message:String(error)});}
}
const now=new Date().toISOString();
const rig:Rig={id:'verify',name:'VERIFY',description:'Verification locale sans sauvegarde',kind:'sound',tags:[],notes:'',
  createdAt:now,updatedAt:now,revision:0,blocks:[
    {id:'amp',equipmentId:'headrush:Amp',name:'82 Lead 800',enabled:true,settings:{Doubling:false,Type:'82 Lead 800 100W',GainA:62,Bass:55,Mid:60,Treble:65}},
    {id:'cab',equipmentId:'headrush:Cab',name:'Cab',enabled:true,settings:{Doubling:false,CabType:'4x12 Green 25W',MicType:'Dyn 57',OnAxis:false}},
  ]};
let headrush:string;
try {headrush=(await exportDevice(rig,'headrush')).message;} catch(error){headrush=String(error);}
console.log(JSON.stringify({valeton:{valid,errors},headrush,capabilities:await probeDevices(),
  runtime:{executable:runtime.executable,host:runtime.host,dataDirectory:runtime.dataDirectory,allowWrite:false,nodeFetchBlocked:true},hardwareWrites:false},null,2));
if(errors.length) process.exitCode=1;
} finally {runtime.close();}
