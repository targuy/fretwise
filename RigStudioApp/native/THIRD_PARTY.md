# Native device worker notices

The runtime contains CPython and selected project-owned FretWise modules.
`LICENSE_PYTHON.txt` contains the exact Python distribution notice copied during build.
`third-party/` includes the exact notices from the locked distribution packages
whose files are included, including compression, TLS and Windows runtime libraries.
`third-party/packages.json` links those notices to package versions and bundled names.
The source snapshot and its provenance are shipped with RigStudioApp source; project
code remains private under the enclosing application's UNLICENSED designation.
No NAM, IR audio files or manufacturer's executable is bundled.

The GP-150 Bluetooth adapter uses Bleak under the MIT license. Windows builds
also include PyWinRT runtime and projection packages under their MIT licenses;
Linux uses dbus-fast and macOS uses the corresponding PyObjC packages. Exact
notices from the locked wheel metadata are copied to `third-party/` during the
build, and package versions and license metadata appear in `packages.json`.
WinRT projection tables and runtime libraries are bundled explicitly so an
installed Python environment is not required. `gp150_ble.py` and
`gp150_protocol.py` and `gp150_transaction.py` are project-owned implementations, hashed as source inputs
in the build manifest. No GPL GP-150 editor implementation is embedded.

PyInstaller packages the Python interpreter; users do not install Python or Pixi.
Its GPL exception permits distributing generated bundles under the application's
license, subject to the licenses of bundled dependencies:
https://pyinstaller.org/en/stable/license.html

Builds are host-specific. Windows builds the Windows worker; macOS must build its
own architecture and sign/notarize its application and embedded executable:
https://pyinstaller.org/en/stable/operating-mode.html

`provenance.json` identifies original module hashes, parent revision and dirty input
status. Namespace-only initializers prevent importing unrelated score parsers.
Business source files remain byte-for-byte identical except three documented
prefix checks in `plan.py`/`pusher.py`: `#RS ` is accepted alongside `#FW - `.
The worker restricts new creation to `#RS ` and legacy updates to the exact GUID
already recorded in its local binding table; SCRATCH is never saved in place.
`scripts/snapshot-native.py` declares the exact adaptations, while provenance
retains both original and destination SHA256. No runtime monkeypatch is used.
Two lightweight dependencies, `history.content_hash` and `dossier.DossierError`,
retain the exact original symbol text with minimal imports. Provenance records
their original file hashes, source line ranges and selected-symbol hashes.
`build-manifest.json` records versions, lockfile hash and bundled file hashes.
This gives reproducible inputs and traceable outputs, not a bit-identical build claim.
