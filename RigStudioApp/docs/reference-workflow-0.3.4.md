# Installed references and design workflow — 0.3.4

User request: recover missing GP-150 reference material, install it with the app,
protect it from exports, and distinguish a generic design, its device adaptation
and the resulting file.

## Recovery evidence

The local laboratory archive still contains all 200 original PRST exports.
Independent comparison of the bundled donor records against those exports is
byte-identical, including validation of each CRC and coverage of preset slots
0–199. The restored historical inventory contains 20 NAM and 20 IR entries.
Neither PRST records nor this inventory contain the corresponding audio files.

The bundle records actual coverage: 137 usable donor models, not every model in
the device catalogue. Missing records cannot be invented from model names alone.
The blank template is a validated copy of preset slot 105; that source slot is
not the destination of every newly exported rig.

## Separation of data

- Installed reference base: versioned inputs checked against pinned hashes.
- User library: saved musical designs and separate device adaptations.
- Personal imports and resource declarations: persistent user data retained across updates.
- Export: a new native file, with its chosen name and destination slot.

Normal GP-150 design requires no source-file selection. Advanced source imports
remain available when the user explicitly wants a different template or additional
native models. Historical NAM/IR slots require confirmation for the current device;
installation never rewrites an existing personal declaration.

No pedal hardware mutation is part of recovery or installation validation.

## Executed validation

- 113 application tests passed; one file-symlink test skipped because Windows did
  not grant that privilege. Junction and hardlink protection tests passed.
- Fresh isolated Electron launch: 200 installed references, zero personal donors,
  40 inventory entries restored automatically. Second launch: same 40 entries,
  zero restored again. UI screenshot inspected with the three workflow stages.
- Generic design and device copy survive SQLite reopen with their lineage and
  independent settings. Destination slots 0 and 199 accepted; blank slot rejected.
- Native reference archive compared byte-for-byte with all 200 laboratory originals.
