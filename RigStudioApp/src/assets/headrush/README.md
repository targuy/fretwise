# Original HeadRush artwork

322 original WebP images retrieved through GET requests from the connected HeadRush
Core Remote Editor (firmware 5.2.0.2a405ee) on 2026-10-24 at the user's request.
All requested module, amplifier and cabinet illustrations were available.

Files are copied unchanged, with SHA-256, source path, byte size and firmware in
`manifest.json`. Identical image bytes share one local file. Graphics belong to
HeadRush; they are not original RigStudio artwork.

Mapping follows the original Remote Editor:

- Module catalogue: `/files/Evil/Web/Blocks/img/<module without trailing 2>.webp`.
- Amp/ReValver Amp with explicit Type: `Amp/<Type>.webp`.
- Cab/ReValver Cab with explicit CabType: `Cab/<CabType>.webp`.
- CloneType 0/1: Amp Clone; 2: Pedal Clone.

No inferred amp model or file selection is introduced by artwork. Unspecified
models display the original module illustration. Exact model names and resource
bindings remain in text. Bypass uses CSS grayscale; stored originals are unchanged.

The images ship locally with the application and work without a connected Core.
Refresh command (read-only, matching firmware required):

```powershell
pixi run node scripts/snapshot-headrush-art.mjs <headrush-host>
```
