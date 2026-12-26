# RigStudioApp implementation contract

User report 2026-10-27: authenticated TONE3000 keyword search fails on official
slugs with repeated hyphens. Accept those canonical paths while preserving the
HTTPS/domain/credential/query/fragment checks and final numeric tone identity.
One legitimate official slug must not reject an otherwise valid result page.
Reuse the existing OAuth session; package, install and verify the corrected search.

User request 2026-10-27: audit NAM/IR files across local musical folders, native
software caches and connected equipment. Recover originals into one managed
Documents/RigStudio/Bibliotheque copy per SHA-256, without deleting sources or
merging byte-distinct variants by name. Show dated locations and proof strength.
TONE3000 recovery requires explicit source/model identity; changed bytes remain
variants. Device indexes prove names/slots, not binary equality. Offline/partial
indexes cannot establish absence. Back up the catalogue before auditing;
persist changes atomically. See docs/RESOURCE_LIBRARY_AUDIT.md.

User request 2026-10-27: inspect exact NAM bytes and TONE3000 author descriptions
for physical calibration and explicit gain instructions, then update existing
library rigs and handle all future NAM imports. Preserve source provenance,
manual settings, model bytes and captured knob settings. Prefer the native
HeadRush calibration control to an invented dBu trim. Reject ambiguous units,
conflicts, unlinked model variants, unknown host reference and unqualified
GP-150 Gain/VOL conversions. Never compound correction or normalization. Keep
verified rollback snapshots before automatic library changes; defer open editor
drafts. HeadRush is also the owner's USB audio interface for PC without onboard
effects; its USB reference cannot be guessed from output-line specifications.
See docs/NAM_GAIN_CALIBRATION.md for qualification and limits.

User request 2026-10-27: show the current package version discreetly in the
sidebar, without duplicating a hard-coded release number. Reuse the configured
TONE3000 session automatically at startup, on window focus, on resume and before
authenticated reads. UI status also recovers when the network returns. A public
application identifier alone cannot authorize a user; disconnected/revoked
accounts still require the provider's authorization. Never start a new browser
login automatically. Package, install and launch the verified desktop update.

User request 2026-10-26: repair ambiguous TONE3000 authentication and reuse the
saved account without repeatedly requesting login or the public key. A stored
credential is not a connected account: only a bounded successful GET /user can
qualify the connected state. Refresh OAuth before expiry and after one rejected
access token, share concurrent refresh/verification, and maintain the session in
main while the app runs. Network/429/5xx failures preserve credentials and show
offline status. Revoked refresh grants require explicit reauthorization, never
an automatic browser login. A newly exchanged device token must also pass /user
before reporting connected. Catalogue and Settings share the same public states.
Keep keys in advanced settings, require deliberate replacement, reject public
keys/emails as user tokens without damaging a healthy session, and preserve the
existing encrypted credential format. See docs/TONE3000_SESSION.md.

User request 2026-10-26: complete NAM destination transfers after a native Wi-Fi
HeadRush download was observed. NAM3000 and retained NAM resource sheets expose
an explicit preview and one-shot transfer. HeadRush resolves the original public
TONE3000 model, verifies its bytes against the local vault, downloads through the
qualified native method, then confirms the exact Tone 3000 index path. Persist
that path as the HeadRush binding used by LoadedClone. Never touch an existing rig
during resource transfer, overwrite a capture, send account credentials to the
pedal, or replay an ambiguous download. Preserve a durable pending marker until
index recovery and catalogue persistence complete. App shutdown and concurrent
hardware writes remain guarded across persistence. Local arbitrary-file LAN
upload remains unavailable until independently qualified.

The TONE3000 software receives a new self-contained mono .t3kpreset through its
documented user Presets directory. Embed the exact validated A2 model, retain the
source information in toneJson, and preserve model/JSON/original image copies
under RigStudio Imports. Existing presets and current plugin chains are untouched.
Bindings store only the preset basename; full paths and installation evidence stay
in metadata. Installed and reread files do not prove selected native plugin state
or audio listening. See docs/HEADRUSH_NAM_WIFI.md and docs/TONE3000_LOCAL_TRANSFER.md.

User request 2026-10-26: manage TONE3000 account access in Settings. Keep the
publishable client identifier in local application configuration and OAuth tokens
in OS-encrypted storage, never in renderer state or source control. Device OAuth
uses only client_id and scope (the live endpoint rejects locale). Support explicit
disconnect without silently recovering legacy credentials. URL inspection separates
authenticated API data from public HTML metadata and explicit public storage links.
Never execute page scripts or guess private endpoints. Model downloads re-resolve
the selected identity in main, validate bounded NAM/WAV bytes, retain SHA-256 copies
and creator/licence provenance, and preserve existing user classifications and
device declarations. Public availability does not establish device compatibility.
See docs/TONE3000_ACCESS.md for live anonymous NAM/IR evidence and limitations.

