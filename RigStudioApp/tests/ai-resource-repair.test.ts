import test from 'node:test';
import assert from 'node:assert/strict';
import { applyResourceFixes, resourceRepairFormat } from '../electron/ai-resource-repair.js';
import type { ResourceReferenceIssue } from '../electron/ai-resource-aliases.js';

const issues: ResourceReferenceIssue[] = [{path:'blocks[1].resourceId',value:'wrong-id',reason:'unknown',allowedAliases:['NAM_001','NAM_002']}];
const candidate = {name:'Musical intent', notes:'Keep uncertainty', blocks:[
  {equipmentId:'headrush:Green JRC-OD',enabled:true,settings:{Drive:16}},
  {equipmentId:'headrush:Neural Amp Modeler',enabled:true,settings:{Doubling:false},resourceId:'wrong-id'},
  {equipmentId:'headrush:Eleven Reverb',enabled:true,settings:{Mix:9}},
]};

test('reference patch changes only a reported invalid field and leaves original immutable',()=>{
  const result=applyResourceFixes(candidate,{resourceFixes:[{path:'blocks[1].resourceId',resourceId:'NAM_001'}]},issues);
  assert.deepEqual(result,{...candidate,blocks:candidate.blocks.map((block,index)=>index===1?{...block,resourceId:'NAM_001'}:block)});
  assert.equal(candidate.blocks[1].resourceId,'wrong-id');
  assert.deepEqual(resourceRepairFormat(issues).name,'rigstudio_resource_fixes');
});

test('reference patch refuses topology, settings, unreported fields, duplicate paths and guessed identifiers',()=>{
  for(const value of [
    {resourceFixes:[{path:'blocks[1].resourceId',resourceId:'NAM_001'}],blocks:[]},
    {resourceFixes:[{path:'blocks[0].settings.Drive',resourceId:'NAM_001'}]},
    {resourceFixes:[{path:'blocks[0].resourceId',resourceId:'NAM_001'}]},
    {resourceFixes:[{path:'blocks[1].resourceId',resourceId:'nam_001'}]},
    {resourceFixes:[{path:'blocks[1].resourceId',resourceId:'NAM_001',settings:{}}]},
    {resourceFixes:[{path:'blocks[1].resourceId',resourceId:'NAM_001'},{path:'blocks[1].resourceId',resourceId:'NAM_001'}]},
  ])assert.throws(()=>applyResourceFixes(candidate,value,issues),/Correction NAM\/IR refusée/);
  assert.throws(()=>resourceRepairFormat([{...issues[0],path:'__proto__.resourceId'}]),/invalide/);
  assert.throws(()=>resourceRepairFormat([{...issues[0],allowedAliases:[]}]),/invalide/);
});

test('decision and alternative corrections are checked per path, with no cross-role alias substitution',()=>{
  const input={blocks:[],blockDecisions:[{alternatives:[{resourceId:'bad'}]}],resourceDecisions:[{consideredResourceIds:['bad']} ]};
  const mixed:ResourceReferenceIssue[]=[
    {path:'blockDecisions[0].alternatives[0].resourceId',value:'bad',reason:'unknown',allowedAliases:['NAM_001']},
    {path:'resourceDecisions[0].consideredResourceIds[0]',value:'bad',reason:'unknown',allowedAliases:['IR_001']},
  ];
  const patch={resourceFixes:mixed.map(issue=>({path:issue.path,resourceId:issue.allowedAliases[0]}))};
  assert.deepEqual(applyResourceFixes(input,patch,mixed),{blocks:[],blockDecisions:[{alternatives:[{resourceId:'NAM_001'}]}],resourceDecisions:[{consideredResourceIds:['IR_001']}]});
  assert.throws(()=>applyResourceFixes(input,{resourceFixes:patch.resourceFixes.map(fix=>({...fix,resourceId:'NAM_001'}))},mixed),/hors des choix/);
  assert.throws(()=>applyResourceFixes(candidate,{resourceFixes:[{path:'blocks[42].resourceId',resourceId:'NAM_001'}]},[{...issues[0],path:'blocks[42].resourceId'}]),/chemin absent/);
});
