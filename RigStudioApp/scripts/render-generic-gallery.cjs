const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
app.commandLine.appendSwitch('force-device-scale-factor','1');app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'src/assets/generic-illustrated/manifest.json'),'utf8'));
  const seen=new Set();const unique=Object.entries(manifest.assets).filter(([,item])=>{if(seen.has(item.file))return false;seen.add(item.file);return true;});
  const win=new BrowserWindow({show:false,useContentSize:true,width:1168,height:1020,webPreferences:{contextIsolation:true,backgroundThrottling:false}});
  for(let start=0;start<unique.length;start+=30){
  const cells=unique.slice(start,start+30).map(([key,item])=>`<section><img src="data:image/png;base64,${fs.readFileSync(path.join(root,'src/assets/generic-illustrated',item.file)).toString('base64')}"><span>${key.split(':')[1]}</span></section>`).join('');
  const html=`<html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#1d2d43;color:#edf0f2;font:14px Arial}h1{font-size:22px;height:36px;margin:0}main{display:grid;grid-template-columns:repeat(6,180px);gap:8px}section{height:180px;text-align:center;background:#26384d;border-radius:12px}img{width:150px;height:150px;object-fit:contain}span{display:block;font-size:11px}</style><h1>RigStudio · Illustrations génériques</h1><main>${cells}</main></html>`;
  const name='generic-full-'+String(start/30+1).padStart(2,'0');const page=path.join(root,'artifacts',name+'.html');fs.writeFileSync(page,html);await win.loadFile(page);await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode()))');await win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await new Promise(resolve=>setTimeout(resolve,120));const output=path.join(root,'artifacts',name+'.png');fs.writeFileSync(output,(await win.webContents.capturePage()).toPNG());console.log(output);
  }app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
