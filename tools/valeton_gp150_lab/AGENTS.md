# GP-150 offline laboratory

This subtree is an independent utility explicitly requested by the user. Its own
Pixi manifest and package are intentional exceptions to FretWise CLI placement.
Use this manifest, its lockfile and the parent Git repository; never create a nested Git repo.

- Laboratory code must not access USB, MIDI, pedal networks or write to the device.
- Native capture exception: on 2026-10-22 the user explicitly authorized operating the
  already open Valeton Suite with the connected GP-150 to create backups and controlled
  exports. Use the official UI only; preserve original presets before changes, restore
  the test slot afterward, and record actual observations separately from planned values.
  This does not authorize firmware updates, resets or direct device/protocol experiments.
- Outside that authorized UI capture, do not launch Valeton Suite or load its DLLs into
  a process. Analyze files as data.
- Internet access is permitted for documented tool downloads and source research.
- Do not import FretWise or change its dependencies, web/backend, M5 or HeadRush files.
- Preserve original samples and installed software. Outputs must be new files.
- Keep proprietary binaries, extracted catalogs, personal exports and decompilation in
  ignored `.tools/`, `samples/` and `reports/`. Commit code, synthetic tests and findings only.
- Distinguish local observations, external claims, hypotheses and verified format facts.
- GP-150 and GP-180 compatibility is a hypothesis until tested on native files.
- Preset format, official-editor import, hardware persistence and audio are separate evidence.
- No preset writer or claim of compatible output until relevant fields and integrity are proven.
- Candidate generation was requested on 2026-10-22 after capture_01. The first writer
  must restrict edits to corroborated fields of its explicit native template profile,
  preserve all other bytes, and distinguish offline candidates from editor-tested files.
  The requested next step includes official Suite import/re-export checks on the backed-up
  test slot, followed by restoration. It does not expand authorization to firmware,
  resets, arbitrary USB/MIDI traffic, or changes to unrelated presets.
- Prefix shell commands with `rtk`; use `rtk proxy` when raw output is required.

## Standalone Studio extension

The user subsequently requested a Valeton mode in the existing HeadRush Studio,
reusing its AI credentials and editing copies of full native preset exports.
This authorizes the standalone integration and an offline donor-based rig composer.
The laboratory engine remains independent of FretWise; its Pixi environment is
called through a bounded JSON bridge. Native source files remain immutable.
Composed files are candidates with provenance, not automatically device-qualified.
The Studio must not access the GP-150 or launch Suite; import is a separate user action.
