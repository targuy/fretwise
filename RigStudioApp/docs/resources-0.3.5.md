# NAM/IR catalogue and resource-first design — 0.3.5

The resource database separates four facts: catalogue identity, a retained local
file when imported, acoustic role, and installation declarations per device.
AI selection is a separate preference, not proof of installation. Legacy resource
records remain readable; explicit roles override historical metadata.

Roles are amp, cab, amp_cab and unknown. Neither a filename nor an unverified
historical slot establishes the role or current installed bytes. Confirmed
compatible selections take priority in sound, genre and song requests and device
adaptation. An internal amp/cab fallback must explain the applicable alternatives
it considered. This policy expresses the user's preference, not an audio benchmark.

The generator and export paths reject an active amp_cab capture with another
active cabinet/IR, and a known NAM amplifier stacked with a native amp. Disabled
blocks remain editable. AI opt-out does not remove an existing manually selected
resource from a saved rig. New automatic choices require known roles and valid
installation declarations for the destination.

Local import copies bounded NAM/WAV files to an app-owned hash-addressed vault,
without mutating their originals or installing them on hardware. WAV container
checks and NAM JSON parsing do not certify compatibility with each device. Local
reimports retain the user's classification, AI preference and installation data.

TONE3000 native exports still preserve the captures and topology of their source
preset. A catalogue installation checkbox cannot authorize replacing opaque embedded
captures. The UI must distinguish confirmed installations from entries to verify.

## Validation on Windows, 2026-10-23

- Complete TypeScript test suite: 139 passed, no failures, one existing Windows
  symlink-privilege skip. Tests cover migration, immutable copies, corruption
  recovery, slot conflicts, role semantics, selection priority, retained-resource
  multiplicity, native GP-150/HeadRush compilation, and simulated AI providers.
- Electron UI exercised with a dedicated database under `artifacts/`: checkbox
  saved then restored, filters returned 20 NAM and 20 IR, role and installation
  saved through the form, confirmed file displayed under its device. The original
  resource record was restored. Screenshots inspected for catalogue, form and devices.
- The resource UI smoke rejects all hardware transport requests. No paid AI call
  or hardware write was used to qualify this release. Native worker isolation was
  verified with empty PATH and missing external Python paths.
- User library and open installed-app drafts were not changed. Physical device
  compatibility and listening quality remain distinct from these software checks.
- Windows installer built as `release/0.3.5/RigStudio Setup 0.3.5.exe` (131553214 bytes).
  SHA-256: `4f99a18e4cbcb3ff572c575825f585dbc07210d16c2d0e8487721a1bed1d4048`.
  Packaged version checked, all 79 native manifest files verified, 200 GP-150
  references and 40 inventory records loaded from the actual packaged resources.

Reproduce the UI check after `pixi run build`: set `RIGSTUDIO_DATA_DIR` to a fresh
subdirectory of this project's `artifacts`, set `RIGSTUDIO_SMOKE_VIEW=resources`,
clear `ELECTRON_RUN_AS_NODE`, then run `pixi run start -- --smoke`. Evidence is
written to `artifacts/resources-ui-smoke.json`, `resource-modal.png`,
`resource-devices.png` and `desktop.png`.
