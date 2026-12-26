# Flat reference illustrations — accepted prompt set

User request, 25 October 2026: inspect every musical-reference illustration and
replace icons outside the initial reference family with coherent flat-color art.

Built-in imagegen was used. No API/CLI fallback. Accepted exact prompts are stored
as `batch-XX/prompt.txt`; `PROMPT.txt` is the common specification. Each folder
contains the immutable subject-reference atlas, its source cells/provenance, and
the reviewed generated atlas. Batch 01 establishes the shared style guide from
an explicit icon description. Batches 02–12 transfer that style to their source
subjects. Batch 11 preserves an initial output and the final targeted correction.

The 267 PNGs are cropped and centered from these atlases by
`scripts/build-flat-reference-art.cjs`. Batch 12 has explicit crop regions because
the generated three-item row used wider spacing. No colors are quantized and
no image filter changes the generated style. Alpha outside the visible objects
is genuinely transparent; hidden RGB values under alpha=0 must not be mistaken
for a colored background when inspecting raw PNGs.

Final 267 cropped subjects were reviewed across nine fresh contact sheets.
Source aliases and all 322 keys remain stable. Native artwork is unchanged.