Follow-up 2026-10-26: replace mandatory URL entry with keyword search in NAM & IR.
Use the official authenticated search endpoint, A2 for NAM and no NAM architecture
filter for IR, ten results per explicit request and at most five requested pages.
Queries may originate from musical/AI research but remain editable; no new paid
AI call or automatic model selection occurs. Preserve distinct search, model
inspection, download and target-compatibility evidence. An empty HTML search shell
does not establish zero matches. The user's account returned HTTP 200 for all
three tested keyword queries; source totals and examples are documented.

Further request: NAM3000 opens a complete graphical TONE3000 catalogue, with
original images, capture-type filtering (including single amp+cab NAM captures),
sorting and explicit model selection. Downloads retain original model bytes,
public metadata JSON and original raster image in separate hash-addressed vaults.
Complete export creates a new folder without replacing existing files; absent
or failed images remain explicit. A live authenticated amp+cab run and isolated
IPC/UI export checks complement codec and safety tests. Never infer hardware
installation or listening quality from catalogue type or successful download.

User request 2026-10-25: merge Mes appareils and PC · REAPER into Matériel & Logiciel,
using four compact destination panels and the existing charcoal/olive/gold UI.
Preserve installed 0.4.27 behavior, including TONE3000-to-REAPER creation. Mes rigs
owns conception, editing, adaptation, project creation and saving; the destination
workspace owns connections, inventories, resources and transfers. Keep one mounted
REAPER workspace and GP-150 controller across navigation. New rig offers generic,
REAPER and TONE3000 source-preset workflows. See docs/HARDWARE_SOFTWARE_WORKSPACE.md.

User request 2026-10-25: prevent malformed NAM/IR resource identities after the
Interstate Love Song provider response transposed 83db/83bd in an installed
JCM800 ID. Use request-local short aliases, constrained resource choices and
exact local resolution for selected blocks, alternatives and resource decisions.
Never fuzzy-match a name or identity. A single shared correction budget may fix
only invalid resource reference fields, preserving all blocks, settings, order
and valid captures; no new search or regeneration of successful variants.
Revalidate installation, eligibility and bindings, count every provider attempt,
and distinguish invalid provider references from absent files. Preserve complete
catalogue coverage and existing canonical stored rigs. See docs/AI_RESOURCE_IDENTITIES.md.

User request 2026-10-25: reduce AI cost without reducing the catalogue or rig
quality. Preserve all eligible models, parameter contracts, musical evidence,
validation, configured model and output budget. Separate stable catalogue context
from the changing request for supported provider caching; reuse complete recent
research only for the same musical subject. Record local estimated USD cost per
user action, including variants, corrections and rejected attempts. Missing usage
or unknown pricing must remain explicitly unknown, never silently zero. Prepare
version 0.4.25 with offline tests and verified installer provenance. See
docs/AI_COST_OPTIMIZATION.md for implementation, accounting and proof boundaries.

User request 2026-10-25: native Valeton model icons must have a transparent
exterior instead of the navy screenshot background. Use the original matching
Suite PNGs without repainting or changing native identity. Preserve transparent
module fallbacks and unrelated reference/HeadRush artwork. Record exact native
source hashes and retain previous screenshot provenance. Guard against screenshot
regeneration reintroducing opaque backgrounds. See docs/VALETON_ART_TRANSPARENCY.md.

User request 2026-10-25: all musical-reference illustrations must share the same
flat-color family: recognizable silhouettes, consistent dark outlines, simple
controls and no photographic cloth/metal/wood texture or realistic shading.
Review every final thumbnail, including the historical 28 references and manual
illustration choices; metadata style labels alone do not qualify appearance.
Preserve all illustration keys, source aliases, equipment identities and native
device artwork. See docs/REFERENCE_ICON_STYLE.md for prompts and visual evidence.

User request 2026-10-25: musical references display the real manufacturer's brand
and physical model from published model lists, without native year prefixes or
HeadRush/Valeton aliases. Keep meaningful product numbers, channels, circuit
families and modifications. Original software effects retain their actual author;
never invent physical hardware for them. Native device catalogues keep their
original names and artwork. Generic illustrations remove misleading HeadRush
branding. Display corrections preserve every persisted reference ID, parameter
contract and source alias used to read existing rigs and search the catalogue.
The frozen source-to-reference associations live in src/reference-catalog-ids.json.

