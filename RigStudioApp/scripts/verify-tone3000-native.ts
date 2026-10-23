/** Read installed factories only; emit edited copies and exact expected native changes under ignored artifacts. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodeTonePresetRig, composeTonePresetRig, tonePresetEquipment } from '../electron/tone-native.js';
import { parseTonePreset, encodeTonePreset, getToneProperty, setToneProperty, toneEmbeddedDigests,
  type ToneTree } from '../electron/tone-preset.js';
import { validateRig } from '../electron/store.js';
import type { Block, Setting } from '../src/domain.js';

const sourceDir=resolve(process.argv[2]??'C:/ProgramData/TONE3000/Presets/Factory');
const outputDir=resolve('artifacts/tone-native-mapping-qa',new Date().toISOString().replaceAll(':','-'));
mkdirSync(outputDir,{recursive:true});
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
function flatten(node:ToneTree,path='root'):Record<string,string|number|boolean|bigint> {
  const result:Record<string,string|number|boolean|bigint>={};
  for(const property of node.properties) {
    const value=getToneProperty(node,property.name);
    if(value!==undefined) result[`${path}/@${property.name}`]=value;
  }
  const indices=new Map<string,number>();
  for(const child of node.children) {
    const index=(indices.get(child.type)??0)+1;indices.set(child.type,index);
    Object.assign(result,flatten(child,`${path}/${child.type}[${index}]`));
  }
  return result;
}
const results=[];
for(const fileName of readdirSync(sourceDir).filter(name=>name.endsWith('.t3kpreset'))) {
  const sourcePath=join(sourceDir,fileName),source=readFileSync(sourcePath),sourceDocument=parseTonePreset(source);
  const rig=validateRig(decodeTonePresetRig(source),tonePresetEquipment(),[]);
  // Prove persistence/display conversion causes no native drift before performing real edits.
  const noOp=parseTonePreset(composeTonePresetRig(rig,source));
  for(const [tree,original] of [[noOp.root,sourceDocument.root],[noOp.header,sourceDocument.header]]) {
    if(!tree||!original) continue;
    for(const key of ['name','id']) setToneProperty(tree,key,getToneProperty(original,key)!);
  }
  assert.deepEqual(encodeTonePreset(noOp),source);
  const requested:Array<{blockId:string;equipmentId:string;key:string;before:Setting;after:Setting}>=[];
  const change=(block:Block,key:string,after:Setting)=>{
    if(!Object.hasOwn(block.settings,key)) return;
    const before=block.settings[key];if(before===after) return;
    block.settings[key]=after;requested.push({blockId:block.id,equipmentId:block.equipmentId,key,before,after});
  };
  change(rig.blocks[0],'inputLevel',-3);change(rig.blocks[0],'outputLevel',-6);change(rig.blocks[0],'gateEnabled',false);
  const nam=rig.blocks.find(block=>block.equipmentId==='tone3000:nam')!;
  assert.ok(nam,'Factory must contain a NAM for this qualification.');
  change(nam,'inputGain',2);change(nam,'outputGain',-2);change(nam,'mix',85);
  change(nam,'eq.0.gainDb',-1.5);change(nam,'eq.2.freqHz',750);
  const candidate=composeTonePresetRig(rig,source,{name:`RigStudio QA ${rig.name}`}),document=parseTonePreset(candidate);
  const embedded=toneEmbeddedDigests(document);assert.deepEqual(embedded,toneEmbeddedDigests(sourceDocument));
  const before=flatten(sourceDocument.root),after=flatten(document.root);
  const wireChanges=Object.keys(after).filter(path=>before[path]!==after[path]).map(path=>({path,before:before[path],after:after[path]}));
  const candidatePath=join(outputDir,fileName);writeFileSync(candidatePath,candidate,{flag:'wx'});
  results.push({fileName,sourcePath,candidatePath,sourceSha256:hash(source),candidateSha256:hash(candidate),
    sourceBytes:source.length,candidateBytes:candidate.length,blocks:rig.blocks.length,
    noOpByteExact:true,embeddedBlobsUnchanged:embedded.length,requested,wireChanges});
}
const reportPath=join(outputDir,'report.json');
writeFileSync(reportPath,JSON.stringify({createdAt:new Date().toISOString(),sourceDir,outputDir,results},(_key,value)=>typeof value==='bigint'?String(value):value,2));
console.log(JSON.stringify({reportPath,factories:results.length,changedControls:results.reduce((sum,row)=>sum+row.requested.length,0),embeddedBlobs:results.reduce((sum,row)=>sum+row.embeddedBlobsUnchanged,0)}));
