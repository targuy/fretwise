# HeadRush transfer qualification — 0.3.2

2026-10-23, Core firmware 5.2.0.2a405ee.

The previous failure occurred after selecting SCRATCH: its occupied slots 3 and 4
were absent from the new plan. The worker rejected those leftovers instead of
preparing the working copy. The correction clears unused slots with readback,
pins the target GUID, and verifies all 14 slots before saving a new `#RS` rig.

Controlled hardware qualification created `#RS Test transfert 23-10` once:
Amp `82 Lead 800 100W` in slot 6; Cab `4x12 Green 25W` in slot 7.
Nine requested controls verified, no mismatches, save confirmed. After selecting
SCRATCH and reloading the saved test rig, the complete captured rig matched the
post-save capture except timestamp and CPU load. All 180 previous GUID/name pairs
remained present; one new rig was added. SCRATCH topology remained slots 3/4.
Its initial live bypass/scene state differed after reload; this is not evidence
of byte-identical source preservation. No save operation targeted SCRATCH.

Local evidence: ignored `artifacts/headrush-transfer-qa/` before, preview, after,
scratch-after and reloaded snapshots. Prior application uncertainty journal was
archived after inspection, without replay. Qualification used the application's
shared writer lock and journal location.

Validation: 85 TypeScript tests, 31 native tests, production build, native isolated
executable verification and Windows NSIS packaging passed. This validates the
Amp/Cab transfer and persistence scenario, not sound quality or every effect type.
