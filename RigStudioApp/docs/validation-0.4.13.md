# RigStudio 0.4.13 — library management

User request: manage the local library and delete unwanted elements.

The Library page lists saved rigs and NAM/IR references with search, type filters,
multiple selection and explicit named confirmation. Resources referenced by any
surviving rig (including bypassed blocks) cannot be deleted. Generic rig removal
preserves its adaptations and historical provenance. Unsaved rig edits require
the existing discard confirmation. Device content, audio files, exports and
bundled equipment catalogues are outside the deletion scope.

The main process validates all IDs and publishes deletion atomically. Resource
tombstones prevent installation seed data from resurrecting deleted references
on restart or a newer manifest; explicit reimport clears the tombstone.

## Verification

- Full suite: 279 tests, 278 passed, 1 skipped, 0 failed.
- Seven-language translation coverage: no missing or invalid messages.
- Isolated Electron UI: search, selection, named confirmation, cancel preserves
  fixture, confirmed deletion persists; zero attempted network requests.
- UI evidence: `artifacts/workbench-ui-d6ec49e8-0b46-4350-b261-ff20665804fc/`.
- Logs: `artifacts/tests-0.4.13.log`, `artifacts/ui-0.4.13.log`.
- Windows package log: `artifacts/package-0.4.13.log`.

No personal library records were deleted and no hardware was modified. Installer
delivery does not imply installation on the user's machine.
