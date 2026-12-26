/** Assemble source atlases or crop reviewed AI redraws; never apply a style filter. */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const base = path.join(root, 'design/generic-illustrated/flat-colors-v2');
const destination = path.join(root, 'src/assets/generic-illustrated');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const legacyKeys = ['block:Gate', 'block:Gray Comp', 'block:Budda Comp', 'block:Black Wah',
  'block:Green JRC-OD', 'block:B2 Drive', 'block:K Drive', 'block:Black Op', 'block:D1 Dist',
  'block:Tri Fuzz', 'block:Round Fuzz', 'block:Orange Phaser', 'block:Chorus', 'block:C2 Chorus',
  'block:Tremolo', 'block:M104 Analog Delay', 'block:Dyn Delay', 'block:Shimmer', 'block:G EQ',
  'amp:67 Black Duo', 'amp:66 AC Hi Boost', 'amp:82 Lead 800 100W', 'amp:89 SL-100 Drive',
  'amp:92 Treadplate Modern', 'cab:4x12 Green 25W', 'block:Neural Amp Modeler', 'block:IR'];
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const manifestPath = path.join(destination, 'manifest.json');
  const previous = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  fs.mkdirSync(base, { recursive: true });
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL('data:text/html,<html></html>');
  if (!process.argv.includes('--package')) {
    const jobsPath = path.join(base, 'jobs.json');
    if (fs.existsSync(jobsPath)) throw Error('Sources already frozen; do not replace the audit baseline.');
    const seen = new Set();
    const subjects = [...legacyKeys, ...Object.keys(previous.assets)].flatMap(key => {
      const item = previous.assets[key];
      if (!item || seen.has(item.sourceFile)) return [];
      seen.add(item.sourceFile);
      return [{ key, ...item }];
    });
    if (subjects.length !== 267) throw Error('Unexpected subject count');
    const jobs = [];
    for (let start = 0; start < subjects.length; start += 24) {
      const id = `batch-${String(jobs.length + 1).padStart(2, '0')}`;
      const cells = subjects.slice(start, start + 24);
      const folder = path.join(base, id); fs.mkdirSync(folder, { recursive: true });
      const pictures = cells.map(item => fs.readFileSync(path.join(destination, item.file)).toString('base64'));
      const png = await win.webContents.executeJavaScript(`(async()=>{
        const c=document.createElement('canvas');c.width=1536;c.height=1024;const ctx=c.getContext('2d');
        const pictures=${JSON.stringify(pictures)};
        for(let i=0;i<pictures.length;i++){const img=new Image();img.src='data:image/png;base64,'+pictures[i];await img.decode();ctx.drawImage(img,(i%6)*256,Math.floor(i/6)*256,256,256);}
        return c.toDataURL('image/png').split(',')[1];
      })()`);
      fs.writeFileSync(path.join(folder, 'source.png'), Buffer.from(png, 'base64'));
      fs.writeFileSync(path.join(folder, 'cells.json'), JSON.stringify(cells, null, 2) + '\n');
      jobs.push({ id, keys: cells.map(item => item.key), count: cells.length });
    }
    fs.writeFileSync(jobsPath, JSON.stringify(jobs, null, 2) + '\n');
    fs.writeFileSync(path.join(base, 'baseline-manifest.json'), JSON.stringify(previous, null, 2) + '\n');
    console.log(JSON.stringify({ batches: jobs.length, subjects: subjects.length }));
  } else {
    const jobs = JSON.parse(fs.readFileSync(path.join(base, 'jobs.json'), 'utf8'));
    const baseline = JSON.parse(fs.readFileSync(path.join(base, 'baseline-manifest.json'), 'utf8'));
    const assets = structuredClone(baseline.assets), reports = [];
    for (const job of jobs) {
      const folder = path.join(base, job.id);
      const png = fs.readFileSync(path.join(folder, 'generated.png'));
      const cells = JSON.parse(fs.readFileSync(path.join(folder, 'cells.json'), 'utf8'));
      const overridesPath = path.join(folder, 'crop-regions.json');
      const regions = fs.existsSync(overridesPath) ? JSON.parse(fs.readFileSync(overridesPath, 'utf8')) : null;
      const result = await win.webContents.executeJavaScript(`(async()=>{
        const img=new Image();img.src='data:image/png;base64,${png.toString('base64')}';await img.decode();
        const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
        const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);const w=canvas.width/6,h=canvas.height/4;
        const all=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const alpha=(x,y)=>all[(y*canvas.width+x)*4+3];const result=[];
        function split(expected,radius,start,end,vertical){let best=Math.round(expected),score=Infinity;
          for(let p=Math.max(1,Math.floor(expected-radius));p<=Math.min((vertical?canvas.width:canvas.height)-2,Math.ceil(expected+radius));p++){
            let occupied=0;for(let q=start;q<end;q++)if((vertical?alpha(p,q):alpha(q,p))>32)occupied++;
            const value=occupied*10000+Math.abs(p-expected);if(value<score){score=value;best=p;}
          }return best;
        }
        const regions=${JSON.stringify(regions)};
        const ys=[0,...[1,2,3].map(i=>split(h*i,h*.22,0,canvas.width,false)),canvas.height];
        for(let i=0;i<${cells.length};i++){
          const row=Math.floor(i/6),col=i%6;
          const xs=[0,...[1,2,3,4,5].map(i=>split(w*i,w*.22,ys[row],ys[row+1],true)),canvas.width];
          const box=regions?.[i];
          const x0=box?box[0]:xs[col],y0=box?box[1]:ys[row],x1=box?box[0]+box[2]:xs[col+1],y1=box?box[1]+box[3]:ys[row+1];
          let l=x1,t=y1,r=x0,b=y0;
          for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(alpha(x,y)>32){l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);}
          if(r<=l||b<=t)throw Error('Empty cell '+i);
          const occupied=(x,y)=>x>=0&&x<canvas.width&&y>=0&&y<canvas.height&&alpha(x,y)>32;
          let clipped=false;
          if(l===x0)for(let y=t;y<=b;y++)if(occupied(x0-1,y)&&occupied(x0,y))clipped=true;
          if(r===x1-1)for(let y=t;y<=b;y++)if(occupied(x1-1,y)&&occupied(x1,y))clipped=true;
          if(t===y0)for(let x=l;x<=r;x++)if(occupied(x,y0-1)&&occupied(x,y0))clipped=true;
          if(b===y1-1)for(let x=l;x<=r;x++)if(occupied(x,y1-1)&&occupied(x,y1))clipped=true;
          if(clipped)throw Error('Subject clipped at cell boundary ${job.id} '+i+' box='+[x0,y0,x1,y1]+' content='+[l,t,r,b]);
          const cw=r-l+1,ch=b-t+1,scale=Math.min(220/cw,220/ch);
          const out=document.createElement('canvas');out.width=256;out.height=256;const target=out.getContext('2d');target.imageSmoothingQuality='high';
          target.drawImage(canvas,l,t,cw,ch,(256-cw*scale)/2,(256-ch*scale)/2,cw*scale,ch*scale);
          const data=target.getImageData(0,0,256,256).data;let clear=0,visible=0;
          for(let p=3;p<data.length;p+=4){if(data[p]===0)clear++;if(data[p]>128)visible++;}
          result.push({png:out.toDataURL('image/png').split(',')[1],crop:[l,t,cw,ch],transparentRatio:clear/65536,visibleRatio:visible/65536});
        }return result;
      })()`);
      result.forEach((item, index) => {
        if (item.transparentRatio < 0.2 || item.visibleRatio < 0.03) throw Error('Invalid transparency/empty icon');
        const bytes = Buffer.from(item.png, 'base64'), sha256 = digest(bytes), file = sha256.slice(0, 24) + '.png';
        fs.writeFileSync(path.join(destination, file), bytes);
        for (const entry of Object.values(assets)) if (entry.sourceFile === cells[index].sourceFile) {
          Object.assign(entry, { file, sha256, flatBatch: job.id, flatAtlasSha256: digest(png), flatCrop: item.crop });
        }
      });
      reports.push({ batch: job.id, icons: result.map(({ png, ...item }, i) => ({ key: cells[i].key, ...item })) });
    }
    const manifest = { ...baseline, style: 'reference-flat-v2',
      processing: 'All 267 unique subjects AI-redrawn with opaque flat colors, uniform dark outlines, simple controls and no photographic texture, gradients or realistic shading. Transparent crops/resizing only. Native artwork unchanged.', assets };
    if (new Set(Object.values(assets).map(item => item.file)).size !== 267) throw Error('Distinct subjects collapsed');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(path.join(base, 'crop-report.json'), JSON.stringify(reports, null, 2) + '\n');
    const retained = new Set(Object.values(assets).map(item => item.file));
    for (const old of Object.values(baseline.assets)) {
      if (retained.has(old.file) || !/^[a-f0-9]{24}\.png$/.test(old.file)) continue;
      const file = path.resolve(destination, old.file);
      if (path.dirname(file) !== path.resolve(destination)) throw Error('Unsafe asset path');
      if (fs.existsSync(file) && digest(fs.readFileSync(file)) === old.sha256) fs.unlinkSync(file);
    }
    console.log(JSON.stringify({ packaged: retained.size, keys: Object.keys(assets).length, batches: jobs.length }));
  }
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
