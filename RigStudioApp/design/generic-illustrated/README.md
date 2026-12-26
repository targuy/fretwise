# Generic equipment illustrations, 0.4.7

## Complete collection, 0.4.8

The collection now covers **all 322 extracted HeadRush keys and all 267 distinct
source images**. The initial 30 images are retained; 237 additional subjects were
redrawn with the built-in image tool, grouped into ten coherent reference atlases.
Exact source aliases share the same illustration. Each genuinely different source
has its own generated asset rather than a reused or recolored generic symbol.

`expansion/jobs.json` lists the missing subjects. Each batch stores `source.png`,
`generated.png` and the exact `prompt.txt`. Four individual corrections preserve
the ON-1 identity and command layouts of AIR Delay, Auto Q and Greener. Decorative
text remains illustrative; the application's model names/settings are authoritative.

`scripts/package-icon-expansion.cjs` packages all batches and corrections, preserving
the initial drawings and shared source aliases. It finds transparent gutters, crops
and centers/resizes; it does not restyle images or remove background pixels.
`expansion/crop-report.json` records the actual rectangles and review warnings.
All ten before/after sheets were visually reviewed; warnings did not show truncated
objects or neighboring fragments at display size. The four noted identity/control
deviations were regenerated individually and inspected again.

`scripts/render-icon-expansion-review.cjs` renders original/redraw pairs.
`scripts/render-generic-gallery.cjs` now emits nine pages covering all distinct icons.
`scripts/slice-generic-icons.cjs` retains the rest of the collection when rebuilding
the initial atlas. These scripts use Pixi's Electron runtime with
`ELECTRON_RUN_AS_NODE` cleared. None is needed at application runtime.

## Initial thirty illustrations

User request: redraw generic icons from original HeadRush subjects in the style of
the supplied Valeton amplifier, distortion and cabinet screenshots (2026-10-24).
These illustrations never change equipment identity, parameters or acoustic mapping.

`atlas.png` is the selected output from the built-in image generation tool.
Thirty subjects cover the 27 explicit generic references and the additional reverb,
amp and cab category fallbacks. Native equipment keeps its original illustrations.
The previous filtered SVG set remains in version history/on disk but is not used by
the generic renderer. Generation is not required at installation or at runtime.

Inputs: original HeadRush contact sheet produced by `scripts/render-icon-reference.cjs`,
plus user-provided Valeton screenshots. No personal rig or credentials were sent.
Style specification: clean front-view illustrated equipment; original silhouettes,
enclosure colors and recognisable controls; rounded knobs, silver switches, tidy
grille textures; mostly solid painted surfaces, restrained rim highlights; transparent
background, no UI captions or percentages. Six columns and five rows, same subject order.
Follow-up edit asked for clean alpha boundaries and consistent cell spacing.

Final prompt (built-in edit):

> Edit this exact30-icon sprite sheet. Preserve all30 identities, colors and same6column5row ordering. Main corrections: remove all colorful speckles/fringes/halos outside outlines, use perfectly CLEAN transparent alpha silhouettes. Re-layout into STRICT equal6x5squarecells, centers exactly (column+.5)*width/6,(row+.5)*height/5. All icons including amp heads must fit inside central76%ofeachcellwith12%transparentpaddingonALLsides. Outputratio6:5. Uniform empty margins. Redraw with clear smooth clean Valeton-style illustration, solid enclosure paint without large lighting gradients, darkoutlinedroundedknobs,silverfoot switches, fine deliberately drawn grillepatterns, subtleonlyrimshading. Smallnamesonbody butnooutsidecaptions. Ampheads staylandscapeinsidecells. No missing,duplicated or movedicons. No grid/background. Professional productionUIicons.

The image model did not produce exact equal cell boundaries; `crops.json` records
the reviewed rectangles. Packaging only crops and centers/resizes each icon to a
transparent 256 × 256 PNG, with up to 220 pixels of artwork. No further style filter.
The manifest records output hashes and the exact original HeadRush source hash for
each subject. Small drawn inscriptions are decorative; authoritative model names
remain text labels rendered by RigStudio.

Repackage offline with Pixi/Electron and `scripts/slice-generic-icons.cjs`, then
render `scripts/render-generic-gallery.cjs` to inspect all 30 assets together.
Run Electron with `ELECTRON_RUN_AS_NODE` cleared, as existing UI test scripts do.
