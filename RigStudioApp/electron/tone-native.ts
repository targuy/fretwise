/** Source-based native TONE3000 editing. Existing captures, topology and opaque data remain intact. */
import { createHash, randomUUID } from 'node:crypto';
import type { Block, Rig, Setting } from '../src/domain.js';
import { parseTonePreset, encodeTonePreset, getToneProperty, setToneProperty, toneEmbeddedDigests,
  type ToneTree, type TonePresetDocument } from './tone-preset.js';
import { toneControls, toneSettingFromWire, toneSettingToWire, type ToneControl } from './tone-equipment.js';
export { tonePresetEquipment } from './tone-equipment.js';

function fail(reason:string):never {throw new Error(`TONE3000 : ${reason}`);}
const one=(node:ToneTree,type:string):ToneTree|undefined=>{
  const found=node.children.filter(child=>child.type===type);
  if(found.length>1) fail(`structure ${type} ambiguë dans le preset source.`);
  return found[0];
};
const has=(node:ToneTree,key:string)=>node.properties.some(property=>property.name===key);
const aliases:Record<string,string>={transposeEnabled:'pitchEnabled',transposeSemitones:'pitchSemitones',
  transposeStep:'pitchStep',transposeTonality:'pitchTonality',transposeWindow:'pitchWindow'};
interface Location { node:ToneTree; property:string; control:ToneControl }
interface SourceBlock { block:Block; node?:ToneTree; lane?:ToneTree; locations:Map<string,Location> }

function title(node:ToneTree,side:string,index:number):string {
  let name='Modèle embarqué';
  const raw=getToneProperty(node,'toneJson');
  if(typeof raw==='string') {
    try {
      const tone:unknown=JSON.parse(raw);
      if(tone && typeof tone==='object' && !Array.isArray(tone)) {
        const record=tone as Record<string,unknown>;
        const text=record.title??record.name;
        if(typeof text==='string'&&text.trim()) name=text.trim();
      }
    } catch { /* Opaque captured metadata is never rewritten by this adapter. */ }
  }
  return `${side} ${index+1} · ${name}`.slice(0,160);
}

function addSetting(settings:Record<string,Setting>,locations:Map<string,Location>,control:ToneControl,node:ToneTree,property:string):void {
  if(!has(node,property)) return;
  const setting=toneSettingFromWire(control,getToneProperty(node,property));
  if(setting!==undefined) {settings[control.key]=setting;locations.set(control.key,{node,property,control});}
}

function describe(document:TonePresetDocument):SourceBlock[] {
  if(getToneProperty(document.root,'schemaVersion')!==1) fail('version de schéma non qualifiée ; seul schemaVersion 1 est pris en charge.');
  const snapshot=one(document.root,'ChainSnapshot');
  if(!snapshot) return fail('ChainSnapshot absent du preset source.');
  const params=one(document.root,'Params');
  if(!params) return fail('contrôles généraux absents du preset source.');
  const master:SourceBlock={block:{id:'tone3000-master',equipmentId:'tone3000:master',name:'Contrôles généraux TONE3000',enabled:true,settings:{}},locations:new Map()};
  const seenParams=new Set<string>();
  for(const param of params.children) {
    if(param.type!=='Param') continue;
    const nativeId=getToneProperty(param,'id');
    if(typeof nativeId!=='string') continue;
    const key=aliases[nativeId]??nativeId;
    const control=toneControls('tone3000:master').find(item=>item.key===key);
    if(!control) continue;
    if(seenParams.has(key)) fail(`contrôle général dupliqué : ${key}.`);
    seenParams.add(key);addSetting(master.block.settings,master.locations,control,param,'value');
  }
  const result=[master];
  const ids=new Set<string>();
  const left=one(snapshot,'ChainBlocks');
  if(!left) return fail('chaîne gauche absente du preset source.');
  const right=one(snapshot,'RightChainBlocks');
  for(const [side,lane] of [['Gauche',left],['Droite',right]] as const) {
    if(!lane) continue;
    let index=0, segment=0;
    for(const node of lane.children) {
      if(node.type!=='ChainBlock') {segment++;continue;}
      const type=getToneProperty(node,'type');
      if(type==='insert') {segment++;continue;}
      if(type!=='nam'&&type!=='ir') fail('type de bloc non qualifié dans le preset source.');
      const nativeId=getToneProperty(node,'id');
      if(typeof nativeId!=='string'||!nativeId||ids.has(nativeId)) fail('identité de bloc absente ou dupliquée.');
      ids.add(nativeId);
      const id=`tone-${createHash('sha256').update(nativeId).digest('hex').slice(0,32)}`;
      const equipmentId=`tone3000:${type}`;
      const enabled=getToneProperty(node,'enabled')??true;
      if(typeof enabled!=='boolean' && enabled!==0 && enabled!==1) fail('bypass de bloc non qualifié.');
      const item:SourceBlock={block:{id,equipmentId,name:title(node,side,index++),enabled:Boolean(enabled),settings:{},toneOrderGroup:`${side}:${segment}`},node,lane,locations:new Map()};
      const eq=one(node,'Eq');
      for(const control of toneControls(equipmentId)) {
        if(!control.key.startsWith('eq.')) addSetting(item.block.settings,item.locations,control,node,control.key);
        else if(eq) {
          const parts=control.key.split('.');
          if(parts.length===2) addSetting(item.block.settings,item.locations,control,eq,parts[1]);
          else {
            const band=eq.children[Number(parts[1])];
            if(band?.type==='Band') addSetting(item.block.settings,item.locations,control,band,parts[2]);
          }
        }
      }
      result.push(item);
    }
  }
  if(result.length===1) fail('aucun bloc NAM ou IR dans le preset source.');
  if(result.length>40) fail('preset source limité à 39 blocs audio pour cette édition.');
  return result;
}

