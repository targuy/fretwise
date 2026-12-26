/** Crop reviewed generated atlases; preserve all source identities and shared artwork aliases. */
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),base=path.join(root,'design/generic-illustrated/expansion');
const destination=path.join(root,'src/assets/generic-illustrated'),digest=bytes=>createHash('sha256').update(bytes).digest('hex');
app.commandLine.appendSwitch('force-device-scale-factor','1');app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const originals=JSON.parse(fs.readFileSync(path.join(root,'src/assets/headrush/manifest.json'),'utf8')).assets;
 const prior=JSON.parse(fs.readFileSync(path.join(destination,'manifest.json'),'utf8'));
 const bySource=new Map(Object.values(prior.assets).map(item=>[item.sourceFile,item]));
 const jobs=JSON.parse(fs.readFileSync(path.join(base,'jobs.json'),'utf8')),reports=[],written=[];
 const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true}});await win.loadURL('data:text/html,<html></html>');
 for(const job of jobs){
  const png=fs.readFileSync(path.join(base,job.id,'generated.png'));
  const result=await win.webContents.executeJavaScript(`(async()=>{
   const image=new Image();image.src='data:image/png;base64,${png.toString('base64')}';await image.decode();
   const W=image.naturalWidth,H=image.naturalHeight,canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;
   const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const pixels=ctx.getImageData(0,0,W,H).data;
   const alpha=(x,y)=>pixels[(y*W+x)*4+3];
   // Pick an empty gutter near each ideal grid line; no subject pixels are erased.
   function split(expected,radius,start,end,vertical){let best=expected,score=Infinity;for(let p=Math.max(1,Math.floor(expected-radius));p<=Math.ceil(expected+radius);p++){
    let occupied=0;for(let q=start;q<end;q++)if((vertical?alpha(p,q):alpha(q,p))>32)occupied++;
    const value=occupied*10000+Math.abs(p-expected);if(value<score){score=value;best=p;}
   }return best;}
   const ys=[0,...[1,2,3].map(i=>split(H*i/4,H/4*.18,0,W,false)),H];
   const result=[];for(let i=0;i<${job.keys.length};i++){
    const row=Math.floor(i/6),col=i%6,topRow=ys[row],bottomRow=ys[row+1];
    const xs=[0,...[1,2,3,4,5].map(n=>split(W*n/6,W/6*.22,topRow,bottomRow,true)),W];
    let left=xs[col+1],right=xs[col],top=bottomRow,bottom=topRow;
    for(let y=topRow;y<bottomRow;y++)for(let x=xs[col];x<xs[col+1];x++)if(alpha(x,y)>32){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
    if(right<=left||bottom<=top)throw Error('Empty atlas cell '+i);
    const touchesGutter=left<=xs[col]||right>=xs[col+1]-1||top<=topRow||bottom>=bottomRow-1;
    const x=Math.max(xs[col],left-2),y=Math.max(topRow,top-2),w=Math.min(xs[col+1]-1,right+2)-x+1,h=Math.min(bottomRow-1,bottom+2)-y+1;
    const out=document.createElement('canvas');out.width=256;out.height=256;const target=out.getContext('2d'),scale=Math.min(220/w,220/h);target.imageSmoothingQuality='high';target.drawImage(image,x,y,w,h,(256-w*scale)/2,(256-h*scale)/2,w*scale,h*scale);
    const output=target.getImageData(0,0,256,256).data;let clear=0,opaque=0;for(let n=3;n<output.length;n+=4){if(output[n]===0)clear++;if(output[n]>128)opaque++;}
    result.push({png:out.toDataURL('image/png').split(',')[1],crop:[x,y,w,h],touchesGutter,transparentRatio:clear/65536,visibleRatio:opaque/65536});
   }return result;
  })()`);
  const review=[];
  result.forEach((item,i)=>{const key=job.keys[i],source=originals[key],bytes=Buffer.from(item.png,'base64'),sha256=digest(bytes),file=sha256.slice(0,24)+'.png';fs.writeFileSync(path.join(destination,file),bytes);written.push({file,sha256});bySource.set(source.file,{file,sha256,width:256,height:256,sourceFile:source.file,sourceSha256:source.sha256,atlas:job.id,atlasSha256:digest(png),crop:item.crop});review.push({key,crop:item.crop,touchesGutter:item.touchesGutter,transparentRatio:item.transparentRatio,visibleRatio:item.visibleRatio});});
  reports.push({batch:job.id,icons:review});
 }
 const corrections=path.join(base,'corrections');
 if(fs.existsSync(corrections))for(const directory of fs.readdirSync(corrections)){
  const folder=path.join(corrections,directory);if(!fs.statSync(folder).isDirectory()||!fs.existsSync(path.join(folder,'key.json')))continue;
  const {key}=JSON.parse(fs.readFileSync(path.join(folder,'key.json'),'utf8')),source=originals[key];if(!source)throw Error('Unknown corrected identity');
  const png=fs.readFileSync(path.join(folder,'generated.png'));
  const item=await win.webContents.executeJavaScript(`(async()=>{
   const img=new Image();img.src='data:image/png;base64,${png.toString('base64')}';await img.decode();const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);const data=ctx.getImageData(0,0,c.width,c.height).data;let l=c.width,t=c.height,r=0,b=0;
   for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(data[(y*c.width+x)*4+3]>32){l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);}
   if(r<=l||b<=t)throw Error('Empty correction');const w=r-l+1,h=b-t+1,s=Math.min(220/w,220/h);const out=document.createElement('canvas');out.width=256;out.height=256;const target=out.getContext('2d');target.imageSmoothingQuality='high';target.drawImage(c,l,t,w,h,(256-w*s)/2,(256-h*s)/2,w*s,h*s);return{png:out.toDataURL('image/png').split(',')[1],crop:[l,t,w,h]};
  })()`);
  const bytes=Buffer.from(item.png,'base64'),sha256=digest(bytes),file=sha256.slice(0,24)+'.png';fs.writeFileSync(path.join(destination,file),bytes);bySource.set(source.file,{file,sha256,width:256,height:256,sourceFile:source.file,sourceSha256:source.sha256,atlas:'corrections/'+directory,atlasSha256:digest(png),crop:item.crop});reports.push({batch:'corrections/'+directory,icons:[{key,crop:item.crop}]});
 }
 const assets={};for(const[key,source]of Object.entries(originals)){const item=bySource.get(source.file);if(!item)throw Error('Missing source '+key);assets[key]=item;}
 const manifest={schema:1,style:'valeton-inspired-v1',processing:'All unique HeadRush subjects AI-redrawn in Valeton-inspired style; transparent individual crops only, no style filter. Exact source aliases share an illustration. Native artwork unchanged.',assets};
 fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 fs.writeFileSync(path.join(base,'crop-report.json'),JSON.stringify(reports,null,2)+'\n');
 const retained=new Set(Object.values(assets).map(item=>item.file));for(const item of [...Object.values(prior.assets),...written])if(/^[a-f0-9]{24}\.png$/.test(item.file)&&!retained.has(item.file)){const file=path.join(destination,item.file);if(fs.existsSync(file)&&digest(fs.readFileSync(file))===item.sha256)fs.unlinkSync(file);}
 console.log(JSON.stringify({keys:Object.keys(assets).length,unique:retained.size,generated:reports.reduce((n,r)=>n+r.icons.length,0),gutterWarnings:reports.flatMap(r=>r.icons.filter(i=>i.touchesGutter).map(i=>({batch:r.batch,key:i.key}))) }));app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
