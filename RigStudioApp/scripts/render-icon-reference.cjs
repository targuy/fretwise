/** Offline contact sheet of original artwork for the generic icon redesign. */
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'src/assets/headrush/manifest.json'),'utf8'));
const source=fs.readFileSync(path.join(root,'src/generic-art.ts'),'utf8').split('const CATEGORY_ART_KEYS')[0];
const keys=[...source.matchAll(/: '(block:[^']+|amp:[^']+|cab:[^']+)'/g)].map(match=>match[1]);
keys.push('block:Eleven Reverb','block:Amp','block:Cab');
if(keys.length!==30)throw Error('Expected 30 icons');
const cells=keys.map((key,index)=>{const item=manifest.assets[key];return `<div><img src="data:image/webp;base64,${fs.readFileSync(path.join(root,'src/assets/headrush',item.file)).toString('base64')}"><span>${index+1}. ${key.split(':')[1]}</span></div>`;}).join('');
const html=`<html><style>*{box-sizing:border-box}body{margin:0;background:#203149;color:white;font:16px Arial;display:grid;grid-template-columns:repeat(6,240px)}div{height:240px;text-align:center;padding:16px}img{width:200px;height:180px;object-fit:contain}span{display:block;margin:8px 0}</style>${cells}</html>`;
app.commandLine.appendSwitch('force-device-scale-factor','1');app.disableHardwareAcceleration();
app.whenReady().then(async()=>{const out=path.join(root,'artifacts');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'icon-reference-keys.json'),JSON.stringify(keys,null,2));const win=new BrowserWindow({show:false,useContentSize:true,width:1440,height:1200,webPreferences:{contextIsolation:true}});await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode()))');fs.writeFileSync(path.join(out,'headrush-icon-reference.png'),(await win.webContents.capturePage()).toPNG());app.quit();}).catch(e=>{console.error(e);app.exit(1)});

