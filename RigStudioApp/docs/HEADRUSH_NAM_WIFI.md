# NAM transfer over HeadRush Wi-Fi

In **NAM3000**, download the selected model, then use **Installer ce NAM**.
The same action is available in a saved local NAM's resource sheet. Choose
**HeadRush · Wi-Fi**, name the destination, inspect the preview, then send.
The Core connection must allow writes. Save resource-sheet edits first.

The qualified target is HeadRush Core firmware `5.2.0.2a405ee`. The native method
was observed in the shipped Remote Editor and confirmed by the device schema:

```text
POST /api/v1/object-method/Evil/API/Tone3000/downloadModelToDevice
{"arguments":[modelId, publicModelUrl, destinationNameWithoutExtension]}
```

The device imports to `Neural Amp Modeler/Tone 3000/<name>.nam`. The directory is
native and already accepted by RigStudio's resource policy and binding compiler.
It does not require placing a file into User. `files.LoadedClone` contains the
exact verified logical path, including the directory and extension.

## Transfer contract

- Source must be a retained, validated A2 NAM from TONE3000. Resolve the original
  model again and compare its SHA-256 and bytes to the local immutable vault.
- Pass only the strictly allowlisted public storage URL to the HeadRush. Never
  pass a user token, account secret, authenticated API download route, or local path.
- Verify firmware, native schema, device identity, current patch, rig catalogue,
  existing file names and connection revision. Name collisions refuse overwrite.
- Preview expires after five minutes and can only be used once. Apply rechecks
  the source and device, writes a durable pending record, then sends exactly once.
- Success requires a native success reply, the expected new index entry, unchanged
  other entries, and unchanged existing rigs/current patch. Save the confirmed
  binding before completing the pending record.
- After an ambiguous reply or failed catalogue persistence, **Vérifier un envoi
  interrompu** reobserves the index and repairs the binding without resending.
  An absent file keeps the operation unresolved; no automatic retry is offered.

Resource transfers and rig writes share an application-level lock. Closing the app
is blocked during an active write and catalogue finalization. Successful transfer
invalidates previous rig previews; a subsequent rig preview rechecks the inventory.

## Verified evidence and limits

On 26 October 2026, the real Core `HeadRush Core_3570` imported the 295,867-byte
JCM800+V30 model through its public TONE3000 HTTPS URL. A fresh connection found
`Neural Amp Modeler/Tone 3000/RS WIFI JCM800 20261026191016.nam`. The supplied
bytes matched the already retained local SHA-256; existing rigs and patch were
unchanged. An offline compiler check produced that exact `LoadedClone` value.
Ignored evidence: `artifacts/headrush-wifi-nam-public/proof.json`.

An earlier attempt to serve the local NAM from a transient HTTP server on the PC
expired with HTTP 504 and no file request received. No arbitrary local-file LAN
upload is claimed or exposed. The working TONE3000 route does not require opening
the Windows firewall. NAM bytes stored on the pedal are not downloadable through
a qualified endpoint, so index confirmation does not prove binary readback or
sound quality. Physical loading and listening are separate checks.

The integrated uploader and destination service were then exercised against the
same Core with `RS NAM3000 JCM800 V30.nam`. The real import, catalogue save,
pending-journal completion and exact compiled `LoadedClone` all passed. The
retained JCM800 resource and both verified destination bindings were registered
in the actual RigStudio library after a database backup; all six existing rigs
remained byte-for-byte identical as stored documents. Evidence lives under
`artifacts/headrush-integrated-live/` and `artifacts/registered-resource-live/`.

The full TypeScript suite passed 566 tests with two intentional skips. An isolated
Electron smoke covered both destination forms, stale-name preview invalidation,
double clicks, interrupted-import recovery without resending, catalogue bindings
and preservation of an unsaved rig draft. Fixture screenshots are UI evidence,
not additional hardware or audio qualification.
