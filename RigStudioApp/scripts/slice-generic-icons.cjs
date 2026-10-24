/** Package the generated icon sheet into separate transparent UI assets; no style filter. */
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const hash=value=>createHash('sha256').update(value).digest('hex');
app.commandLine.appendSwitch('force-device-scale-factor','1');
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
  const source=JSON.parse(fs.readFileSync(path.join(root,'src/assets/headrush/manifest.json'),'utf8'));
  const spec=JSON.parse(fs.readFileSync(path.join(root,'design/generic-illustrated/crops.json'),'utf8'));
  const atlas=fs.readFileSync(path.join(root,'design/generic-illustrated/atlas.png'));
  const destination=path.join(root,'src/assets/generic-illustrated');fs.mkdirSync(destination,{recursive:true});
  const manifestPath=path.join(destination,'manifest.json');
  const previous=fs.existsSync(manifestPath)?JSON.parse(fs.readFileSync(manifestPath,'utf8')).assets:{};
  const window=new BrowserWindow({show:false,webPreferences:{contextIsolation:true}});
  await window.loadURL('data:text/html,<html></html>');
  const pictures=await window.webContents.executeJavaScript(`(async()=>{
    const img=new Image();img.src='data:image/png;base64,${atlas.toString('base64')}';await img.decode();
    const spec=${JSON.stringify(spec)};const results=[];
    for(const item of spec){
      const [x,y,w,h]=item.rect;const crop=document.createElement('canvas');crop.width=w;crop.height=h;
      const ctx=crop.getContext('2d');ctx.drawImage(img,x,y,w,h,0,0,w,h);
      const pixels=ctx.getImageData(0,0,w,h).data;let left=w,top=h,right=0,bottom=0;
      for(let py=0;py<h;py++)for(let px=0;px<w;px++)if(pixels[(py*w+px)*4+3]>128){left=Math.min(left,px);right=Math.max(right,px);top=Math.min(top,py);bottom=Math.max(bottom,py);}
      if(right<=left||bottom<=top)throw Error('Empty sprite '+item.key);
      left=Math.max(0,left-3);top=Math.max(0,top-3);right=Math.min(w-1,right+3);bottom=Math.min(h-1,bottom+3);
      const cw=right-left+1,ch=bottom-top+1,scale=Math.min(220/cw,220/ch);
      const out=document.createElement('canvas');out.width=256;out.height=256;const target=out.getContext('2d');target.imageSmoothingQuality='high';
      target.drawImage(crop,left,top,cw,ch,(256-cw*scale)/2,(256-ch*scale)/2,cw*scale,ch*scale);
      results.push({key:item.key,png:out.toDataURL('image/png').split(',')[1]});
    }return results;
  })()`);
  const assets={...previous};
  for(const picture of pictures){const bytes=Buffer.from(picture.png,'base64');const sha256=hash(bytes),file=sha256.slice(0,24)+'.png';fs.writeFileSync(path.join(destination,file),bytes);const original=source.assets[picture.key];const item={file,sha256,width:256,height:256,sourceFile:original.file,sourceSha256:original.sha256};for(const [key,entry]of Object.entries(source.assets))if(entry.file===original.file)assets[key]=item;}
  fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify({schema:1,style:'valeton-inspired-v1',atlasSha256:hash(atlas),processing:'AI-redrawn from original HeadRush subjects using user-provided Valeton style references. Individual transparent crops, centered and resized only. Native artwork unchanged.',assets},null,2)+'\n');
  const retained=new Set(Object.values(assets).map(item=>item.file));
  for(const item of Object.values(previous))if(/^[a-f0-9]{24}\.png$/.test(item.file)&&!retained.has(item.file)){
    const owned=path.join(destination,item.file);if(fs.existsSync(owned)&&hash(fs.readFileSync(owned))===item.sha256)fs.unlinkSync(owned);
  }
  console.log(JSON.stringify({icons:pictures.length,destination}));app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
