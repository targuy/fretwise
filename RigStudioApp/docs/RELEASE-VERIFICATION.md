# Desktop release verification

`build-electron.mjs` writes `dist-electron/build-provenance.json` after bundling. It records
the application version, Git commit, dirty source state, source and bundle SHA-256 hashes,
and the REAPER Lua bridge hash. Development builds may be dirty; release verification rejects
them. Commit the final sources before building the distributable.

From `RigStudioApp`, after the normal locked Pixi native/application build and NSIS packaging:

```powershell
rtk pixi run node --test tests/release-payload.test.mjs
rtk pixi run npx tsx --test tests/tone-reaper.test.ts
rtk pixi run node scripts/verify-release.mjs
```

The release verifier checks the current commit and source hashes against the packaged
provenance, packaged assets against compiled output, PC navigation and REAPER IPC, the Lua
bridge, and native worker hashes/source inputs. Version 0.4.19 requires
`reaperCreateFromToneRig` in both main and preload, plus the Lua `loadTonePreset` command;
matching hashes alone cannot qualify an older bridge without native TONE rig loading.
GP-150 resource deletion from 0.4.18 must
remain present in both IPC and native build inputs. A green result writes
`artifacts/release-<version>-proof.json`; it does not claim installation or audio qualification.
The installed verifier repeats the same TONE transfer checks. Native preset identity,
edited settings and embedded NAM/IR persistence require their separate host qualification;
static bundle checks and fixture tests do not replace it.

After installation, compare the installed application with the verified release:

```powershell
rtk pixi run node scripts/verify-installed.mjs --installed-root "C:/Users/benoit/AppData/Local/Programs/RigStudio" --release-directory "release/0.4.19" --expected-git-sha "<full-tested-commit>"
```

Both paths are explicit. This command reads application files only and writes
`artifacts/installed-<version>-proof.json`. It never starts/stops a process, runs an installer,
opens a database, or reads settings/credentials. It compares every file in `win-unpacked`
against the installation. Extra installer-created files, such as the uninstaller, are allowed.
Installed-file parity is separate from a running-application or audio test.

To record the existing 0.4.18 installation before backup/update, use its existing full release
directory and `--baseline`. This permits older packages without application provenance or
REAPER, while still verifying native hashes and GP-150 deletion:

```powershell
rtk pixi run node scripts/verify-installed.mjs --baseline --installed-root "C:/Users/benoit/AppData/Local/Programs/RigStudio" --release-directory "D:/DocumentsBenoit/pythonProject/fretwise-gp150-upload-0417/RigStudioApp/release/0.4.18"
```

The baseline proof is named `installed-0.4.18-baseline.json` and cannot certify the new PC
release. Preserve that installer, proof and application backup until the update is verified.
Personal libraries live separately under `%APPDATA%/RigStudio`; a Codex/MSIX-launched process
may also use the package's virtualized `LocalCache/Roaming/RigStudio`. Back up and compare the
actual data locations separately. For a packaged test, use an explicit isolated
`RIGSTUDIO_DATA_DIR`; packaged `--smoke` is disabled. Never terminate unrelated personal REAPER
instances to test the RigStudio-managed host.
