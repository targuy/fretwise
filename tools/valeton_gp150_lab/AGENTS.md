# GP-150 offline laboratory

This subtree is an independent utility explicitly requested by the user. Its own
Pixi manifest and package are intentional exceptions to FretWise CLI placement.
Use this manifest, its lockfile and the parent Git repository; never create a nested Git repo.

- No USB, MIDI, pedal network connection, firmware update or device write.
- Do not launch Valeton Suite or load its DLLs into a process. Analyze files as data.
- Internet access is permitted for documented tool downloads and source research.
- Do not import FretWise or change its dependencies, web/backend, M5 or HeadRush files.
- Preserve original samples and installed software. Outputs must be new files.
- Keep proprietary binaries, extracted catalogs, personal exports and decompilation in
  ignored `.tools/`, `samples/` and `reports/`. Commit code, synthetic tests and findings only.
- Distinguish local observations, external claims, hypotheses and verified format facts.
- GP-150 and GP-180 compatibility is a hypothesis until tested on native files.
- Preset format, official-editor import, hardware persistence and audio are separate evidence.
- No preset writer or claim of compatible output until relevant fields and integrity are proven.
- Prefix shell commands with `rtk`; use `rtk proxy` when raw output is required.
