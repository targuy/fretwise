# Valeton model illustrations

These assets are exact rectangular crops of twelve Valeton Suite screenshots supplied by the user in `data/valeton-icons`. They are intended only for Valeton equipment representations, not generic designs, HeadRush or TONE3000.

The original PNG sheets are preserved in `sources/` so extraction remains reproducible independently of the parent repository's ignored data directory. No illustration was generated, redrawn or restyled. Crops retain source pixels and their blue background; selected Red Haze and Plate retain the source selection background colour. Selection outlines, model captions, CPU percentages and neighbouring equipment are excluded. Handles and audio jacks are preserved.

## Coverage

| Module | Native models | User IR observations |
| --- | ---: | ---: |
| AMP | 58 | 0 |
| CAB | 35 | 20 |
| PRE | 23 | 0 |
| DST | 26 | 0 |
| MOD | 17 | 0 |
| DLY | 14 | 0 |
| RVB | 11 | 0 |
| EQ | 4 | 0 |
| NR | 3 | 0 |
| WAH | 4 | 0 |
| Total | 195 | 20 |

`None` entries are deliberately omitted. NAM images are absent from the supplied sheets and must use the existing module fallback rather than an unrelated amplifier illustration.

## Identity and provenance

`src/assets/valeton-models/manifest.json` uses `MODULE:screen label` identities. Each record includes readable PNG filename, module, observed label, source filename and SHA-256, exact `[x,y,width,height]` crop, output SHA-256 and dimensions. Model labels identify the Valeton model; mappings to real equipment must come from the technical catalogue, not guesses from image appearance.

User IR entries are separate `CAB:USER IR 1` through `CAB:USER IR 20` observations in screenshot order. Their visible labels can be truncated and two pairs are indistinguishable in text. They are **not** verified full filenames, universal installed-slot records, or evidence of installation on another device. Do not automatically populate resource inventories from these screenshots. PRE Hammy and WAH Hammy are deliberately distinct images.

## Rebuild and visual review

Run from RigStudioApp:

```powershell
rtk pixi run npx electron scripts/extract-valeton-model-icons.cjs
```

The script creates 215 crops, the manifest, and six contact sheets under `artifacts/valeton-models/page-1.png` through `page-6.png`. Each contact sheet was visually reviewed against the source sheets: no clipped equipment, caption contamination or neighbour fragments observed. The extractor does not change audio model IDs, parameters or routing.
