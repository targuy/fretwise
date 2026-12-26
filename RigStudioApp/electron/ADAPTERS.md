# Native adapter contract

The standalone app contains TypeScript adapters and an embedded FretWise HeadRush
executable. Library/editing, PRST, binding export and direct device communication
require neither an installed Python nor the old FretWise Studio server.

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

Export creates `rigstudio.headrush.binding.v1` JSON with required `chainOrder:
"as-listed"`, not a binary `.rig` file. The embedded executable validates schema,
placements and settings offline through the adapted FretWise `build_plan`. This
contract preserves the displayed block order in contiguous slots 1–14 and sets
serial routing explicitly. Legacy FretWise binding v1/v2 keeps its historical
category layout; it is not silently reinterpreted. Export and connected preview
reject a native plan whose placements or serial-routing step differs from the
displayed chain. The preview shows planned slot numbers and native module names.
A missing live file inventory is reported separately:
NAM/IR documents remain exportable when every other check passes, but cannot be
applied until a direct preview verifies their installed paths.

NAM references require confirmed paths in `Neural Amp Modeler/...`, fileType 9.
IR references require `Impulse Responses/...`, fileType 2. No URL-to-file-name
guessing is used. Firmware, inventory freshness and actual files are checked by
the embedded FretWise core during the direct preview/apply flow.

`previewHeadrush` requests a plan from the embedded worker under an app/rig UUID
key. The worker reads the Core directly at the address configured in Mes appareils.
It does not write to the device or the old Studio library.
`applyHeadrush` requires explicit confirmation and a five-minute, single-use
preview ID. The preview covers rig and resource fingerprints. Before applying,
the adapter verifies unchanged device identity, firmware, host and loaded rig,
and requires no unsaved edits or open save dialog. An uncertain network outcome
consumes the token and leaves a durable journal. Manual acknowledgement verifies
the same Core, a saved rig and a closed dialog, archives the journal, then requires
a new preview. No write is automatically retried.

The `params`, `plan`, `provision`, `pusher`, compatibility, binding and inventory
modules are not copied: the worker imports them from the repository's
`src/fretwise`, the very code the FretWise server runs. The engine accepts the
`#FW - ` and `#RS ` namespaces; worker policy restricts new creations to `#RS `
and legacy updates to stored GUIDs. `scripts/shared-core.py` proves the imported
closure needs the standard library only (unrelated score parsers stay out), and
the native build records the Git tree of `src/fretwise` in `build-manifest.json`;
release verification requires the application and the worker to come from the
same committed tree. PyInstaller includes Python and the factual catalog, itself
projected from a device capture by `scripts/project-catalog.py`.

Connection configuration and rig bindings are stored under the application's
userData, not `~/.fretwise` or the old Studio data directory. Only the old address
may be read once as an initial default; write permission always defaults to false.

Creation requires an existing `#FW - SCRATCH` rig; update targets only rigs created
and mapped by this app. The preview pins the exact target GUID and name. The adapter
empties unplanned slots in the verified working copy using the native zero-based
`setModuleTypeInternal` method, reads every change back, and verifies all 14 slots
before save/saveAs. It never saves over SCRATCH. Existing physical
rig names cannot be changed by this adapter: duplicate the design to create a new
rig with the new name. Format validation and readback do not qualify audio quality.

## TONE3000 plugin

Installation and factory presets were inspected read-only. The official guide
documents `.t3kpreset` files and the Windows user preset folder
`%APPDATA%/TONE3000/Presets`. The official open-source implementation defines
`T3KB` and `T3KH` containers containing JUCE ValueTrees and model data. Native
serialization uses a bounded JUCE ValueTree codec, preserving opaque properties
and embedded binary model data. Source-based export edits only qualified controls,
bypass and preset identity/name. Block order can change within each source lane
segment, without crossing opaque inserts. Master controls stay fixed; block identities,
lane assignment and embedded NAM/IR data remain unchanged. Generic designs require an explicit source and adaptation;
an URL alone never supplies model bytes. Transfer sheets remain distinct from
native `.t3kpreset` output.

Limits: source 128 MiB, v2 header 64 KiB, tree depth 64 and bounded node/property
counts. Sources are held in the private `tone3000-sources/<sha256>.t3kpreset` vault;
`Rig.toneNative` contains metadata only. The main process verifies source hash and
size before use. Export creates a different file and a fresh preset identity.
Source binary data never enters renderer IPC, SQLite or AI prompts.

Format qualification uses eight locally installed factory files and an independent
C++ oracle compiled from the official `PresetFile.cpp` at commit
`ab5e5ae4388753184687d67816815aa481f2cea9`, with JUCE 9.0.3
(`be29c81492b6151c8ea8d14c840e1311963b3a83`). This development-only oracle is not
shipped in RigStudio. Reading a generated file with the official parser qualifies
its container/tree encoding, not audio quality or a live plugin session.

On Windows, actual user `.t3kpreset` files belong directly in
`%APPDATA%\TONE3000\Presets`, with no Factory or nested directory. Reopen the
plugin window to refresh Your Presets. The installed 0.0.12 application and eight
factory `.t3kpreset` files under `%PROGRAMDATA%\TONE3000\Presets\Factory` were
observed read-only on 2026-10-23; settings, tokens and preset contents were not changed.

Sources:

- [Official plugin guide](https://www.tone3000.com/guides/tone3000-plugin)
- [Official PresetFile implementation](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/PresetFile.cpp)
- FretWise `tools/valeton_gp150_lab/src/valeton_gp150_lab/prst.py` and `rig.py`
- Shared FretWise engine `../src/fretwise/devices/headrush_core/params.py`, `plan.py`, `provision.py`, `pusher.py`
- [PyInstaller operating mode](https://pyinstaller.org/en/stable/operating-mode.html)

Generic equipment references are a separate musical catalogue. Export does not
pretend that reference settings map automatically to every target device. Native
output requires native model selections; the explicit transfer-sheet format
remains available for any design.