User request 2026-10-25: the generic musical catalogue must contain at least the
union of unique Valeton and HeadRush sound models. The HeadRush browser and AI
palette omit an exact trailing " 2" identity whenever its unsuffixed original is
present. Orphaned second identities and distinct V2/model names remain available.
Historical native identities remain importable and exportable for existing rigs.
Derive the generic catalogue from the bundled
catalogues independently of owned devices, installed resources and PRST donors.
Expand individual amp/cab selector choices; collapse repeated HeadRush slots and
identical Valeton PRE/DST identities. Merge physical references only through
documented identities, preserving revisions, channels and model suffixes such as
6505+. File-loader slots and empty modules are not additional sound references.
Retain all historical generic IDs and their parameter contracts. New relative
musical controls are intentions, never native export mappings. Preserve source
coverage and provenance, keep the entire eligible union in AI context, reuse
generic illustrations, and count the actually displayed equipment after filters.
Once shipped, generic IDs are persisted identities. Future changes to documented
alias tables require retaining old IDs or an explicit compatibility migration.

User correction 2026-10-25: native HeadRush Amp/ReValver Amp and Cab/ReValver Cab
are collection headers, not individual equipment. The browser must show a flat
card per exact Type/CabType choice, searchable and filterable by category, with
the corresponding artwork and explicit selection retained on add/replace/save.
Keep native equipment IDs and historic secondary slots compatible. No synthetic
folders are added. File players expose a bounded read-only flattened listing of
their actual native collections, with observed names/timestamps separated from
audio contents and qualified resource bindings. Browsing never loads a model,
reads audio, creates a resource, confirms a binding or changes the device rig.


User brief 2026-10-23 is the product specification. Standalone Electron + React/TypeScript,
SQLite via sql.js in main process. Portable domain/UI; mobile requires a Capacitor storage/native
adapter later. No installed Python or FretWise service is required: the HeadRush core runs
as a bundled executable over JSONL stdio. Build dependencies are locked in Pixi.

0.4.19, user request 2026-10-24: deliver the REAPER workspace in the installed
desktop application, together with existing GP-150 features. Native TONE3000 rigs
can be imported in the PC workspace or sent from the editor with unsaved settings.
Compose new uniquely identified native presets from immutable retained sources;
preserve embedded model bytes and require the plugin's actual active preset ID
and name to match before reporting successful loading. Native program labels alone
are insufficient proof. REAPER owns audio, plugin state and MIDI scene execution;
RigStudio owns an isolated host configuration, local project library and controller.
The packaged application carries Git/source provenance, and installed binaries are
compared against the verified release. See docs/REAPER.md for the bridge contract
and distinction between host validation, persistence and physical audio/MIDI tests.

User request 2026-10-24: implement direct GP-150 Bluetooth discovery, inventory,
preset reading and an explicitly confirmed temporary rig test. The test must back
up the exact stored target slot and selected preset before any mutation, verify
the compiled candidate by stored and selected readback, then restore both original
slot bytes and selection. Unknown or unsaved state refuses mutation. A durable
global GP-150 pending marker blocks later tests after uncertain restoration, even
if the pedal randomizes its Bluetooth address after reboot. NAM/IR deletion was
outside that initial scope and is added separately in 0.4.18 below. Firmware and
factory-reset operations remain outside scope.
Bluetooth lives in the bundled native worker, uses locked Bleak, and does not
depend on the legacy Studio or Valeton Suite. Real observed file inventories are
separate from user-declared NAM/IR metadata; reading must not overwrite that data.
The UI must keep the user waiting throughout a device operation and prevent normal
application shutdown during a write/restore transaction. Packaging, simulations,
radio discovery, protocol replies, full preset readback and audio qualification
remain distinct evidence levels; never describe a transport ACK as a saved rig.

0.4.18, user request: delete one explicitly chosen NAM/IR/SnapTone file from the
GP-150, including removal of test SnapTone `RS SNAP TEST` in slot 51. Preview reads
all 200 stored presets, saved current buffer and complete inventories, retaining
active and bypassed dependencies; also warn about surviving local rigs. Never
delete without a recoverable immutable resource copy from a previous verified
upload or a user-attested original. No remote binary-download claim. Bind the
single-use confirmation to kind, slot, observed name, backup hash, device state
and local-library revision. Refresh before mutation; use the same exclusive BLE
lock, shutdown guard and global pending marker as preset and resource uploads.
Send deletion once, then verify the exact slot is empty and all other resource
entries, 200 preset bytes and current state remain unchanged. On uncertain result,
attempt at most one restore from the accepted copy; retain evidence and block
new writes if restoration or journal finalization cannot be established. Never
rewrite dependent rigs, remove source files/library metadata or other-device
installations. A successful deletion invalidates only the target installation.
Protocol qualification distinguishes static manufacturer/corpus proof, real
SnapTone deletion and simulated NAM/IR deletion until individually exercised.

