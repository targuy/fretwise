# RigStudio 0.3.7 — Localized automatic rig title

The new-rig action already translated its initial title, but switching language retained
the French title of a draft created before the switch. The editor now tracks automatic
title provenance by draft ID and updates it on locale changes, including language rollback.
Naming the rig, loading another rig or saving successfully ends automatic naming.
Blocks, draft identity, dirty state and stored user names remain unchanged.

Validation on Windows, 2026-10-23:

- 158 application tests passed, no failures, one existing Windows symlink skip.
- TypeScript and production build succeeded.
- Actual Electron smoke: automatic draft title follows all seven languages; New Rig
  uses the active language. A manually entered `Nouveau rig` remains unchanged after
  switching to English. Existing draft/settings preservation checks also passed.
- Test data isolated under `artifacts/`; no paid AI request or hardware write.

Installer: `release/0.3.7/RigStudio Setup 0.3.7.exe`.
SHA-256: `bd7ac3cd6a2348dc7e466ca8bea097950609960386f8d42ee2b202d48f0658d2`.
Packaged version 0.3.7, 79 native file hashes, 200 GP-150 reference presets and 40
inventory entries verified after packaging.
Existing personal application sessions are left open to preserve unsaved work.
