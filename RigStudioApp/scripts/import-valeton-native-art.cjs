/** Copy exact transparent Suite originals. No image generation, repainting or color-key filter. */
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'src/assets/valeton-models');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceArgument = process.argv.find(value => value.startsWith('--source='));
if (!sourceArgument) throw Error('Provide --source=<Valeton Suite/assets/image/effect directory>');
const sourceRoot = path.resolve(sourceArgument.slice('--source='.length));
const sourceNames = { 'AMP:Mess2C+ 3': 'Mess 2C+ 3' };

app.whenReady().then(() => {
  const manifestPath = path.join(output, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const candidates = new Map();
  for (const folder of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    for (const file of fs.readdirSync(path.join(sourceRoot, folder.name))) {
      if (!file.toLowerCase().endsWith('.png')) continue;
      const key = `${folder.name}:${decodeURIComponent(file.slice(0, -4))}`.toLowerCase();
      if (candidates.has(key)) throw Error('Ambiguous source artwork: ' + key);
      candidates.set(key, path.join(folder.name, file));
    }
  }
  const plan = [];
  for (const [key, item] of Object.entries(manifest.assets)) {
    if (item.kind !== 'native-model') continue;
    const sourceModelName = sourceNames[key] ?? item.modelName;
    const sourceFile = candidates.get(`${item.module}:${sourceModelName}`.toLowerCase());
    if (!sourceFile) throw Error('Missing exact native artwork: ' + key);
    const bytes = fs.readFileSync(path.join(sourceRoot, sourceFile));
    const image = nativeImage.createFromBuffer(bytes);
    const { width, height } = image.getSize();
    const pixels = image.toBitmap();
    let clear = 0, visible = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] === 0) clear++;
      if (pixels[index] > 128) visible++;
    }
    const corners = [0, width - 1, (height - 1) * width, height * width - 1]
      .map(index => pixels[index * 4 + 3]);
    if (bytes[25] !== 6 || clear < width * height * 0.1 || !visible || corners.some(alpha => alpha !== 0)) {
      throw Error('Native source is not a transparent cutout: ' + key);
    }
    const destination = path.resolve(output, item.file);
    if (path.dirname(destination) !== output) throw Error('Invalid output asset path');
    const screenshotOrigin = item.screenshotOrigin ?? {
      sourceFile: item.sourceFile, sourceSha256: item.sourceSha256,
      crop: item.crop, cropSha256: item.sha256, width: item.width, height: item.height,
    };
    plan.push({ key, destination, bytes, item: {
      file: item.file, label: item.label, modelName: item.modelName, module: item.module, kind: item.kind,
      sourceKind: 'valeton-suite-native-png', sourceFile: sourceFile.replaceAll('\\', '/'),
      sourceSha256: sha(bytes), sha256: sha(bytes), width, height,
      processing: 'Original PNG copied byte-for-byte with its existing alpha channel.',
      transparentPixels: clear, visiblePixels: visible, cornerAlpha: corners, screenshotOrigin,
    } });
  }
  if (process.argv.includes('--check')) {
    for (const entry of plan) {
      if (sha(fs.readFileSync(entry.destination)) !== entry.item.sourceSha256) {
        throw Error('Bundled source differs from Suite original: ' + entry.key);
      }
    }
  } else {
    // All source identities and transparency were validated before any replacement.
    for (const entry of plan) {
      fs.writeFileSync(entry.destination, entry.bytes);
      manifest.assets[entry.key] = entry.item;
    }
    manifest.provenance = 'Native models: original transparent Valeton Suite PNGs copied unchanged. Historical unused user-IR screenshot crops retained as evidence, never assigned as native model artwork.';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  const proof = { success: true, operation: process.argv.includes('--check') ? 'verify' : 'import',
    nativeModels: plan.length, exactOriginalBytes: true, transparentCorners: true,
    historicalUserIrCropsUnchanged: Object.values(manifest.assets).filter(item => item.kind !== 'native-model').length };
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/valeton-transparency-proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify(proof));
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