0.4.17: upload local NAM/NAMB, WAV IR and CLO/VTSI SnapTone resources from NAM & IR
or the connected GP-150 panel. Source files and prepared derivatives are immutable
and hashed. Native names, resource namespace and destination are explicit. Scan all
200 stored presets, including bypassed references, and the saved active buffer;
also show local library dependencies. No free-slot assumption from an incomplete
scan. A ten-minute, single-use preview binds device, source and prepared hashes,
slot, name, inventory, preset hashes and local-library revision. Changed evidence
requires a new preview. An occupied slot needs either a prior RigStudio upload copy
or an original file explicitly attested by the user; a PRST is never an audio backup.
Recheck and durably archive before writing, share the global GP-150 pending guard,
never retry a candidate, and attempt at most one rollback to the accepted original.
Successful verification is DONE plus fresh exact name/slot and unchanged surrounding
preset/inventory state; it is NOT binary audio readback. No resource download or
delete command was exposed in 0.4.17. In particular QUERY operation 3 with upload opcode 1040
can mutate firmware 1.1.1 and MUST NOT be probed as a read operation.
NAM conversion is restricted to the corpus-verified A2 Lite profile; WAV conversion
uses the explicitly previewed Suite-observed mono/44.1kHz/24-bit/683-sample profile,
not a claim of unchanged sound. SnapTone is existing VTSI only, not NAM training.
Unreadable device names keep their raw escaped evidence and occupied state, are
excluded from confirmed associations, and no longer break the complete inventory.

0.4.16: integrate direct GP-150 saving in the rig workflow alongside local-library
saving and file export. Never preselect a destination; show pedal preset 001..200
and protocol index 0..199 together beside the final save action. A complete fresh
inventory synchronizes installed resources and preset names atomically in SQLite.
NAM 1..20, IR wire 0..19 / rig 1..20, and SnapTone 1..100 are separate namespaces.
Absent installations become unconfirmed; descriptions, local files, rig references
and other-device bindings survive. Truncated names are observation evidence, never
proof of identical audio bytes. SnapTone appears as its own resource kind and remains
excluded from automatic rig generation until its player/format is qualified.
Previously observed inventory is date-stamped and never presented as a live link.
Resource-file upload was research only in 0.4.16: neither PRST backup nor a
remote name constitutes a recoverable copy of an overwritten NAM/IR/SnapTone file.

0.4.15, subsequent user request: add a separate "Enregistrer sur le GP-150" action.
Its confirmation identifies the actual native name, target slot and replaced preset.
Default name is the open rig's name, never RSTEST or a silently truncated value;
the user may choose a native-compatible name (1–8 printable ASCII characters).
Before writing, preserve the exact target and selected preset and reject uncertain
state. The original unsaved-state restriction is superseded for permanent saves by
the 0.4.38 contract below. Success requires exact stored and selected readback; the named rig
then remains saved and selected. Failure attempts one verified rollback of the old
slot and initial selection. A lost result or incomplete receipt retains the shared
persistent write gate and backup. UI distinguishes saved, rolled back and uncertain
outcomes; neither the local rig nor source PRST is changed by a hardware save.

0.4.38, user request 2026-10-27: permanent GP-150 save must not require saving the
currently edited preset on the pedal. Retain the exact edit buffer, its stored
version and overwritten target locally before mutation, then recheck them. Never
automatically persist the current edit buffer to a device slot. The existing save
confirmation explains that loading the new rig replaces the current edits while
their local recovery copy remains. Stored candidate readback stays strict. On failure,
restore and verify the target and the originally selected stored preset; distinguish
this stored-state rollback from restoration of unsaved edits. The edits stay backed
up locally; claim their return to the live buffer only after exact readback, without
automatically reuploading them. Temporary tests and resource writes keep their saved-state
requirement. Unknown or changing device state and unresolved transactions still
refuse mutation.

