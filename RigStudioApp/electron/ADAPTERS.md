# Native adapter contract

The standalone app contains native TypeScript adapters; library/editing, PRST and
binding export do not require Python. Hardware transport for HeadRush reuses the
existing FretWise Studio at `http://127.0.0.1:8765`.

## Valeton GP-150

- Native profile: 1128 bytes, GP-150 product `0x1500`. Structural tags, lengths,
  CRC, activation mask and module order are checked before reading any payload.
- CRC-16/MODBUS covers bytes `[12,1124)` with checksum offsets 14–15 zeroed; its
  value is stored big-endian. Slots are zero-based `0..199`; new names are
  printable ASCII, at most 8 characters as qualified in the laboratory.
- Imported source bytes and SHA-256 stay in `Rig.native`. Editing never updates
  the original file. The native model ID is `valeton:<moduleIndex>:<fxUid>`.
- Parameters are raw float words, not inferred real-world knob conversions.
  Known mappings come from the laboratory and installed Suite catalogue. Source
  presets remain necessary for complete 68-byte donor records. Missing models,
  unqualified conversions and synchronization transitions are rejected.
- Absent rig modules are bypassed on export; opaque expression, quick-knob and
  footswitch bytes are preserved. These assignments are not automatically rebound
  when a model changes. New combinations need official editor and audio checks.
- NAM slots `1..20` map to module 3 UIDs `0x10000000..0x10000013`; user IR slots
  `1..20` map to module 6 UIDs `0x0a100000..0x0a100013`. Changing a slot requires a
  resource binding explicitly confirmed by the user. Family substitution uses
  a native same-family donor only after its full known parameter schema matches.
- Catalogue extraction includes factual model names, references, parameter
  ranges and offsets, with source hash. Vendor descriptions, images and private
  binary presets are not bundled.

## HeadRush Core

The bundled factual catalogue originates from the observed Core firmware
`5.2.0.2a405ee`. Native model IDs use `headrush:<ModuleType name>`; knob values
use the device's displayed units, enumeration labels and observed ranges.

Export creates `fretwise.device.binding.v2` JSON consumed by FretWise Studio;
it is not a binary `.rig` file. When the local Studio responds, its
`POST /api/devices/headrush/ingest` with `save:false` validates the binding,
placement and referenced inventory without storing or applying it. When offline,
the export clearly states that this check is still required.

NAM references require confirmed paths in `Neural Amp Modeler/...`, fileType 9.
IR references require `Impulse Responses/...`, fileType 2. No URL-to-file-name
guessing is used. Firmware, inventory freshness and actual files are checked by
the existing Studio during its preview/apply flow.

`previewHeadrush` stages the binding in the local Studio library under an app/rig
UUID key and requests a push preview. It does not write to the device.
`applyHeadrush` requires explicit confirmation and a five-minute, single-use
preview ID. The preview covers rig and resource fingerprints. Before applying,
the adapter verifies unchanged device identity, firmware, host and loaded rig,
and requires no unsaved edits or open save dialog. An uncertain network outcome
consumes the token and must be checked on the device before another attempt.

## TONE3000 plugin

Installation and factory presets were inspected read-only. The official guide
documents `.t3kpreset` files and the Windows user preset folder
`%APPDATA%/TONE3000/Presets`. The official open-source implementation defines
`T3KB` and `T3KH` containers containing JUCE ValueTrees and model data. Native
serialization is not implemented in this adapter yet; TONE3000 exports are
explicit manual transfer sheets including references, controls and user bindings.

Sources:

- [Official plugin guide](https://www.tone3000.com/guides/tone3000-plugin)
- [Official PresetFile implementation](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/PresetFile.cpp)
- FretWise `tools/valeton_gp150_lab/src/valeton_gp150_lab/prst.py` and `rig.py`
- FretWise `devices/headrush_core/params.py`, `plan.py`, and `web/device_routes.py`

Generic equipment references are a separate musical catalogue. Export does not
pretend that reference settings map automatically to every target device. Native
output requires native model selections; the explicit transfer-sheet format
remains available for any design.
