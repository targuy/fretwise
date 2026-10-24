/** Render labelled source sheets; each generated atlas must preserve this ordering. */
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
app.commandLine.appendSwitch('force-device-scale-factor','1');app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const jobs=JSON.parse(fs.readFileSync(path.join(root,'design/generic-illustrated/expansion/jobs.json'),'utf8'));
 const originals=JSON.parse(fs.readFileSync(path.join(root,'src/assets/headrush/manifest.json'),'utf8')).assets;
 const win=new BrowserWindow({show:false,useContentSize:true,width:1440,height:960,webPreferences:{contextIsolation:true}});
 for(const job of jobs){
  const dir=path.join(root,'design/generic-illustrated/expansion',job.id);fs.mkdirSync(dir,{recursive:true});
  const cells=job.keys.map((key,i)=>`<section><img src="data:image/webp;base64,${fs.readFileSync(path.join(root,'src/assets/headrush',originals[key].file)).toString('base64')}"><span>${i+1}. ${key.replaceAll('&','&amp;').replaceAll('<','&lt;')}</span></section>`).join('');
  const html=`<html><style>*{box-sizing:border-box}body{margin:0;background:#203149;color:white;font:12px Arial;display:grid;grid-template-columns:repeat(6,240px)}section{height:240px;text-align:center;padding:30px}img{width:180px;height:165px;object-fit:contain}span{display:block;margin:8px 0}</style>${cells}</html>`;
  const temp=path.join(root,'artifacts/batch-source.html');fs.writeFileSync(temp,html);await win.loadFile(temp);await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode()))');fs.writeFileSync(path.join(dir,'source.png'),(await win.webContents.capturePage()).toPNG());
 }
 console.log(JSON.stringify({sheets:jobs.length}));app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
