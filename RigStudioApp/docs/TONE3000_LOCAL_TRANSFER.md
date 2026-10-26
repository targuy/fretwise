# Local NAM/IR transfer into the TONE3000 software

The resource transfer action publishes a **new self-contained single-model preset**,
then retains the original model, metadata JSON, and available original raster image
beside it. It never replaces the active plugin chain or an existing user preset.
This action is separate from editing an imported source preset: existing source-based
rig editing still preserves its original captures and topology.

## Supported path

The [official plugin guide](https://www.tone3000.com/guides/tone3000-plugin)
documents two local entry points:

- NAM A2/IR WAV files or folders can be loaded through **Load File / Load Folder**
  or drag and drop. There is no documented auto-scanned local model catalogue.
- A self-contained `.t3kpreset` can be copied directly into the user **Presets**
  directory. Reopening the plugin window refreshes **Your Presets**.

User application directory supplied by Electron main:

| Platform | Directory |
| --- | --- |
| Windows | `%APPDATA%/TONE3000` |
| macOS | `~/Library/Application Support/TONE3000` |
| Linux | `~/.config/TONE3000` |

The `.t3kpreset` is written directly under `Presets/`, without a subfolder.
Original dependencies are retained under `RigStudio Imports/<new-id>/`:
`model.nam` or `model.wav`, `metadata.json`, and `image.png/jpg/webp` when retained.
Neither TONE3000 credentials nor private session state are copied.

## Native format and metadata

The new preset uses the existing bounded JUCE/TONE3000 codec and the public
schema version 1. Its mono `ChainSnapshot/ChainBlocks/ChainBlock` has the source
model in `ModelCache/CachedModel.data`, with the exact source SHA-256 unchanged.
The model ID matches `activeModelId`; the `toneJson` includes the source title,
description, creator, license, gear role, tags/makes, and canonical source URL.
The model URL points to the verified retained local copy as a fallback. Master
controls are omitted from `Params`, which the official loader restores to defaults.

Relevant official implementation:

- [Preset framing](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/PresetFile.cpp)
- [Preset loading and default controls](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/ProcessorPresets.cpp)
- [Block and ModelCache serialization](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/ProcessorState.cpp)
- [Chain restoration](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/src/ProcessorHistory.cpp)
- [Local model contract](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/docs/local-models.md)
- [Image behavior](https://github.com/tone-3000/tone3000-plugin/blob/main/plugin/ui/widgets/ToneImage.cpp)

The original image bytes are retained locally. For catalogue tones, `toneJson`
keeps only the original public image URL; the photo is **not embedded in the
preset** and native photo display can need network access. The official UI uses
a gear icon for synthetic local tones. No offline photo-display guarantee is made.

NAM acceptance conservatively follows the A2 Full/Lite 48-kHz detector at
[NAM Core commit 1f42f885](https://github.com/sdatkinson/NeuralAmpModelerCore/blob/1f42f88535884450104b8711d7595019afa0495b/NAM/wavenet/a2_fast.cpp),
including the fixed kernel/dilation/activation profiles and expected finite
weight counts. A SlimmableContainer is accepted only when every submodel passes.
Unknown architectures are refused rather than labelled compatible. Local source
files are limited to 50 MiB, matching the plugin's documented local import limit.

## Publication contract

`Tone3000LocalTransfers` owns short-lived, one-shot preview/apply plans. It checks
the source vault hash, metadata/image integrity, destination, and source revision
again at apply. The preview creates no preset. Apply writes a unique dependency
directory, verifies copied bytes, and publishes a unique preset using exclusive
file creation. Symlink ancestors and destination collisions are refused. Only
this call's known temporary files may be cleaned up after a failed copy.

The returned binding confirms that a preset file was published and reread. It
does **not** claim that the running plugin selected it or that audio was heard.
Its `fileName` contains only the preset basename, as required by the resource
store; the full destination stays in `metadata.tone3000LocalInstallation.presetPath`.
`loadedVerified` and `audioQualified` remain false. The UI explicitly asks the
user to close/reopen the plugin window and choose the new preset.

## Validation, 26 October 2026

Five focused automated tests cover the complete model/metadata/image copy, native
roundtrip and embedded model identity, preservation of old presets, one-shot and
expiry behavior, changed sources, collisions, symlink ancestors, and malformed
A2 profiles. TypeScript checking passes.

The actual JCM800+V30 A2 used for the HeadRush Wi-Fi experiment was published
first in an isolated application directory, then additively into the installed
TONE3000 user preset directory. The original 295,867-byte NAM hash was unchanged.
The 53,807-byte JPEG and metadata were verified. All three pre-existing user
presets retained their hashes; the installed directory gained one new preset.
The observed standalone executable version was `0.0.12`.

Ignored local evidence: `artifacts/tone-local-research/{isolated,installed}-proof.json`.
Native plugin loading, DSP behavior, and audio listening require separate runtime
qualification; file publication and codec roundtrip alone do not establish them.
