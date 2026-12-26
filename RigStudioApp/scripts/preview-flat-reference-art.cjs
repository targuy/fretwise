const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const id = process.argv.find(value => /^batch-\d+$/.test(value)) || 'batch-01';
  const folder = path.join(root, 'design/generic-illustrated/flat-colors-v2', id);
  const win = new BrowserWindow({ show: false, useContentSize: true, width: 1536, height: 1024,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  fs.mkdirSync(path.join(root, 'artifacts/flat-style'), { recursive: true });
  const page = path.join(root, 'artifacts/flat-style', id + '.html');
  fs.writeFileSync(page, `<html><style>*{margin:0}body{background:#e9e4da}img{width:1536px;height:1024px;object-fit:fill}</style><img src="${pathToFileURL(path.join(folder, 'generated.png')).href}"></html>`);
  await win.loadFile(page);
  await win.webContents.executeJavaScript('Promise.all([...document.images].map(img=>img.decode()))');
  await win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  fs.mkdirSync(path.join(root, 'artifacts/flat-style'), { recursive: true });
  let screenshot;
  let painted = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    screenshot = await win.webContents.capturePage();
    const pixels = screenshot.toBitmap();
    let changed = 0;
    for (let p = 0; p < pixels.length; p += 16) {
      if (pixels[p] !== pixels[0] || pixels[p + 1] !== pixels[1] || pixels[p + 2] !== pixels[2]) changed++;
    }
    if (changed > 1000) { painted = true; break; }
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  if (!painted) throw Error('Compositor produced an empty preview');
  fs.writeFileSync(path.join(root, 'artifacts/flat-style', id + '.png'), screenshot.toPNG());
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
