# Musical reference branding cleanup — 2026-10-25

The user requested removal of HeadRush branding from musical-reference illustrations.
Native artwork in `src/assets/headrush` and `src/assets/valeton` is unchanged.

76 distinct illustrated subjects were reviewed and edited using the built-in imagegen
tool in four transparent atlases. All source aliases retain the same illustration;
the manifest still covers 322 source keys and 267 distinct illustrated subjects.
`keys.json` lists the reviewed cleanup keys. Each `cells.json` preserves the input
asset SHA-256 and source identity. Each manifest entry records the cleanup atlas and
its SHA-256 in addition to the original HeadRush source provenance.

The prompt for batches 01–03 was:

> Use case: precise-object-edit. Edit target: supplied transparent sprite atlas of
> musical equipment, six columns by four rows, 1536x1024. Remove ONLY every instance
> of the word HEADRUSH / HeadRush / HEAD RUSH from every equipment face, grille,
> badge or treadle. Reconstruct underlying material seamlessly. Leave blank
> badge/face where the logo was; add NO substitute text or brand. Preserve all other
> model text, numbers, controls, cables, shadows, grille textures, silhouettes,
> colors, orientation, transparency, each icon scale and exactly the same 6x4 grid
> positions. Do not move, resize, swap, merge or omit any equipment. Background must
> be genuinely transparent, no checkerboard. This is an asset cleanup edit, not a
> redesign.

Batch 04 used the same constraint with five amplifiers in the first five cells and
all remaining cells explicitly empty. No substitute manufacturer was generated.
These remain stylized illustrations, not photographs or evidence of equipment identity.

`scripts/clean-reference-branding.cjs` assembles the fixed 24/24/23/5-cell input
atlases and packages the reviewed generated atlases into 256×256 transparent PNGs.
It never regenerates an existing source atlas. Packaging removes superseded PNGs
only when their filename and SHA-256 match the recorded input and no manifest entry
uses them. This avoids shipping unused copies with the removed logos.

Commands, from `RigStudioApp`:

```powershell
rtk proxy pixi run node node_modules/electron/cli.js scripts/clean-reference-branding.cjs
rtk proxy pixi run node node_modules/electron/cli.js scripts/clean-reference-branding.cjs --package
rtk proxy pixi run node node_modules/electron/cli.js scripts/render-generic-gallery.cjs
rtk proxy pixi run npx tsx --test tests/generic-art.test.ts
```

QA: complete rendered galleries reviewed; the 76 cleaned subjects have no visible
HeadRush inscription. Shape, equipment layout and broad appearance retained. AI
edits can simplify tiny model/control lettering; names below the illustrations
remain authoritative. Generated atlas alpha channels contain genuinely transparent
pixels; no opaque backgrounds were introduced. SHA-256/source coverage, native
artwork isolation and reference fallback tests pass.
