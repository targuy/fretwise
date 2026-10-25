# HeadRush catalogue depth

User correction, 25 October 2026: collection headers must not be offered as the
actual equipment. The UI presents model leaves as one flat list with existing
category and text filters. Selecting a leaf retains the original native module
ID and its exact `Type` or `CabType` value; it never manufactures an export ID.

## Live observations

Read-only inspection of the powered Core, firmware `5.2.0.2a405ee`, confirmed:

| Native collection | Actual choices |
| --- | ---: |
| Amp.Type | 53 |
| ReValver Amp.Type | 48 |
| Cab.CabType | 15 |
| ReValver Cab.CabType | 67 |

These values match the bundled catalogue exactly. The three announced module
types without patch metadata are Empty Slot, ReValver Amp 2 and C-Verb 2; no
missing model contracts are invented. The flat native palette has 318 cards,
including 101 amplifiers, 82 built-in cabinets and seven file-player collections.
IR and IR (1024) share a file library, rather than two different sets of cabinets.

The observed file collections contained 390 IRs, 151 NAMs, 33 Amp Clones,
11 SuperClones and 51 reverb files. These are point-in-time names, not bundled
audio, proof of acoustic roles, or a guarantee of unchanged future inventories.

## File inspection contract

The Core editor bundle SHA-256
`b15c551f19e30684eea4968a7e8b91045f535f61cea494628e48702285d5e8f8`
and live metadata confirm `FileAccess.ls`: Folder=0, IR=2, AmpClone=7,
SuperClone=8, NAMModel=9, AnyClone=10 and Reverb=12. Calls are confined to the
declared collection and selector, after exact live metadata verification.
Only metadata GETs and this fixed listing method are exposed. No model/file
selection, parameter write, preset operation or audio download is performed.

The UI lists files flat even when their physical device paths contain folders.
Inspection stops explicitly at 128 requests, depth 4, 4096 files, 1 MiB per
response or 60 seconds. It never presents a partial listing as complete. Names
and observation time remain distinct from audio contents. Adding a file to a
local draft requires an already-existing compatible resource with an exact
confirmed HeadRush binding. Inspection creates neither resource nor binding.

The new reader returned all 390 IR names in 92 bounded HTTP reads. Device chain
and loaded identity were unchanged. The loaded rig identity was initially empty;
the historic high-level inventory collector's refusal remains recorded. This
inspection does not override that collector or claim qualified hardware inventory.

## Validation

Tests cover every selector value, actual artwork, non-default model insertion,
native compilation, SQLite persistence, old identities, metadata mismatches,
path confinement, HTTP/response limits, flat traversal and rejected partial results.
Isolated Electron checks additionally exercise the 101-model amplifier filter,
82 built-in cabinet leaves, flat file inspection, no automatic association, and
replacement/save of an exact amplifier choice. Live evidence stays in ignored
artifacts; personal file names are not embedded in the application.
