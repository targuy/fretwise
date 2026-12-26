# Valeton GP-150 module artwork

Original Valeton Suite PNGs, copied unchanged at the user's request on 2026-10-24.
Reference: `Capture d'écran 2026-10-24 115912.png` supplied by the user.
Local source: `Valeton Suite/data/flutter_assets/assets/image/gp-150/`.
Hashes, dimensions and file sizes are recorded in `provenance.json`.

These are Valeton graphics, not original RigStudio illustrations. They represent
module families, not individual amplifier or effect models. RigStudio keeps the
exact native model, settings, capture name and location visible separately.

`NAM_on/off.png` corresponds to native module 3 (legacy `N->S`); do not use the
older `sc150` artwork. `cab150` represents module 6, including IR loading.
Native module order differs from the screenshot's chain order (NR is module 5).

Vite bundles the 24 images into the installed application. No network or Valeton
Suite installation is needed at runtime. On/off artwork follows bypass state;
empty `None` models always use the off artwork.
