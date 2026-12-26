# Musical reference icon style — 0.4.23

The user requested one consistent style across every musical-reference icon,
matching the simple equipment silhouettes of the initial 28 references while
using flat colors. The earlier images were redrawn but still contained fabric,
tweed, metal, wood, glossy highlights and volume shading. A provenance tag was
not sufficient evidence of visual consistency.

All 267 distinct PNG subjects were therefore redrawn as one family. Their 322
source keys and aliases remain unchanged. The tuner and generic schematic SVG
fallback were adjusted to the same flat presentation. Every musical reference,
including manual illustration choices, uses the revised family.

Style criteria:

- Recognizable equipment silhouette and distinctive base colors.
- Large flat-color panels and consistent dark outlines.
- Simple knobs, switches and LEDs; no photographic material details.
- Speaker grilles simplified to solid panels or sparse geometric marks.
- No printed model aliases, manufacturer logos or tiny equipment lettering;
  accurate maker/model names remain below the picture.
- Transparent background and consistent centered framing.

The images are stylized symbols, not control-panel diagrams. Some small controls
are simplified. No equipment identity, rig, sound parameter or native artwork
is changed by the illustration update. Native HeadRush and Valeton views keep
their own original artwork.

## Generation and review

Generation used the built-in imagegen tool. Full accepted prompts and reviewed
source/output atlases are saved under
`design/generic-illustrated/flat-colors-v2/`. `PROMPT.txt` records the shared
style-transfer specification; each batch keeps its exact `prompt.txt`.
The first batch was generated from an explicit pictogram description and served
as the common style guide. Subsequent batches use their original equipment
sheet as subject reference and that guide as style reference.

Twelve atlases cover 24 subjects each except the last, which contains three.
Batch 11 retains its initial generation and a targeted correction that removed
invented controls from four cabinet faces. The last atlas's three cabinets were
recropped with explicit regions after generation enlarged their arrangement.

`scripts/build-flat-reference-art.cjs` packages the reviewed atlases. It only
finds transparent gutters, crops, centers and resizes; no palette or style filter
is applied. Original source files and SHA-256 evidence remain in the manifest.
Every output records its flat atlas and SHA-256. Superseded PNGs are removed only
when their recorded hash matches and no current key references them.

All 267 final cropped thumbnails were independently reviewed on regenerated
contact sheets: 90 + 90 + 87. No missing subjects, clipped silhouettes, photo
textures or readable native logos remained. Minor tonal variations from raster
generation are not interpreted as precise lighting/material information.

## Reproducible checks

From `RigStudioApp`, through Pixi:

```powershell
rtk pixi run node node_modules/electron/cli.js scripts/build-flat-reference-art.cjs --package
rtk pixi run node node_modules/electron/cli.js scripts/render-generic-gallery.cjs
rtk pixi run npx tsx --test tests/generic-art.test.ts tests/reference-catalog.test.ts
rtk pixi run build
rtk pixi run test-workbench-ui
```

`tests/generic-art.test.ts` checks that every prior key survives, all 267 subjects
have new PNGs with verified source/atlas provenance, shared source aliases stay
shared, images remain RGBA 256×256 and native artwork is not substituted.
Visual style itself is checked through the complete contact-sheet review and
the real Electron catalogue, editor and illustration-picker workflow.
