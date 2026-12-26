import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResourceOutputFormat,normalizeResourceCandidate } from '../electron/ai-resource-output.js';

test('strict native resource schema shares exact alias enum and closes every object',()=>{
  const format=buildResourceOutputFormat(['R001','R002']);
  assert.equal(format.type,'json_schema');assert.equal(format.strict,true);
  let enumValues=0,objects=0;
  const visit=(value:unknown)=>{
    if(!value||typeof value!=='object')return;
    if(Array.isArray(value)){value.forEach(visit);return;}
    const node=value as Record<string,unknown>;
    if(node.type==='object'){
      objects++;assert.equal(node.additionalProperties,false);
      assert.deepEqual(node.required,Object.keys(node.properties as object));
    }
    if(Array.isArray(node.enum))enumValues+=node.enum.length;
    Object.values(node).forEach(visit);
  };
  visit(format.schema);
  assert.ok(objects>=7);assert.equal(enumValues,4,'Two aliases and two stage values, without repeated alias enums');
  assert.deepEqual((format.schema.$defs as Record<string,{enum:string[]}>).resourceAlias.enum,['R001','R002']);
  assert.ok(Object.hasOwn(format.schema.properties as object,'moduleResolutions'),'Valeton conflict explanations remain expressible');
});

test('strict resource enum capacity refuses excess rather than silently dropping candidates',()=>{
  assert.doesNotThrow(()=>buildResourceOutputFormat(Array.from({length:998},(_,index)=>`R${index}`)));
  assert.throws(()=>buildResourceOutputFormat(Array.from({length:999},(_,index)=>`R${index}`)),/Aucun choix/);
  assert.throws(()=>buildResourceOutputFormat([]),/absents/);
  assert.throws(()=>buildResourceOutputFormat(Array.from({length:251},(_,index)=>`R${index}${'x'.repeat(80)}`)),/Aucun choix/);
});

test('wire settings preserve strings, booleans and numeric controls for blocks and alternatives without mutation',()=>{
  const wire={name:'Original name',notes:'Exact musical intent',blocks:[{equipmentId:'headrush:Neural Amp Modeler',enabled:false,
    resourceId:'R001',settings:[{key:'Doubling',value:false},{key:'Gain',value:0},{key:'Model label',value:'82 Lead 800 100W'}]}],
    blockDecisions:[{blockIndex:0,reason:'Original reason',noAlternativeReason:null,alternatives:[{equipmentId:'headrush:IR',resourceId:null,settings:[{key:'Level',value:-1.25}]}]}],
    resourceDecisions:[{stage:'amp',reason:'Exact considered set',consideredResourceIds:['R001','R002']}],moduleResolutions:[{module:'2',reason:'Preserved conflict explanation'}],unavailableReason:null};
  const before=structuredClone(wire),result=normalizeResourceCandidate(wire);
  assert.deepEqual(wire,before);
  const {unavailableReason:_unavailable,...expected}=wire;
  assert.deepEqual(result,{...expected,blocks:[{...wire.blocks[0],settings:{Doubling:false,Gain:0,'Model label':'82 Lead 800 100W'}}],
    blockDecisions:[{blockIndex:0,reason:'Original reason',alternatives:[{equipmentId:'headrush:IR',settings:{Level:-1.25}}]}]});
});

test('legacy canonical settings remain accepted and dangerous duplicate or coerced settings fail',()=>{
  assert.deepEqual(normalizeResourceCandidate({blocks:[{settings:{Doubling:false,Level:0,Type:'original'}}]}),{blocks:[{settings:{Doubling:false,Level:0,Type:'original'}}]});
  for(const settings of [[{key:'Gain',value:1},{key:'Gain',value:2}],[{key:'__proto__',value:'x'}],
    [{key:'constructor',value:'x'}],[{key:'Gain',value:null}],[{key:'Gain',value:{number:1}}],[{key:'Gain',value:NaN}],
    [{key:'Gain',value:1,hidden:true}],JSON.parse('{"__proto__":1}')])
    assert.throws(()=>normalizeResourceCandidate({blocks:[{settings}]}),/réglage|Réglage|Valeur/);
});
