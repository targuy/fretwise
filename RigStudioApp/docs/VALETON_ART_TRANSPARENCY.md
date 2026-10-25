# Transparent native Valeton artwork — 0.4.24

User request, 25 October 2026: remove navy rectangles around some Valeton icons
and replace them with real transparency, preserving the equipment drawing.

The 195 model icons used by `ValetonPictogram` previously came from rectangular
Valeton Suite screenshot crops. All these PNGs were opaque RGB images, so the
Suite background remained visible around the equipment, including variations
from selection highlights. The 24 module on/off fallback PNGs were already
transparent and remain unchanged.

The installed Suite exposes the original individual PNGs under
`data/flutter_assets/assets/image/effect/<module>/<model>.png`. Every one of the
195 displayed identities has a matching RGBA original. These files are now copied
byte-for-byte with their existing alpha channel. No image generation, repainting,
color-keying, scaling or recompression is used for these replacements. Native
drawings, colors, controls and lettering remain the manufacturer's exact pixels.

Matching uses module and URL-decoded model name, case-insensitively. The explicit
`Mess2C+ 3` → `Mess 2C+ 3` spacing alias follows the existing catalogue identity;
`A-WAH` matches the original `A-Wah.png` spelling. No fuzzy equipment substitution
is allowed.

`src/assets/valeton-models/manifest.json` records the native source path/hash,
original dimensions and transparency evidence. Previous screenshot provenance
is retained in `screenshotOrigin`. Twenty historical user-IR screenshot crops are
unchanged: they are not assigned as native model art and the renderer continues
using the transparent module fallback for those slots.

## Import and validation

The application bundles these assets and does not need Valeton Suite installed
at runtime. To reproduce the import during development:

```powershell
rtk pixi run node node_modules/electron/cli.js scripts/import-valeton-native-art.cjs "--source=C:/Program Files/Valeton Suite/Valeton Suite/data/flutter_assets/assets/image/effect"
rtk pixi run node node_modules/electron/cli.js scripts/import-valeton-native-art.cjs "--source=C:/Program Files/Valeton Suite/Valeton Suite/data/flutter_assets/assets/image/effect" --check
rtk pixi run npx tsx --test tests/valeton-art.test.ts
```

The importer preflights every source before replacing any file, requires real
transparent corners and visible equipment, and preserves the original bytes.
The old screenshot extractor refuses to overwrite native transparent originals.
Tests independently decode the PNG alpha channel using Node's PNG scanline
filters and zlib. All 195 displayed model icons must have transparent corners,
a substantial transparent exterior and a visible foreground. Identity and hash
checks remain in place.

Musical-reference flat artwork, native HeadRush art, module fallbacks, equipment
IDs, rig settings and device operations are unchanged.
