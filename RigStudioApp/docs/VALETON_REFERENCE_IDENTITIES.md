# Valeton musical reference identities

Checked 25 October 2026 against the manufacturer's
[GP-150 Effect List, firmware V1.1.1](https://www.valeton.net/download/320/effect-list/24264/gp-150_effect-list_en_firmware-v1-1-1-pdf.pdf)
and the bundled `electron/valeton-catalog.json` extracted from Valeton Suite.

`src/valeton-reference-identities.ts` controls display names only. Native model
names, selectors, UIDs, parameters and persisted reference IDs remain independent.

All 58 AMP models receive a physical manufacturer/model display name. Channels,
inputs and modes distinguish variants: AC30HW Normal/Top Boost, SLO-100
Clean/Crunch/Overdrive, Ecstasy XTC Blue/Red Vintage/Modern and JTM45/JMP50
Normal/Bright/jumpered inputs. The three Mark IIC+ modelled switch combinations
retain numbered variants because the effect list does not identify the switches.

Thirty guitar/bass cabinets receive the manufacturer's documented brand, model
and speaker layout. No exact submodel is invented for entries documented only
as a brand and a speaker layout. The five acoustic body simulations retain
Valeton authorship because the effect list does not establish an exact physical
manufacturer/model for every body type.

Notable source repairs:

- Suite's Bog BlueV/BlueM origin contains only Chinese category text; the effect
  list identifies Bogner XTC Blue, Vintage/Modern.
- COMP4 is identified more precisely as Keeley C4 4-Knob Compressor.
- Mess Bass is identified as Bass 400 by the effect list; Suite's origin says
  Bass 400+. Display follows the explicit GP-150 effect list without merging
  existing identities or changing native settings.
- AC Pre is identified as AER Colourizer 2 by the effect list.

Original effects, unlabelled algorithms and acoustic body types with no exact
physical reference retain an honest non-physical identity. A suggestive native
name or artwork alone does not establish an external manufacturer/model.

The catalogue's FAS delay origins refer to Fractal Audio Systems. This expands
the manufacturer abbreviation without claiming a particular physical processor.
Fractal's [Blocks Guide](https://www.fractalaudio.com/downloads/manuals/fas-guides/Fractal-Audio-Blocks-Guide.pdf)
documents Digital Stereo and stereo BBD delay types.