0.4.39, hardware qualification 2026-10-27: a permanent save verifies exact stored
candidate bytes, exact selection response and the selected slot's stored bytes.
The valid live edit buffer may differ after loading even when the device's modified
flag is false. Preserve that buffer, hash and byte differences in the report; expose
`verificationLevel: stored-preset-and-selection` and whether the live buffer matches
stored memory. Do not equate a stored-preset verification with identical runtime
parameters or sound. Permanent rollback uses the same stored-state distinction.
Wrong slots, incomplete buffers, stored mismatches and selection-response mismatches
remain failures. Temporary tests keep exact edit-buffer equality and restoration.

0.4.13: user-requested library management provides searchable selection and confirmed
batch removal of saved rigs and NAM/IR metadata. The main process validates the
entire selection and rejects resource removal while surviving rigs reference it.
Deleting a source rig never cascades to its adaptations; provenance remains.
Deletion is local to the library, never to audio files or connected devices.
Unsaved editor work uses the existing discard guard before removal.

0.4.12: tuning utilities are excluded from the generic AI catalogue, legacy design
projection and generated alternatives. The catalogue retains historical tuner IDs
for old rig compatibility, but generated output is validated against the filtered
sound catalogue. Pitch shifting and harmonisation remain eligible sound effects;
never classify them by a user-authored block name containing "tuning".

0.4.11: internal and NAM variants have equal standing and no automatic capture
priority. The user selects the preferred adaptation. Redundant or role-incompatible
comparison suggestions are explicitly excluded from decision explanations without
discarding an otherwise valid rig; the raw provider response stays archived.
Unknown models and invalid selected settings remain rejected. HeadRush typed/range
errors receive one bounded provider correction with unchanged selected topology.
Visible move controls operate on both generic and hardware chains, with dirty-draft
protection, undo and persistence. TONE3000 audio nodes can move within their original
lane segment; master controls and opaque insert boundaries remain fixed. The codec
derives boundaries from immutable source bytes, never trusting renderer metadata.
Existing TONE rigs recover display movement groups from their source vault at load.

User request 2026-10-24, detailed Valeton artwork: extract original model images from
the supplied `data/valeton-icons` sheets and bundle them with readable model names.
Native GP-150 model identities select these illustrations in catalogue, rig chains,
adaptation comparisons and export previews. Generic designs, HeadRush and TONE3000
must not use this collection. Unmatched models retain the existing module artwork;
no fuzzy image match may change an audio model or suggest an unverified equivalence.
Manufacturer references come from the existing Valeton catalogue. Personal IR labels
on screenshots are observations, not confirmation of installed file identity.

0.4.10: GP-150 generation states the one-model-per-native-module constraint in a
structured policy and permits one traced provider correction for collisions.
Compression and overdrive must coexist in separate qualified modules when possible;
the same overdrive may exist in both PRE and DST. Preserve unrelated blocks and
explain any musical compromise. Do not renumber native module identifiers or silently
drop an effect. Real user inventory repair is separate from the installer: confirmed
personal NAM slots must never become universal installation defaults.

User request 2026-10-24: GP-150 graphics use the original Valeton module pictograms
shown in the supplied screenshot. All 12 module families ship locally with on/off
artwork. Mapping uses native module identities, not translated labels; module 3 is
displayed as NAM. Graphics identify families only: exact models and capture locations
remain visible in the editor, variant comparison and export summary. No rig data or
device behavior changes with this presentation update.

0.4.3 adds original HeadRush artwork read from the Core Remote Editor. Native module
identity selects pedal graphics; explicit Type/CabType selects the corresponding amp
or cabinet artwork. Images are bundled and do not require hardware connectivity.
The native fuzz catalogue includes Tri Fuzz, Round Fuzz and Oct Fuzz, each with its
own parameter keys and labels. AI contexts expose exact keys per model; invalid
HeadRush parameter keys may trigger one provider correction, with both attempts
traced. No silent parameter aliases, dropped effects or hardware retries are allowed.

