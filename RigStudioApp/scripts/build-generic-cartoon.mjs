/** Duplicate the bundled artwork through a deterministic cartoon SVG filter.
 * Original bytes remain embedded and unchanged; every output is self-contained.
 * Run with Pixi. No network, image-generation service or new dependency required.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const source = fileURLToPath(new URL('../src/assets/headrush/', import.meta.url));
const destination = fileURLToPath(new URL('../src/assets/generic-cartoon/', import.meta.url));
const original = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');

/** Read WebP dimensions directly: VP8X, lossless VP8L and lossy VP8 headers. */
function dimensions(data) {
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') throw Error('Invalid WebP');
  for (let offset = 12; offset + 8 <= data.length;) {
    const chunk = data.toString('ascii', offset, offset + 4), size = data.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > data.length) throw Error('Truncated WebP');
    if (chunk === 'VP8X') return [1 + data.readUIntLE(start + 4, 3), 1 + data.readUIntLE(start + 7, 3)];
    if (chunk === 'VP8L') {
      const bits = data.readUInt32LE(start + 1);
      return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
    }
    if (chunk === 'VP8 ') return [data.readUInt16LE(start + 6) & 0x3fff, data.readUInt16LE(start + 8) & 0x3fff];
    offset = start + size + (size % 2);
  }
  throw Error('WebP dimensions missing');
}

/** Graphic palette only; never used for model selection or tonal equivalence. */
function paletteFor(key) {
  const ink='#202632';
  let body='#94a7b8', accent='#dde6e8';
  if (key.startsWith('amp:') || /block:(Amp|ReValver Amp)/.test(key)) [body,accent]=['#58616f','#e2b968'];
  else if (key.startsWith('cab:') || /block:(Cab|ReValver Cab|IR)/.test(key)) [body,accent]=['#657078','#d0ba8e'];
  else if (/Round Fuzz/.test(key)) [body,accent]=['#d55959','#f1b27e'];
  else if (/Tri Fuzz/.test(key)) [body,accent]=['#bdafa1','#eedcc3'];
  else if (/Fuzz|Dist|Black Op/.test(key)) [body,accent]=['#df9351','#f5d08b'];
  else if (/Wah/.test(key)) [body,accent]=['#647180','#bac8d2'];
  else if (/EQ|Eq/.test(key)) [body,accent]=['#dab84f','#f3df94'];
  else if (/Delay|Echo/.test(key)) [body,accent]=['#4ea99e','#a5ded0'];
  else if (/Reverb|Verb|Shimmer/.test(key)) [body,accent]=['#a38acb','#d9c8ed'];
  else if (/Chorus|Phaser|Tremolo|Vibrato/.test(key)) [body,accent]=['#669bc8','#b4daf1'];
  else if (/Clone|Neural/.test(key)) [body,accent]=['#a77bcc','#dcc3ef'];
  else if (/OD|Drive|Booster/.test(key)) [body,accent]=['#66b577','#b3df9e'];
  else if (/Gate|Comp/.test(key)) [body,accent]=['#8b9ea6','#d8e1df'];
  // Pedal enclosures have one solid fill: reflected highlights are not extra paint.
  // Amp/cab faceplates retain one separate flat material color for readability.
  if (key.startsWith('cab:') || /block:(Cab|ReValver Cab|IR)/.test(key)) return [body,body,accent,accent,accent];
  if (key.startsWith('amp:') || /block:(Amp|ReValver Amp)/.test(key)) return [ink,body,body,accent,accent];
  if (/EQ|Eq/.test(key)) return [ink,ink,body,body,body];
  return [ink,body,body,body,body];
}