/** The main process attaches a local vault reference; no source model bytes enter the rig JSON. */
export function decodeTonePresetRig(bytes:Uint8Array):Rig {
  const document=parseTonePreset(bytes);
  const name=getToneProperty(document.root,'name');
  if(typeof name!=='string'||!name.trim()) fail('nom du preset source absent.');
  const now=new Date().toISOString();
  return {id:randomUUID(),name:String(name).slice(0,160),kind:'sound',description:'Preset natif TONE3000. Modèles embarqués et routage du preset source conservés.',
    notes:'Édition native des contrôles présents dans la source. Le nombre de blocs, les modèles et leur chaîne restent ceux du preset importé. Ordre éditable dans chaque segment de chaîne, sans franchir les inserts. Routage, éventuels inserts et contrôles non qualifiés conservés, non éditables ici. Bypass et réglages modifiables ; enregistrer une copie sous un autre nom.',
    tags:['TONE3000','preset natif'],revision:0,createdAt:now,updatedAt:now,blocks:describe(document).map(item=>item.block)};
}

function setCompatible(node:ToneTree,property:string,value:Setting):void {
  const original=getToneProperty(node,property);
  // The same boolean control uses numeric Param.value and boolean ChainBlock/Eq properties.
  const compatible=typeof value==='boolean'&&typeof original==='number'?(value?1:0):value;
  setToneProperty(node,property,compatible);
}

/** Recover routing metadata for older saved rigs from verified immutable source bytes. */
export function hydrateToneOrderGroups(rig:Rig,bytes:Uint8Array):Rig {
  const source=describe(parseTonePreset(bytes));
  if(rig.blocks.length!==source.length || new Set(rig.blocks.map(block=>block.id)).size!==source.length) fail('identités de blocs source incohérentes.');
  return {...rig,blocks:rig.blocks.map(block=>{
    const original=source.find(item=>item.block.id===block.id);
    if(!original || original.block.equipmentId!==block.equipmentId) fail('modèle source incohérent.');
    const {toneOrderGroup:_old,...rest}=block;
    return {...rest,...(original.block.toneOrderGroup?{toneOrderGroup:original.block.toneOrderGroup}:{})};
  })};
}

/** Emit a distinct preset identity while retaining every original block identity and capture byte. */
export function composeTonePresetRig(rig:Rig,bytes:Uint8Array,options:{name?:string}={}):Buffer {
  const name=options.name??rig.name;
  if(typeof name!=='string'||!name.trim()||name!==name.trim()||Buffer.byteLength(name)>256||/[\x00-\x1f\x7f]/.test(name)) fail('nom de preset invalide.');
  const document=parseTonePreset(bytes),source=describe(document),embedded=toneEmbeddedDigests(document);
  if(!Array.isArray(rig.blocks)||rig.blocks.length!==source.length) fail('ajout ou suppression de blocs non pris en charge : conserver la chaîne source et utiliser le bypass.');
  const seen=new Set<string>();
  for(let index=0;index<source.length;index++) {
    const candidate=rig.blocks[index],original=source.find(item=>item.block.id===candidate.id);
    if(!original || seen.has(candidate.id) || candidate.equipmentId!==original.block.equipmentId) fail('ordre, chaîne ou modèle changé : cette édition doit conserver les blocs du preset source.');
    seen.add(candidate.id);
    if(original.block.toneOrderGroup!==source[index].block.toneOrderGroup || (!original.node && index!==0)) fail('ordre incompatible avec les chaînes et inserts du preset source.');
    if(candidate.resourceId!==undefined) fail('réaffectation NAM/IR non prise en charge : les modèles embarqués restent ceux du preset source.');
    if(typeof candidate.enabled!=='boolean') fail('bypass invalide.');
    if(!original.node && !candidate.enabled) fail('les contrôles généraux ne peuvent pas être retirés ou bypassés.');
    if(original.node && candidate.enabled!==original.block.enabled) setCompatible(original.node,'enabled',candidate.enabled);
    if(!candidate.settings||typeof candidate.settings!=='object'||Array.isArray(candidate.settings)) fail('réglages invalides.');
    for(const [key,value] of Object.entries(candidate.settings)) {
      const location=original.locations.get(key);
      if(!location) fail(`réglage absent ou non qualifié dans cette source : ${key}.`);
      // Critical: do not round-trip unchanged floats through display-unit conversion.
      if(value===original.block.settings[key]) continue;
      setCompatible(location.node,location.property,toneSettingToWire(location.control,value));
    }
  }
  // Move complete nodes, preserving capture bytes, identities and opaque properties.
  for(const lane of new Set(source.map(item=>item.lane).filter((item):item is ToneTree=>!!item))) {
    const wanted=rig.blocks.map(block=>source.find(item=>item.block.id===block.id)!).filter(item=>item.lane===lane);
    let cursor=0;
    lane.children=lane.children.map(node=>source.some(item=>item.node===node)?wanted[cursor++].node!:node);
  }
  const id=randomUUID().replaceAll('-','');
  for(const tree of [document.root,...(document.header?[document.header]:[])]) {
    setToneProperty(tree,'name',name);setToneProperty(tree,'id',id);
  }
  const encoded=encodeTonePreset(document);
  const digests=(items:ReturnType<typeof toneEmbeddedDigests>)=>JSON.stringify(items.map(({path: _path,...rest})=>JSON.stringify(rest)).sort());
  if(digests(toneEmbeddedDigests(parseTonePreset(encoded)))!==digests(embedded)) fail('les données embarquées ont changé ; export refusé.');
  return encoded;
}
