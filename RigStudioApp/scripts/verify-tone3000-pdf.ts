/** Isolated print verification using the same renderer as the app, with synthetic resources only. */
import { app, BrowserWindow } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { rigHtml } from '../electron/pdf.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import type { Rig, ToneResource } from '../src/domain.js';

const directory=resolve('artifacts/tone3000-pdf-qa');
app.setPath('userData',join(directory,'isolated-electron-profile'));
const now='2026-10-23T12:00:00.000Z';
const rig:Rig={id:'print-test',revision:1,name:'Blues chaleureux',kind:'sound',tags:['blues','contrôle PDF'],
  description:'Son clair expressif, légère saturation à l’attaque. Exemple de contrôle sans fichier audio personnel.',
  notes:'Ajuster le niveau d’entrée à la guitare. Vérifier les modèles NAM A2 et l’équilibre du baffle à l’écoute.',
  createdAt:now,updatedAt:now,blocks:[
    {id:'amp',name:'Capture ampli blues',equipmentId:'nam-player',enabled:true,settings:{inputGain:-2,outputGain:-3},resourceId:'print-nam'},
    {id:'cab',name:'Baffle ouvert',equipmentId:'ir-loader',enabled:true,settings:{level:-4,lowCut:90,highCut:7500},resourceId:'print-ir'},
    {id:'echo',name:'Écho discret · référence musicale',equipmentId:'boss-dd3',enabled:true,settings:{time:320,feedback:2,effectLevel:1.5}},
  ]};
const resources:ToneResource[]=[
  {id:'print-nam',name:'NAM de démonstration',kind:'nam',url:'',description:'Référence synthétique de test',retrievedAt:now,metadata:{},bindings:[{target:'tone3000',fileName:'Blues-A2-Demo.nam',confirmed:true,notes:'Fichier synthétique pour contrôle documentaire uniquement.'}]},
  {id:'print-ir',name:'IR de démonstration',kind:'ir',url:'',description:'Référence synthétique de test',retrievedAt:now,metadata:{},bindings:[{target:'tone3000',fileName:'Open-Back-Demo.wav',confirmed:false,notes:'Installer votre propre IR avant de reproduire ce réglage.'}]},
];

void (async()=>{
  await mkdir(directory,{recursive:true});
  const html=rigHtml(rig,REFERENCE_CATALOG,resources,'tone3000');
  for(const required of ['Ce document ne s’importe pas dans le plugin','%APPDATA%\\TONE3000\\Presets',
    'Blues-A2-Demo.nam','Open-Back-Demo.wav','Your Presets','Gain entrée','Hz']) assert.ok(html.includes(required),required);
  await writeFile(join(directory,'proof.html'),html);
  await app.whenReady();
  const window=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  try {
    await window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    const bytes=await window.webContents.printToPDF({pageSize:'A4',printBackground:true,displayHeaderFooter:true,
      headerTemplate:'<span></span>',footerTemplate:'<div style="font-size:8px;text-align:center;width:100%">RigStudio · <span class="pageNumber"></span> / <span class="totalPages"></span></div>'});
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
    await writeFile(join(directory,'proof.pdf'),bytes);
    console.log(JSON.stringify({pdf:join(directory,'proof.pdf'),bytes:bytes.length,syntheticData:true,userDatabaseOpened:false}));
  } finally {window.destroy();app.quit();}
})().catch(error=>{console.error(error);app.exit(1);});
