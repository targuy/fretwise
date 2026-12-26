# TONE3000 source preset adapter

Product requirement: create a real `.t3kpreset` from an existing source, preserving
embedded models, instead of presenting a transfer document as an importable preset.

## Evidence and encoding

Observed on 2026-10-23: installed TONE3000 0.0.12 and eight factory presets in
`C:\ProgramData\TONE3000\Presets\Factory` (601,624–4,469,213 bytes;
exact sizes/hashes remain in the local qualification report).
Sources were read only. No factory files, model payloads or user presets are committed.

Primary implementation references, pinned to official commit
`ab5e5ae4388753184687d67816815aa481f2cea9`:

- [PresetFile.cpp](https://github.com/tone-3000/tone3000-plugin/blob/ab5e5ae4388753184687d67816815aa481f2cea9/plugin/src/PresetFile.cpp)
- [ProcessorPresets.cpp](https://github.com/tone-3000/tone3000-plugin/blob/ab5e5ae4388753184687d67816815aa481f2cea9/plugin/src/ProcessorPresets.cpp)
- [ProcessorState.cpp](https://github.com/tone-3000/tone3000-plugin/blob/ab5e5ae4388753184687d67816815aa481f2cea9/plugin/src/ProcessorState.cpp)

`T3KB` contains a JUCE ValueTree body. `T3KH` contains a little-endian int32 header
length, a `T3KPresetHeader` ValueTree, then the `T3KPreset` body. Header and body repeat
the name and preset ID. There is no outer CRC/checksum in this implementation.
JUCE values carry typed payloads and compressed integer lengths. Embedded binary
NAM/IR payloads are copied byte-for-byte; they are never decompressed by RigStudio.

The source framing is retained. Every native export creates a new preset ID and updates
both identity locations where present. Existing block IDs remain intact. Raw fields and
unchanged numeric values remain intact, avoiding display-unit round-trip drift.

## Editing contract

- Schema version 1 only for semantic editing.
- Source blocks and routing remain fixed. NAM/IR replacement, adding, deleting or
  reordering blocks is refused. Bypass offers a reversible way to disable an audio block.
- Qualified existing controls are editable: global levels/EQ/gate/pitch/stereo controls,
  block input/output gain and mix, six-band EQ, NAM normalization and size.
- Missing or unqualified controls are not filled with invented defaults. Opaque inserts
  and routing remain untouched. UI and AI work with the same source-based restrictions.
- An URL or resource binding is metadata, not model bytes; it cannot replace an embedded
  capture. Select a different source preset to use different captures or topology.
- Immutable source bytes live in an application-owned SHA-256 vault. Rig JSON stores
  a local reference only. Copying JSON to another computer requires reimporting its source.
- A native export uses a new filename and refuses to overwrite an existing file.

## Qualification

The codec is checked against independent small JUCE wire vectors, malformed lengths,
unknown values, UTF-8, depth/count limits, and byte-exact round trips of the eight
installed presets. The corpus contains 25 binary NAM/IR payloads.

An independent development-only C++ oracle builds the official `PresetFile.cpp`
with JUCE 9.0.3 (`be29c81492b6151c8ea8d14c840e1311963b3a83`) and reads emitted files,
checking header/body identity agreement. This oracle and vendor code are not packaged.

Reproducible codec corpus check: `pixi run npx tsx scripts/verify-tone-codec.ts`.
It writes candidates and hash evidence under a fresh ignored artifacts directory.
Tests use synthetic data and local read-only factory files when available.

Semantic corpus check: `pixi run npx tsx scripts/verify-tone3000-native.ts`.
Qualification on 2026-10-23 produced eight edited candidates with 60 changed controls.
The independent official parser accepted all eight; its XML output confirmed all
76 changed properties (controls plus new name/identity), not merely our own decoder.
All 25 embedded model payloads retained their source hashes. Unedited controls
round-trip byte-exactly after restoring the intentionally changed preset identity.

Isolated UI check: a Marshall source decoded to four blocks; changing input level
to -3 dB and saving reached revision 2. The export dialog selected Plugin TONE3000,
native `.t3kpreset`, a new name, and showed its archived source. Tests did not overwrite
the real RigStudio library or open a candidate over the plugin's unsaved session.

Final software checks: 81 TypeScript tests passed (no skipped tests on this machine),
TypeScript/Vite/Electron build passed, Windows NSIS package produced. AI provider
responses were mocked in regression tests; no paid generation or hardware write was
performed during qualification. Source vault integrity, concurrent export collisions
and exclusion of binary/arbitrary fields from AI requests have dedicated regressions.

Container/tree acceptance is distinct from audio qualification. The current plugin
session and its unsaved chain are preserved during testing; no sound-quality claim
is inferred from file validation.
