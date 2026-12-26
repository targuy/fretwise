/** Native controls from TONE3000 0.0.12, upstream ab5e5ae4388753184687d67816815aa481f2cea9.
 * Sources: Processor.cpp/ProcessorPresets.cpp/ProcessorState.cpp, BlockEq.cpp,
 * Spread.h/StereoOffset.h/ImageDeck.h. Values exposed in display units, not guessed gear mappings.
 */
import type { Equipment, Parameter, Setting } from '../src/domain.js';

type Wire = 'direct' | 'level48' | 'balance24' | 'percent' | 'crossover' | 'boolean' | 'pitchWindow';
export interface ToneControl extends Parameter { wire: Wire }
const number = (key:string,label:string,min:number,max:number,value:number,unit='',wire:Wire='direct',step=0.01):ToneControl =>
  ({key,label,min,max,default:value,unit,wire,step});
const bool = (key:string,label:string,value:boolean):ToneControl => ({key,label,default:value,wire:'boolean'});

const master:ToneControl[]=[
  number('inputLevel','Niveau d’entrée',-24,24,0,'dB','level48'),
  number('outputLevel','Niveau de sortie',-24,24,0,'dB','level48'),
  number('outputBalance','Balance des chaînes',-12,12,0,'dB','balance24'),
  number('toneBass','Graves',0,10,5),number('toneMid','Médiums',0,10,5),number('toneTreble','Aigus',0,10,5),
  bool('toneEqEnabled','Égaliseur global actif',true),
  bool('gateEnabled','Noise gate actif',true),number('gateThreshold','Seuil du gate',-100,0,-80,'dB'),
  number('gateRelease','Relâchement du gate',5,500,50,'ms'),number('gateHold','Maintien du gate',0,200,20,'ms'),
  number('gateRange','Atténuation du gate',20,80,80,'dB'),
  bool('pitchEnabled','Transposition active',false),number('pitchSemitones','Transposition',-24,24,0,'demi-tons'),
  bool('pitchStep','Transposition par demi-ton',true),number('pitchTonality','Limite de tonalité',1000,20000,20000,'Hz'),
  {key:'pitchWindow',label:'Fenêtre de transposition',default:'30 ms',options:['20 ms','30 ms','40 ms','60 ms'],wire:'pitchWindow'},
  bool('spreadEnabled','Élargissement mono actif',false),number('spreadOffset','Décalage Spread',-24,24,15,'ms','level48'),
  number('spreadWobble','Modulation Spread',0,100,25,'%','percent'),bool('spreadWobbleEnabled','Modulation Spread active',true),
  number('spreadCrossover','Coupure Spread',32.5,520,130,'Hz','crossover'),bool('spreadCrossoverEnabled','Coupure Spread active',true),
  bool('spreadDiffuseEnabled','Diffusion Spread active',true),
  bool('alignEnabled','Alignement stéréo actif',false),number('alignOffset','Décalage Align',-24,24,0,'ms','level48'),
  number('alignWobble','Modulation Align',0,100,25,'%','percent'),bool('alignWobbleEnabled','Modulation Align active',false),
  number('alignCrossover','Coupure Align',32.5,520,130,'Hz','crossover'),bool('alignCrossoverEnabled','Coupure Align active',false),
  bool('alignDiffuseEnabled','Diffusion Align active',false),
  number('chainPanLeft','Panorama chaîne gauche',0,100,0,'% droite','percent'),
  number('chainPanRight','Panorama chaîne droite',0,100,100,'% droite','percent'),
  bool('chainPanLinked','Panoramas liés',true),bool('chainInvertLeft','Inverser polarité gauche',false),
  bool('chainInvertRight','Inverser polarité droite',false),
];

