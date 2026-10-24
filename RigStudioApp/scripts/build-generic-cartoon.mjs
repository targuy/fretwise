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

function cartoon(bytes, width, height) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<title>Cartoon equipment illustration derived from HeadRush artwork</title>
<defs><filter id="cartoon" x="-3%" y="-3%" width="106%" height="106%" color-interpolation-filters="sRGB">
  <feGaussianBlur in="SourceGraphic" stdDeviation="${Math.min(2.7, Math.min(width,height)*0.012).toFixed(2)}" result="smooth"/>
  <feColorMatrix in="smooth" type="saturate" values="1.3" result="color"/>
  <feColorMatrix in="smooth" type="saturate" values="0" result="shading"/>
  <feComponentTransfer in="shading" result="flatLight">
    <feFuncR type="discrete" tableValues="0.06 0.2 0.34 0.48 0.62 0.76 0.9 1"/>
    <feFuncG type="discrete" tableValues="0.06 0.2 0.34 0.48 0.62 0.76 0.9 1"/>
    <feFuncB type="discrete" tableValues="0.06 0.2 0.34 0.48 0.62 0.76 0.9 1"/>
  </feComponentTransfer>
  <feBlend in="flatLight" in2="color" mode="luminosity" result="flat"/>
  <feConvolveMatrix in="smooth" order="3" kernelMatrix="0 -1 0 -1 4 -1 0 -1 0" divisor="1" bias="0" preserveAlpha="true" result="edge"/>
  <feColorMatrix in="edge" type="luminanceToAlpha" result="edgeAlpha"/>
  <feComponentTransfer in="edgeAlpha" result="inkMask"><feFuncA type="discrete" tableValues="0 0 0.7 0.9 1"/></feComponentTransfer>
  <feFlood flood-color="#171b20" result="ink"/>
  <feComposite in="ink" in2="inkMask" operator="in" result="lines"/>
  <feComposite in="lines" in2="flat" operator="over" result="drawing"/>
  <feComposite in="drawing" in2="SourceAlpha" operator="in" result="masked"/>
  <feMorphology in="SourceAlpha" operator="dilate" radius="1.4" result="outlineMask"/>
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
    const [width,height] = dimensions(bytes), output = Buffer.from(cartoon(bytes, width, height));
    const sha256 = digest(output), file = `${sha256.slice(0,24)}.svg`;
    await writeFile(join(destination,file),output);
    derivative = {file, sha256, bytes:output.length, width, height, sourceFile:item.file, sourceSha256:item.sha256};
    unique.set(item.file,derivative);
  }
  assets[key] = derivative;
}
await writeFile(join(destination, 'manifest.json'), JSON.stringify({schema:1,
  source:'../headrush/manifest.json', sourceManifestSha256:digest(await readFile(join(source,'manifest.json'))),
  style:'cartoon-filter-v1', processing:'Self-contained SVG duplicate with smoothing, eight-level luminance cel shading, original color hue, enhanced saturation and ink outlines. Transparent silhouette and source dimensions retained.',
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
