import test from 'node:test';
import assert from 'node:assert/strict';
import { newRig } from '../src/domain';
import type { Rig, Target } from '../src/domain';
import { chainWorkspace } from '../src/chain-workspace';

const generic: Rig = {...newRig(),id:'original',name:'Design',revision:1};
function device(target:Target, variant:'internal'|'nam'|'source'='internal'): Rig {
  return {...newRig(), id:`${target}-${variant}`, name:target,
    blocks:[{id:'amp',equipmentId:`${target}:amp`,name:'Amp',enabled:true,settings:{}}],
    adaptation:{target,variant,sourceRigId:generic.id,sourceName:generic.name,sourceRevision:1,adaptedAt:new Date().toISOString()}};
}
test('both rows stay available while editing either side and use current draft',()=>{
  const hardware=device('headrush');
  const library=[generic,hardware];
  const draft={...hardware,name:'Unsaved',blocks:[{id:'fuzz',name:'Fuzz',equipmentId:'headrush:Tri Fuzz',enabled:true,settings:{Sustain:0.6}}]};
  const editingHardware=chainWorkspace(draft,library,'headrush');
  assert.equal(editingHardware.generic,generic);
  assert.equal(editingHardware.hardware,draft);
  const genericDraft={...generic,name:'Unsaved original'};
  assert.equal(chainWorkspace(genericDraft,library,'headrush').generic,genericDraft);
  assert.equal(chainWorkspace(genericDraft,library,'headrush').hardware,hardware);
});
test('selected versions persist across generic editing; current draft takes priority',()=>{
  const internal=device('headrush'), nam=device('headrush','nam');
  const library=[generic,internal,nam];
  assert.equal(chainWorkspace(generic,library,'headrush',nam.id).hardware,nam);
  assert.equal(chainWorkspace(internal,library,'headrush',nam.id).hardware,internal);
});
test('hardware selection separates HeadRush, GP150 and TONE3000 families',()=>{
  const library=[generic,device('headrush'),device('valeton'),device('tone3000','source')];
  for(const target of ['headrush','valeton','tone3000'] as Target[]){
    const result=chainWorkspace(generic,library,target);
    assert.equal(result.generic,generic);assert.equal(result.hardware?.adaptation?.target,target);
    assert.equal(result.candidates.length,1);
  }
  assert.equal(chainWorkspace(generic,[generic],'valeton').hardware,undefined);
});
test('unrelated families never appear; detached imports do not fabricate generic designs',()=>{
  const other={...device('headrush'),adaptation:{...device('headrush').adaptation!,sourceRigId:'another'}};
  assert.equal(chainWorkspace(generic,[other],'headrush').hardware,undefined);
  const imported={...device('tone3000','source'),adaptation:undefined};
  assert.equal(chainWorkspace(imported,[generic],'tone3000').generic,undefined);
  assert.equal(chainWorkspace(imported,[generic],'tone3000').hardware,imported);
});
test('removing the final hardware block retains its device row and editable identity',()=>{
  const hardware={...device('headrush'),blocks:[]};
  const result=chainWorkspace(hardware,[generic],'headrush');
  assert.equal(result.generic,generic);assert.equal(result.hardware,hardware);
});