All work scoped to RigStudioApp, on codex/rigstudio-app. Preserve parent dirty files.
0.4.8 completes every extracted HeadRush image: 322 exact catalogue keys map to 267
distinct illustrated files, preserving source aliases. A searchable generic-block
illustration picker persists an allowlisted visual key without altering equipment,
settings, audio mappings or native artwork. All source/output hashes are verified.
The initial thirty images are retained; 237 missing unique sources are redrawn.
0.4.7 replaces the generic filtered presentation with 30 separately bundled transparent
PNG illustrations redrawn from the original HeadRush subjects in the supplied Valeton
style. Provenance records source hashes, generated atlas and reviewed crop rectangles.
Only packaging crops/resizing are deterministic; image generation is an authoring step,
never a runtime dependency. Native artwork and all rig/audio behavior remain unchanged.
This supersedes the generic SVG filter presentation described in 0.4.5/0.4.6 below.
0.4.6 keeps generic design and the selected device chain visible together, generic
above hardware, with explicit target/variant selection. Block editing continues to
protect unsaved drafts and immutable TONE3000 topology. Generic pedal enclosures use
one solid fill and ink; amp/cab faceplates may add one flat material color. Original
device artwork is preserved. NAM selection remains an adaptation-only decision;
confirmed resource slots qualify selectors through the proven GP-150 loader schema,
not through accidental presence of that slot in a donor. Library reads refresh
externally changed inventory, and writes protect against stale database snapshots.
0.4.5 adds separate cartoon-filtered copies of all bundled HeadRush illustrations
for generic design only. Stable generic equipment IDs select illustrations; these
visual references never establish model equivalence or affect tone/adaptation logic.
Native HeadRush and GP-150 variants retain original artwork. Each self-contained
SVG derivative embeds its unchanged source, with recorded source/output hashes and
a reproducible local filter. No online image service is required at runtime.
0.4.4 preserves the editor's HeadRush signal order exactly: included blocks occupy
slots 1..N in a serial chain. The explicit `rigstudio.headrush.binding.v1` schema
requires `chainOrder: as-listed`; older FretWise readers reject it instead of
silently applying their fixed category/MIDI layout. Preview, export and provisioning
share this contract. Order and serial routing must pass readback before save;
module duplication, model, parameter and installed-file checks remain mandatory.
The 0.3.4 workflow separates generic designs, linked device adaptations, and export artifacts.
GP-150 references ship as versioned, hash-verified installation resources. A validated blank
template supplies native structure automatically; a source file is optional in ordinary use.
Bundled sources are read-only to application flows and separate from personal donor imports.
Recovered NAM/IR inventory records identify historical names/slots, not bundled audio or proof
of current installation. Seed missing records without replacing user edits or confirmations.
Use Pixi to manage Node commands. Never expose credentials to renderer. Hardware writes only via
explicit preview/apply workflow, otherwise offline files or manual transfer sheets.

0.3.5 resource workflow: NAM/IR catalogue selection for AI is distinct from installed-device
declarations. A resource has an explicit acoustic role (amp, cab, amp_cab or unknown), with
legacy metadata fallback. As of 0.4.11, internal and NAM variants have equal priority;
the user chooses the version. Capture availability only enters device adaptation,
never initial musical design. An active amp_cab capture already includes the cabinet;
an additional active cab/IR must not be generated silently. Unknown roles are never inferred
from filenames. Local file import retains immutable hashed copies without installing hardware.

IPC: window.rigStudio.call(action: string, payload?: unknown): Promise<any> (typed client wrapper).
0.3.6 settings workflow: one Settings page owns AI preferences, credentials and owned devices.
Language codes are fr, en, zh (Simplified), ja, es, pt (Portugal), de. Language is persisted
immediately with revision checking; changing it preserves unsaved rig and settings drafts.
The header language menu is available on every view. UI, PDF labels and newly generated AI
prose use the selected language. User-authored prose, model identifiers and filenames remain
unchanged. Unmapped external diagnostics retain their original text.
0.3.7 tracks the automatic title of the current unsaved draft explicitly by rig ID.
Only that title follows locale changes; naming, loading or successfully saving a rig
ends automatic naming. Never infer title provenance by comparing translated strings.
bootstrap additionally returns settings and aiCredentials (status/source only, never keys).
saveSettings persists validated preferences; setLanguage updates language with a revision;
setAIKey supports save/remove/reuse. New keys use Electron safeStorage encryption and reject
unavailable or basic_text storage. Explicit removal disables fallback; reuse must be explicit.
Existing Studio credentials can be read by main only and are never modified. Owned-device
selection filters creation/adaptation/export destinations without deleting existing rigs,
resources or installation declarations. Settings are app-owned and survive upgrades.
During asynchronous operations, the workspace is disabled under a localized progress overlay until the operation resolves. This covers startup/reload, AI generation, imports/exports, persistence and device communication.

