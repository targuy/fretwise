# Musical reference identities — 25 October 2026

The musical catalogue displays the real equipment maker and model, independently
of names used by HeadRush or Valeton. Native device catalogues retain their exact
labels, selectors, IDs and artwork. This implements the user's 25 October request
recorded in `CONTRACT.md`.

The catalogue still contains 509 references. Compared with the Git baseline,
334 manufacturer/model labels changed. All 769 source-to-reference associations,
all persisted reference IDs and all parameter contracts are preserved. Existing
rig titles and user-authored block names are not rewritten.

Examples:

| Native alias | Musical manufacturer | Musical model |
| --- | --- | --- |
| 59 Tweed Deluxe | Fender | Tweed Deluxe |
| 59 Tweed Prince | Fender | Princeton Tweed |
| 65 Black Prince | Fender | Princeton Blackface |
| 82 Lead 800 Bright | Marshall | JCM800 (Bright) |
| 89 SL-100 Drive | Soldano | SLO-100 (Drive) |
| 83 400R | Gallien-Krueger | 400RB |
| Foxy 30TB | VOX | AC30HW (Top Boost) |
| Solo100 LD | Soldano | SLO-100 (Overdrive) |

Year prefixes are removed from display names. Actual product numbers, speaker
layouts, channels, circuit families and modifications remain meaningful. Search
still accepts the native aliases through source metadata. The illustration picker
also displays the documented brand and model while storing its historical key.

## Sources and ambiguity

- [HeadRush Core model list](https://www.headrushfx.com/products/core/) supplies
  the physical and original-software identities.
- Specific ReValver pages resolve contradictions in that list for
  [400RB](https://revalver.headrushfx.com/products/amp-models/gk400rb/),
  [Plexi EL84 Mod](https://revalver.headrushfx.com/products/amp-models/plexi-el84-mod-hr/)
  and [JCM900](https://revalver.headrushfx.com/products/amp-models/acm-901/).
- [GP-150 Effect List V1.1.1](https://www.valeton.net/download/320/effect-list/24264/gp-150_effect-list_en_firmware-v1-1-1-pdf.pdf)
  resolves the 58 Valeton amplifier identities and 30 guitar/bass cabinet identities.
  See `VALETON_REFERENCE_IDENTITIES.md` for source repairs.
- [AIR Creative FX](https://www.airmusictech.com/effects/creative-fx-collection-plus/)
  identifies AIR Music Technology as the plug-in maker; Pro Tools is not a maker.

Original HeadRush/ReValver software retains its author with an explicit statement
that no external hardware equivalent is claimed. Valeton algorithms without a
documented physical source retain Valeton attribution with that limitation.
The ambiguous VOX wah revision is deliberately not guessed. No identity is inferred
from the illustration alone.

## Compatibility and validation

`src/reference-catalog-ids.json` freezes existing source-to-reference associations.
Display corrections cannot silently rename or merge persisted identities. Future
new models can use the ordinary identity derivation; existing entries remain pinned.

`tests/reference-catalog.test.ts` checks the frozen associations, complete source
coverage, parameter validation, full AI context and library save/reopen behavior.
`tests/reference-identities.test.ts` and `tests/valeton-reference-identities.test.ts`
check model names, maker attribution, channels and original effects.

An isolated Electron workflow checks the real equipment browser, actual maker/model
labels, alias search, counts, illustration selection, image loading and persistence.
It uses a temporary library and makes no network or hardware request.

76 illustrated subjects had misleading HeadRush lettering removed using imagegen.
The 322 illustration keys still resolve to 267 transparent PNGs. Native artwork is
untouched. Full visual and packaging provenance is recorded in
`design/generic-illustrated/branding-cleanup/README.md`.
