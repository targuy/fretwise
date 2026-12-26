# Matériel & Logiciel

The approved October 25, 2026 mockup consolidates Mes appareils and PC · REAPER.
Implementation starts from `fdd18353` (0.4.27): installed Electron and renderer
bundles matched that release. The original working directory held older 0.4.17
development, so changes are isolated on `codex/rigstudio-hardware-software`.

## Ownership

| Workspace | Responsibilities |
| --- | --- |
| Mes rigs — rigs and presets | Conception, source association, adaptation, chain editing, undo, local save, export, contextual send |
| Mes rigs — REAPER | Projects, source preset selection, creation, FX/parameters, scenes/MIDI, monitoring, save |
| Matériel & Logiciel | Connections, observed/declared inventories, resource management, transfer preparation and results |

Nouveau rig offers a generic/device rig, a REAPER project, or a TONE3000 rig from
a native `.t3kpreset`. No empty synthetic native preset is created. Cancelling
import preserves the open document. REAPER creation retains its dirty-project
switching guard and starts with monitoring disabled.

HeadRush connection settings move here; Settings links to the same controls.
GP-150 bank maintenance moves here. Per-rig PRST source association remains in
adaptation because it affects that document's export. Send and upload/delete
shortcuts select the destination and section without replacing the open rig.

## State and device guarantees

`ReaperWorkspace` has `full`, `rigs`, and `equipment` presentation modes. One mounted
instance preserves project snapshots, parameter drafts, selected source and pending
operations. `ValetonBluetoothPanel` has `all`, `connection`, `content` and `transfer`
sections; hidden sections stay mounted, including upload/delete controls.

Device commands, native codecs, source vaults and the REAPER bridge are unchanged.
Stored inventory is labeled as remembered. HeadRush declarations remain distinct
from file detection. GP-150 file indexes remain distinct from preset slots.
Backups, verification reports and uncertain-result recovery remain accessible.

## Validation

TypeScript/build, full TypeScript suite, seven-language coverage and isolated
Electron scenarios cover navigation, REAPER, settings, resources and GP-150
read/save/restore/upload/delete. UI checks use mock IPC and isolated user data;
they do not qualify physical device behavior or audio.