Actions: bootstrap -> {rigs: Rig[], resources: ToneResource[], equipment: Equipment[], capabilities: Capability[], ai: {provider:string, configured:boolean}};
saveRig(payload Rig) -> Rig; deleteRig({id}) -> void; importTone({url}) -> ToneResource;
saveResource(payload ToneResource) -> ToneResource; generate({description,kind:'sound'|'genre'|'song',rig?:Rig}) -> Rig;
importLocalResources() -> {count:number}|null; native multi-file NAM/WAV dialog, bounded to
20 files, 64 MiB per file and 256 MiB per batch. exportResourceFile({id}) ->
{path?:string,message:string}; verified local copy, exclusive new-file creation.
exportPdf({rig}) -> {path:string}|null; exportJson({rig}) -> {path:string}|null;
importRig() -> Rig|null; exportDevice({rig,target,options?}) -> {path?:string,message:string};
probeDevices() -> Capability[]; openExternal({url}) -> void.
previewHeadrush({rig}) -> {previewId:string,expiresAt:string,preview:object};
applyHeadrush({rig,previewId,confirm:true}) -> object. Single-use preview, explicit UI confirmation.
bootstrap additionally returns valetonDonors:{count:number,modelIds:string[]}.
bootstrap additionally returns headrushConnection:{host:string,allowWrite:boolean,revision:number}.
saveHeadrushConnection(payload headrushConnection) -> headrushConnection; revision-checked persistence.
acknowledgeHeadrush({confirm:true}) -> object; read-only device verification and archival of an uncertain
write journal after manual inspection. This never replays a device write.
importValetonDonors() -> {count:number,modelIds:string[]}|null, native multiple-file dialog.
Donor information additionally exposes sources:{sha256:string,fileName:string,slot:number}[];
attachValetonSource({rig,donorSha256?}) -> Rig|null associates validated native bytes from a
known donor or a native PRST dialog without replacing the rig's effects or identity.
The PRST source survives target adaptations; only a native Valeton chain can compile to PRST.
GP-150 generation derives available models and editable defaults from validated source/donor
bytes, not draft equipment IDs alone. Empty `None` records are preserved for source inspection
but excluded from sound design choices. Native export rejects chains without an active sound
model. Re-adapting an empty draft recovers the immutable source and verified donor inventory.
Device adaptation saves the original design and generates a separate rig identity. HeadRush
and Valeton candidates are compiled offline before returning from generation.
TONE3000 native export creates a source-based .t3kpreset. The original topology, block IDs,
embedded NAM/IR bytes and opaque fields are preserved. Supported settings, bypass and name
are editable; output receives a new preset identity. No source overwrite is permitted.
Rig.toneNative holds a hash reference to an immutable app-owned source vault, never the raw
binary in SQLite, renderer IPC or AI prompts. Missing sources must be reimported on another
machine. Source-based AI generation is compiled and validated before returning a candidate.
TONE3000 exportDevice format transfer remains a PDF, never an importable plugin preset.
importLegacyResources() -> {count:number}|null, native inventory dialog and atomic migration.
generate accepts target?:'reference'|'headrush'|'valeton'|'tone3000'; source data is supplied only by main.
Device adaptation performs no web search by default. Optional refreshResearch:true
permits research for the first variant's request when global web search is enabled;
the second variant reuses its receipt. Main may recover dated evidence from the
unchanged source rig's immutable generation trace, including after restart. Renderer
requests cannot supply research receipts. Missing evidence falls back to unverified
source-design context without a network call. Original source, catalogue and native
validation are preserved. See docs/AI_RESEARCH_REUSE.md.

Domain JSON uses camelCase. Rig {id:string, name:string, description:string, kind:'sound'|'genre'|'song', tags:string[], notes:string, blocks:Block[], createdAt:string, updatedAt:string, revision:number}.
Block {id:string, equipmentId:string, name:string, enabled:boolean, settings:Record<string,number|string|boolean>, resourceId?:string}.
Equipment {id:string, name:string, manufacturer:string, category:string, description:string, image?:string, imageSource?:string, parameters:Parameter[], targets:string[]}.
Parameter {key:string,label:string,min?:number,max?:number,step?:number,default:number|string|boolean,unit?:string,options?:string[]}.
ToneResource {id:string,url:string,name:string,description:string,kind:'nam'|'ir'|'unknown',creator?:string,license?:string,image?:string,metadata:Record<string,unknown>,retrievedAt:string,bindings:Binding[]}.
ToneResource additionally accepts role?:'amp'|'cab'|'amp_cab'|'unknown', aiEnabled?:boolean,
revision?:number, localFile?:{sha256:string,byteLength:number,fileName:string,format:'nam'|'wav'}.
Legacy roles fall back to metadata.gearType, and missing aiEnabled defaults to true.
Neither default establishes AI eligibility: automatic selection requires a known role and,
for native devices, a confirmed valid installation. Existing manual selections may remain
one-for-one. Native fallback requires structured, applicable resourceDecisions and saves
the musical justification in the resulting rig notes. NAM cabinet captures participate
alongside IRs, subject to the destination's available loader topology.
Binding {target:'headrush'|'valeton'|'tone3000',slot?:number,fileName?:string,confirmed:boolean,notes?:string}.
Capability {id:'headrush'|'valeton'|'tone3000',name:string,read:boolean,write:boolean,export:boolean,status:string,detail:string,recoveryRequired?:boolean}.