function cartoon(bytes, width, height, palette) {
  const levels = channel => palette.map(hex => (parseInt(hex.slice(channel,channel+2),16)/255).toFixed(6)).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<title>Cartoon equipment illustration derived from HeadRush artwork</title>
<defs><filter id="cartoon" x="-3%" y="-3%" width="106%" height="106%" color-interpolation-filters="sRGB">
  <feGaussianBlur in="SourceGraphic" stdDeviation="${Math.min(2.7, Math.min(width,height)*0.012).toFixed(2)}" result="smooth"/>
  <feColorMatrix in="smooth" type="saturate" values="0" result="shading"/>
  <feComponentTransfer in="shading" result="flat">
    <feFuncR type="discrete" tableValues="${levels(1)}"/>
    <feFuncG type="discrete" tableValues="${levels(3)}"/>
    <feFuncB type="discrete" tableValues="${levels(5)}"/>
  </feComponentTransfer>
  <feConvolveMatrix in="smooth" order="3" kernelMatrix="0 -1 0 -1 4 -1 0 -1 0" divisor="1" bias="0" preserveAlpha="true" result="edge"/>
  <feColorMatrix in="edge" type="luminanceToAlpha" result="edgeAlpha"/>
  <feComponentTransfer in="edgeAlpha" result="inkMask"><feFuncA type="discrete" tableValues="0 0 1 1 1"/></feComponentTransfer>
  <feFlood flood-color="#202632" result="ink"/>
  <feComposite in="ink" in2="inkMask" operator="in" result="lines"/>
  <feComposite in="lines" in2="flat" operator="over" result="drawing"/>
  <feComponentTransfer in="SourceAlpha" result="silhouette"><feFuncA type="discrete" tableValues="0 1"/></feComponentTransfer>
  <feComposite in="drawing" in2="silhouette" operator="in" result="masked"/>
  <feMorphology in="silhouette" operator="dilate" radius="1.4" result="outlineMask"/>
  <feComposite in="ink" in2="outlineMask" operator="in" result="outline"/>
  <feComposite in="masked" in2="outline" operator="over"/>
</filter></defs>
<image width="${width}" height="${height}" href="data:image/webp;base64,${bytes.toString('base64')}" filter="url(#cartoon)"/>
</svg>\n`;
}

await mkdir(destination, {recursive:true});
const assets = {}, unique = new Map();
for (const [key, item] of Object.entries(original.assets)) {
  if (!/^[a-f0-9]+\.webp$/.test(item.file)) throw Error('Unsafe original asset name');
  const bytes = await readFile(join(source, item.file));
  if (digest(bytes) !== item.sha256) throw Error(`Original artwork hash mismatch: ${key}`);
  let derivative = unique.get(item.file);
  if (!derivative) {
    const palette=paletteFor(key);
    const [width,height] = dimensions(bytes), output = Buffer.from(cartoon(bytes, width, height,palette));
    const sha256 = digest(output), file = `${sha256.slice(0,24)}.svg`;
    await writeFile(join(destination,file),output);
    derivative = {file, sha256, bytes:output.length, width, height, palette:[...new Set([...palette,'#202632'])], sourceFile:item.file, sourceSha256:item.sha256};
    unique.set(item.file,derivative);
  }
  assets[key] = derivative;
}
await writeFile(join(destination, 'manifest.json'), JSON.stringify({schema:1,
  source:'../headrush/manifest.json', sourceManifestSha256:digest(await readFile(join(source,'manifest.json'))),
  style:'cartoon-flat-v2', processing:'Self-contained SVG duplicate: geometry from source, one solid pedal enclosure color plus ink; amps/cabs add one flat faceplate color. Discrete opaque fills, no highlights, blending or gradients. Smoothing only precedes segmentation; source dimensions retained.',
  use:'Generic reference illustrations only. Visual resemblance does not certify acoustic equivalence. Hardware variants retain original artwork.',
  assets}, null, 2) + '\n');
// Remove only obsolete derivatives owned by this generator, never source/user files.
const retained = new Set([...unique.values()].map(item=>item.file));
for (const file of await readdir(destination)) {
  if (!/^[a-f0-9]{24}\.svg$/.test(file) || retained.has(file)) continue;
  const path=join(destination,file), data=await readFile(path,'utf8');
  if (data.includes('<title>Cartoon equipment illustration derived from HeadRush artwork</title>') &&
      data.includes('href="data:image/webp;base64,')) await unlink(path);
}
console.log(JSON.stringify({keys:Object.keys(assets).length, uniqueImages:unique.size, originalsChanged:false, destination}));
