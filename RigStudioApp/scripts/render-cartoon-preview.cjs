/** Render original HeadRush and illustrated generic assets in Electron, offline. */
const {app,BrowserWindow}=require('electron');
const {readFileSync,mkdirSync,writeFileSync}=require('node:fs');
const {join,resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const root=resolve(__dirname,'..');
const source=JSON.parse(readFileSync(join(root,'src/assets/headrush/manifest.json'),'utf8'));
const target=JSON.parse(readFileSync(join(root,'src/assets/generic-illustrated/manifest.json'),'utf8'));
const keys=['block:Tri Fuzz','block:Round Fuzz','block:G EQ','amp:82 Lead 800 100W','amp:67 Black Duo','cab:4x12 Green 25W'];
const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const cells=keys.map(key=>{
  if(!target.assets[key])throw Error('Missing preview key: '+key);
  const image=(type,manifest)=>`<figure><img src="${pathToFileURL(join(root,`src/assets/${type}`,manifest.assets[key].file)).href}"><figcaption>${type==='headrush'?'Original HeadRush':'Illustration générique'}</figcaption></figure>`;
  return `<section><h2>${escape(key.split(':')[1])}</h2><div>${image('headrush',source)}${image('generic-illustrated',target)}</div></section>`;
}).join('');
const html=`<!doctype html><html><head><meta charset="UTF-8"><style>
body{margin:0;padding:28px;background:#171c1d;color:#f4e4c9;font:14px system-ui}h1{font-size:24px;margin:0 0 22px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}section{background:#232a29;border:1px solid #444c44;border-radius:12px;padding:14px}h2{font-size:15px;margin:0 0 12px}section>div{display:flex;gap:8px}figure{margin:0;width:50%;text-align:center}img{width:100%;height:200px;object-fit:contain}figcaption{font-size:11px;color:#b9beaa;margin-top:10px}
</style></head><body><h1>RigStudio · Illustrations génériques</h1><main>${cells}</main></body></html>`;
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
  const directory=join(root,'artifacts');mkdirSync(directory,{recursive:true});
  const page=join(directory,'cartoon-preview.html');writeFileSync(page,html);
  const window=new BrowserWindow({width:1100,height:750,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
  await window.loadFile(page);
  const result=await window.webContents.executeJavaScript(`Promise.all([...document.images].map(img=>img.decode())).then(()=>document.images.length)`);
  if(result!==12)throw Error('Missing images');
  await new Promise(resolve=>setTimeout(resolve,250));
  const output=join(directory,'cartoon-preview.png');writeFileSync(output,(await window.webContents.capturePage()).toPNG());
  console.log(JSON.stringify({ok:true,images:result,path:output}));app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