HeadRush runtime: Electron starts only the packaged executable at resources/native/headrush-worker
(Windows .exe suffix). No localhost HTTP relay. Requests contain id/action and trusted host,
allowWrite, connectionRevision, dataDir; no renderer-provided paths or executable selection.
Responses contain matching id and either result object or error string. Input 1 MiB/output 4 MiB,
bounded timeouts, no automatic retries. Tokens expire after five minutes and bind both the design
and observed device state. Before a hardware effect, persist an uncertainty marker atomically;
clear it only after verified save, or explicit manual acknowledgement. Runtime state is app-owned.
Requests are serialized with a bounded 32-request queue and a timeout starting only at dispatch.
New HeadRush rigs use a short `#RS ` name (32-character product limit). The preview pins
the target GUID and name. Preparation clears unused slots only in that target's working
copy, verifies each removal, and checks all 14 slots before saving. SCRATCH is never
overwritten; an existing app-bound legacy rig retains its physical name.
Failure rejects both the active request and all queued requests, without replay. The journal,
writer lock and rig bindings belong to the app's one configured connection, independent of host
spelling, so IPv4/mDNS changes cannot hide uncertainty or lose existing rig associations.

Main agent owns package/build/pixi, Electron main/preload, PDF, integration/docs.
Frontend agent owns src/App.tsx, src/styles.css, src/domain.ts, src/client.ts, src/main.tsx, src/catalog.ts.
Backend agent owns electron/store.ts, electron/ai.ts, electron/tone3000.ts and tests for them.
Adapter agent owns electron/devices.ts, scripts/ device integration and corresponding tests.
Backend store constructor file path, async initialize(); listRigs/saveRig/deleteRig,
listResources/saveResource methods; export class Store. AI generateRig(input,resources,equipment)
and aiStatus() exports. Tone importTone(url) export. Devices export functions
probeDevices(), exportDevice(rig,target,options) returning {data?:Uint8Array,fileName?:string,message:string};
functions may be async. Communicate contract updates before implementation diverges.

# FretWise invocation and association — 0.4.41

The packaged app owns `rigstudio://fretwise/{create|search|library}`. It accepts
bounded artist/title/genre/description, an origin for display-only suggestion, a
score basename, and expected association revision. The origin from a launch link
is never fetched or trusted automatically. No credentials, cookies, arbitrary
paths, or device commands cross the protocol. Startup argv, second-instance and
open-url feed an eight-entry FIFO consumed through `consumeLaunchContext`. The
renderer waits for bootstrap and respects busy/draft guards. Development does
not register OS protocol associations.

Settings pairs a user-selected public HTTPS FretWise origin with a one-use code
created in that user's authenticated browser session. Electron main exchanges
the code, stores only the OS-encrypted Bearer token, and makes outbound HTTPS
requests without redirects or a local listener. The renderer never receives the
token. A send action resolves the selected saved rig from the native library and
checks its local revision; it omits device binaries, local paths and generation
trace. The server stores the native document per user and score filename with
optimistic revision checks. See [FretWise integration contract](../docs/rigstudio_fretwise.md).

# AI services and modes

`src/ai-providers.ts` is the only list of services: name, key and web-search needs,
default address. `electron/ai-providers.ts` owns their wire formats and model lists,
except OpenAI and Anthropic requests, which stay in `electron/ai.ts` with their prompt
caches. Adding a service touches these two files, the `AIProviderId` type and its locale rows.

`settings.ai.provider` selects the automatic service; `manual` means none is selected.
Manual or automatic is a choice of each step in the renderer, never a stored setting.
`models` and `baseUrls` are optional maps by service. Addresses are accepted for Ollama,
LM Studio and the compatible server only, normalized, and `http` only on a private network.
A key goes to the host of its own service, in a header, and never to the renderer.

One automatic generation runs at a time (`AIRuns`, `electron/ai-run.ts`); its state lives
in an AsyncLocalStorage so an open copy-paste exchange cannot mix with it. The renderer
polls `aiProgress` and stops with `aiCancel`; a cancelled run saves and modifies nothing.
`aiModels` lists the models of one service on request.

Usage accounting: local models cost zero, OpenRouter uses the cost it reports, OpenAI and
Anthropic use the versioned price table, others show tokens with an unknown cost.
