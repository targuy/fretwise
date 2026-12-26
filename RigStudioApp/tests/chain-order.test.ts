import test from 'node:test';
import assert from 'node:assert/strict';
import { canMoveBlock, moveRigBlock } from '../src/chain-order.js';
import type { Rig } from '../src/domain.js';

function rig(prefix:string):Rig {
  return {id:'rig',name:'Test',description:'',kind:'sound',tags:[],notes:'',createdAt:'',updatedAt:'',revision:1,
    blocks:['compressor','drive','amp','cab'].map((name,index)=>({id:`b${index}`,equipmentId:`${prefix}${name}`,name,enabled:true,settings:{gain:index}}))};
}
for(const prefix of ['','headrush:','valeton:']) test(`chain order ${prefix||'generic'} keeps identities, settings and original immutable`,()=>{
  const original=rig(prefix),copy=JSON.stringify(original),moved=moveRigBlock(original,'b2',-1);
  assert.deepEqual(moved.blocks.map(block=>block.id),['b0','b2','b1','b3']);
  assert.equal(moved.blocks[1],original.blocks[2]);
  assert.equal(JSON.stringify(original),copy);
  assert.equal(canMoveBlock(original,'unknown',1),false);
  assert.equal(moveRigBlock(original,'b0',-1),original);
});
test('TONE controls expose source-group moves only',()=>{
  const value=rig('tone3000:');value.blocks[0].equipmentId='tone3000:master';
  value.blocks[1].toneOrderGroup='Gauche:0';value.blocks[2].toneOrderGroup='Gauche:0';value.blocks[3].toneOrderGroup='Droite:0';
  assert.equal(canMoveBlock(value,'b1',-1),false);
  assert.equal(canMoveBlock(value,'b1',1),true);
  assert.equal(canMoveBlock(value,'b2',1),false);
  delete value.blocks[2].toneOrderGroup;
  assert.equal(canMoveBlock(value,'b1',1),false);
});
