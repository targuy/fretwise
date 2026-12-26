const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');app.commandLine.appendSwitch('force-device-scale-factor','1');app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const old=JSON.parse(fs.readFileSync(path.join(root,'src/assets/headrush/manifest.json'),'utf8')).assets;
 const fresh=JSON.parse(fs.readFileSync(path.join(root,'src/assets/generic-illustrated/manifest.json'),'utf8')).assets;
 const jobs=JSON.parse(fs.readFileSync(path.join(root,'design/generic-illustrated/expansion/jobs.json'),'utf8'));
 const out=path.join(root,'artifacts/icon-expansion-review');fs.mkdirSync(out,{recursive:true});
 const win=new BrowserWindow({show:false,useContentSize:true,width:1440,height:1040,webPreferences:{contextIsolation:true}});
 for(const job of jobs){
  const cells=job.keys.map((key,i)=>{const img=(dir,item)=>`<img src="${pathToFileURL(path.join(root,'src/assets',dir,item.file)).href}">`;return `<section><header>${i+1}. ${key.replaceAll('&','&amp;').replaceAll('<','&lt;')}</header><div>${img('headrush',old[key])}${img('generic-illustrated',fresh[key])}</div><footer>Original · Illustration</footer></section>`;}).join('');
  const html=`<html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#1b2637;color:white;font:12px Arial}h1{height:40px;margin:0;padding:10px;font-size:18px}main{display:grid;grid-template-columns:repeat(6,240px)}section{height:250px;padding:10px;border:1px solid #435067}header{height:45px;text-align:center}section div{display:flex;align-items:center;height:165px}img{width:110px;height:155px;object-fit:contain}footer{text-align:center;padding:8px;color:#b5c6d7}</style><h1>${job.id} — comparaison des fichiers livrés</h1><main>${cells}</main></html>`;
  const page=path.join(out,'review.html');fs.writeFileSync(page,html);await win.loadFile(page);await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode()))');fs.writeFileSync(path.join(out,job.id+'.png'),(await win.webContents.capturePage()).toPNG());
 }console.log(out);app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