const eq:ToneControl[]=[bool('eq.enabled','Égaliseur du bloc actif',true),bool('eq.pre','Égaliseur avant le modèle',false)];
const frequencies=[100,250,650,1600,3500,8000], qValues=[0.71,1,1,1,1.4,0.71];
for(let i=0;i<6;i++) {
  const types=i===0?['lowcut','lowshelf']:i===5?['highshelf','highcut']:['bell'];
  eq.push({key:`eq.${i}.type`,label:`Bande ${i+1} · type`,default:i===0?'lowshelf':i===5?'highshelf':'bell',options:types,wire:'direct'},
    number(`eq.${i}.freqHz`,`Bande ${i+1} · fréquence`,20,20000,frequencies[i],'Hz'),
    number(`eq.${i}.gainDb`,`Bande ${i+1} · gain`,-15,15,0,'dB'),
    number(`eq.${i}.q`,`Bande ${i+1} · Q`,0.1,10,qValues[i]));
}
const block:ToneControl[]=[number('inputGain','Gain d’entrée',-24,24,0,'dB','level48'),
  number('outputGain','Gain de sortie',-24,24,0,'dB','level48'),number('mix','Mélange traité',0,100,100,'%','percent'),...eq];
const nam:ToneControl[]=[...block,bool('normalize','Normalisation active',true),
  number('slimSize','Taille NAM',0,1,0,'0 : Lite · 1 : Full','direct',0.1)];

export function toneControls(equipmentId:string):ToneControl[] {
  if(equipmentId==='tone3000:master') return master;
  if(equipmentId==='tone3000:nam') return nam;
  if(equipmentId==='tone3000:ir') return block;
  throw new Error('Modèle natif TONE3000 inconnu.');
}

/** Static editing catalogue; import exposes only settings actually present and qualified in its source. */
export function tonePresetEquipment():Equipment[] {
  return [
    ['tone3000:master','Contrôles généraux','Contrôles TONE3000'],
    ['tone3000:nam','Capture NAM A2','Capture NAM'],
    ['tone3000:ir','Réponse impulsionnelle','IR'],
  ].map(([id,name,category])=>({id,name:`TONE3000 ${name}`,manufacturer:'TONE3000',category,targets:['tone3000'],
    description:'Contrôles natifs 0.0.12 du preset source. Modèles embarqués, ordre, routage et réglages non qualifiés conservés.',
    parameters:toneControls(id).map(({wire:_wire,...parameter})=>({...parameter}))}));
}

export function validateToneSetting(control:ToneControl,value:unknown):asserts value is Setting {
  if(typeof control.default==='boolean') {
    if(typeof value!=='boolean') throw new Error(`${control.label} : booléen attendu.`);
  } else if(control.options) {
    if(typeof value!=='string'||!control.options.includes(value)) throw new Error(`${control.label} : choix inconnu.`);
  } else if(typeof value!=='number'||!Number.isFinite(value)||value<(control.min??-Infinity)||value>(control.max??Infinity)) {
    throw new Error(`${control.label} : valeur hors plage.`);
  }
}

/** Unknown/out-of-range source values stay opaque instead of being replaced by defaults. */
export function toneSettingFromWire(control:ToneControl,raw:unknown):Setting|undefined {
  let value:unknown=raw;
  if(control.wire==='boolean') value=typeof raw==='boolean'?raw:raw===0?false:raw===1?true:undefined;
  else if(control.wire==='pitchWindow') value=typeof raw==='number'&&Number.isInteger(raw)?control.options?.[raw]:undefined;
  else if(typeof raw==='number') {
    if(control.wire==='level48') value=(raw-0.5)*48;
    else if(control.wire==='balance24') value=(raw-0.5)*24;
    else if(control.wire==='percent') value=raw*100;
    else if(control.wire==='crossover') value=32.5*Math.pow(16,raw);
    if(typeof value==='number') value=Number(value.toFixed(6));
  }
  try {validateToneSetting(control,value);return value;} catch {return undefined;}
}

export function toneSettingToWire(control:ToneControl,value:Setting):Setting {
  validateToneSetting(control,value);
  if(control.wire==='pitchWindow') return control.options!.indexOf(String(value));
  if(typeof value!=='number') return value;
  if(control.wire==='level48') return value/48+0.5;
  if(control.wire==='balance24') return value/24+0.5;
  if(control.wire==='percent') return value/100;
  if(control.wire==='crossover') return Math.log(value/32.5)/Math.log(16);
  return value;
}
