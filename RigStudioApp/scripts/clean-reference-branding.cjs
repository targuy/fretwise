/** Reproducible atlas assembly/packaging for reviewed AI logo-removal edits. */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const base = path.join(root, 'design/generic-illustrated/branding-cleanup');
const destination = path.join(root, 'src/assets/generic-illustrated');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const manifestPath = path.join(destination, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const keys = JSON.parse(fs.readFileSync(path.join(base, 'keys.json'), 'utf8'));
  const jobs = [];
  const seen = new Set();
  for (const key of keys) {
    const item = manifest.assets[key];
    if (!item) throw Error(`Unknown key ${key}`);
    if (!seen.has(item.sourceFile)) { seen.add(item.sourceFile); jobs.push({ key, ...item }); }
  }
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
  await win.loadURL('data:text/html,<html></html>');
  const replaced = [];
  const boundaries = [0, 24, 48, 71, jobs.length];
  for (let batch = 0; batch < boundaries.length - 1; batch++) {
    const cells = jobs.slice(boundaries[batch], boundaries[batch + 1]);
    const id = `batch-${String(batch + 1).padStart(2, '0')}`;
    const only = process.argv.find(value => value.startsWith('--only='))?.slice(7);
    if (only && only !== id) continue;
    const folder = path.join(base, id); fs.mkdirSync(folder, { recursive: true });
    if (!process.argv.includes('--package')) {
      if (fs.existsSync(path.join(folder, 'source.png')) && fs.existsSync(path.join(folder, 'cells.json'))) continue;
      const images = cells.map(item => fs.readFileSync(path.join(destination, item.file)).toString('base64'));
      const png = await win.webContents.executeJavaScript(`(async()=>{
        const c=document.createElement('canvas');c.width=1536;c.height=1024;const ctx=c.getContext('2d');
        const images=${JSON.stringify(images)};
        for(let i=0;i<images.length;i++){const img=new Image();img.src='data:image/png;base64,'+images[i];await img.decode();ctx.drawImage(img,(i%6)*256,Math.floor(i/6)*256,256,256);}
        return c.toDataURL('image/png').split(',')[1];
      })()`);
      fs.writeFileSync(path.join(folder, 'source.png'), Buffer.from(png, 'base64'));
      fs.writeFileSync(path.join(folder, 'cells.json'), JSON.stringify(cells, null, 2) + '\n');
    } else {
      const oldCells = JSON.parse(fs.readFileSync(path.join(folder, 'cells.json'), 'utf8'));
      replaced.push(...oldCells);
      const png = fs.readFileSync(path.join(folder, 'generated.png'));
      const result = await win.webContents.executeJavaScript(`(async()=>{
        const img=new Image();img.src='data:image/png;base64,${png.toString('base64')}';await img.decode();
        const result=[];const w=img.naturalWidth/6,h=img.naturalHeight/4;
        for(let i=0;i<${oldCells.length};i++){const c=document.createElement('canvas');c.width=256;c.height=256;const ctx=c.getContext('2d');ctx.drawImage(img,(i%6)*w,Math.floor(i/6)*h,w,h,0,0,256,256);result.push(c.toDataURL('image/png').split(',')[1]);}return result;
      })()`);
      result.forEach((encoded, index) => {
        const bytes = Buffer.from(encoded, 'base64'), sha256 = hash(bytes), file = sha256.slice(0, 24) + '.png';
        fs.writeFileSync(path.join(destination, file), bytes);
        for (const item of Object.values(manifest.assets)) if (item.sourceFile === oldCells[index].sourceFile) {
          Object.assign(item, { file, sha256, brandingCleanup: id, brandingCleanupSha256: hash(png) });
        }
      });
    }
  }
  if (process.argv.includes('--package')) {
    const note = ' HeadRush logos removed from reviewed musical-reference illustrations by AI editing; native images unchanged.';
    if (!manifest.processing.includes(note)) manifest.processing += note;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    const retained = new Set(Object.values(manifest.assets).map(item => item.file));
    for (const old of replaced) {
      if (retained.has(old.file) || !/^[a-f0-9]{24}\.png$/.test(old.file)) continue;
      const file = path.resolve(destination, old.file);
      if (path.dirname(file) !== path.resolve(destination)) throw Error('Unsafe asset destination');
      if (fs.existsSync(file) && hash(fs.readFileSync(file)) === old.sha256) fs.unlinkSync(file);
    }
  }
  console.log(JSON.stringify({ uniqueIllustrations: jobs.length, batches: Math.ceil(jobs.length / 24) }));
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
