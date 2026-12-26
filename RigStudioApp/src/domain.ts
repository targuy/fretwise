import type { AIUsageAction } from './ai-usage-domain';
export type Target = 'headrush' | 'valeton' | 'tone3000';
export type Locale = 'fr' | 'en' | 'zh' | 'ja' | 'es' | 'pt' | 'de';
export type AIProviderId = 'openai' | 'anthropic' | 'gemini' | 'xai' | 'mistral' | 'deepseek' | 'groq' | 'openrouter' | 'ollama' | 'lmstudio' | 'custom';
/** Every provider may hold a key; local servers accept one without requiring it. */
export type AIKeyProvider = AIProviderId;
export interface AppSettings {
  language: Locale; ownedDevices: Target[];
  /** 'manual' means that no API is selected: only the copy-paste mode is available. */
  ai: {
    provider: 'manual' | AIProviderId; openaiModel: string; anthropicModel: string; webSearch: boolean;
    models?: Partial<Record<AIProviderId, string>>;
    baseUrls?: Partial<Record<AIProviderId, string>>;
  };
  revision: number;
}
export interface FretWiseLinkStatus {
  connected: boolean;
  origin: string;
  deviceId: string;
  secureStorageAvailable: boolean;
}
export interface FretWisePushInput {
  rigId: string;
  localRevision: number;
  filename: string;
  expectedRevision: number;
  operationId: string;
}
export interface FretWiseAssociationReceipt {
  filename: string;
  rigId: string;
  name: string;
  target: string;
  blockCount: number;
  revision: number;
  updatedAt: string;
}
export type AICredentialStatus = Record<AIKeyProvider, {configured: boolean; source: 'local' | 'legacy' | 'environment' | 'none' | 'disabled'}>;
export interface AIKeyAction { provider: AIKeyProvider; action: 'save' | 'remove' | 'reuse'; key?: string }
/** A model as listed by its own service. */
export interface AIModelInfo {
  id: string; name?: string;
  /** Size or quantisation, as reported by a local server. */
  size?: string;
  contextTokens?: number;
  /** USD per million tokens, only when the service publishes it in its list. */
  inputPrice?: number; outputPrice?: number;
  loaded?: boolean;
}
export type AIProgressStage = 'prepare' | 'ask' | 'read' | 'check' | 'fix' | 'save';
/** What the running generation is doing, polled by the interface. */
export interface AIProgress {
  id: string; startedAt: number; stageStartedAt: number; now: number;
  stage: AIProgressStage;
  provider: string; model: string; target: DesignTarget;
  /** Adaptations run one after the other: 1-based position and total. */
  part: number; parts: number; variant?: AdaptationVariant;
  webSearch: boolean; local: boolean;
  /** Corrections already asked for the current part. */
  fixes: number;
  /** Characters received so far; local servers stream their answer. */
  received: number; thinking: boolean;
  /** Faults the current correction must repair. */
  problems: string[];
  cancelling: boolean;
}
export type IdeaKind = 'sound' | 'genre' | 'song';
export type DesignTarget = 'reference' | 'headrush' | 'valeton' | 'tone3000';
export type AdaptationVariant = 'internal' | 'nam' | 'source';
/** One step of a copy-paste AI session: a prompt to copy, or the created rig. */
export type ManualStep =
  | { status: 'prompt'; sessionId: string; stage: 'design' | 'correction'; prompt: string; chars: number; round: number; problems?: string[]; repairs?: string[]; rejected?: string }
  | { status: 'done'; sessionId: string; value: Rig };
export interface GeneratedVariants { rigs: Rig[]; unavailable: {variant: AdaptationVariant; error: string}[] }
export type Setting = number | string | boolean;
export type ResourceRole = 'amp' | 'cab' | 'amp_cab' | 'unknown';
export interface Parameter {
  key: string; label: string; min?: number; max?: number; step?: number;
  default: Setting; unit?: string; options?: string[];
  booleanLabels?: [string, string]; required?: boolean; description?: string;
  visibleWhen?: { key: string; values: Setting[] };
}
export interface ModelDescription {
  description: string; source?: string; confidence: 'documented' | 'inferred' | 'native-label';
}
export interface Equipment {
  id: string; name: string; manufacturer: string; category: string; description: string;
  image?: string; imageSource?: string; parameters: Parameter[]; targets: string[];
  valetonModel?: { kind: string; usable: boolean };
  modelDescriptions?: Record<string, Record<string, ModelDescription>>;
  /** Native file collections are navigable names, not embedded audio or physical models. */
  fileSelectors?: { key: string; label: string; root: string; fileType: number }[];
  /** Catalogue provenance for generic references; never a native parameter conversion. */
  referenceSources?: { target: 'headrush' | 'valeton'; equipmentId: string; name: string;
    selector?: { key: string; value: string }; source: string }[];
}
export interface HeadRushFileListing {
  equipmentId: string; selector: string; host: string; root: string; path: string;
  parent?: string; observedAt: string;
  entries: { name: string; path: string; kind: 'folder' | 'file' }[];
}
export interface Block {
  id: string; equipmentId: string; name: string; enabled: boolean;
  settings: Record<string, Setting>; resourceId?: string;
  /** Visual choice for the generic design only; never a native sound model. */
  genericArtKey?: string;
  /** Source routing segment; native TONE export independently verifies this boundary. */
  toneOrderGroup?: string;
  /** Auditable NAM adjustments; later user edits are never silently reapplied. */
  namCalibration?: NamRigCalibrationApplication;
}
export interface NamRigCalibrationApplication {
  schema: 1; fingerprint: string; resourceId: string; sha256?: string; sourcePath?: string;
  settingsBefore: Record<string, Setting>; applied: Record<string, Setting>;
}
export interface Rig {
  id: string; name: string; description: string; kind: IdeaKind; tags: string[];
  notes: string; blocks: Block[]; createdAt: string; updatedAt: string; revision: number;
  native?: { target: 'valeton'; profile: 'gp150_native_1128_capture_01'; dataBase64: string; sha256: string; slot: number };
  toneNative?: ToneNativeSource;
  adaptation?: { sourceRigId: string; sourceName: string; sourceRevision: number; target: Target; adaptedAt: string; variant?: AdaptationVariant; preferred?: boolean };
  generationTrace?: GenerationTraceSummary;
}
export interface GenerationTraceSummary {
  id: string; createdAt: string; provider: string; model: string;
  catalogueSha256: string; resourcesSha256: string; rigSha256: string;
  variant?: AdaptationVariant;
}
export interface GenerationReview {
  summary: GenerationTraceSummary; matchesCurrentRig: boolean;
  offeredResources: number; excludedResources: { name: string; reasons: string[] }[];
  blocks: { name: string; model: string; resource?: string; reason: string; alternatives: string[]; inheritedSettings?: string[] }[];
  sources: string[];
}
export interface ToneNativeSource { profile: 'tone3000-preset-v1'; sha256: string; byteLength: number; fileName: string }
export const TONE_PRESET_MAX_BYTES = 128 * 1024 * 1024;
export interface Binding {
  target: Target; slot?: number; fileName?: string; confirmed: boolean; notes?: string;
}
export interface ToneResource {
  id: string; url: string; name: string; description: string; kind: 'nam' | 'ir' | 'snaptone' | 'unknown';
  creator?: string; license?: string; image?: string; metadata: Record<string, unknown>;
  retrievedAt: string; bindings: Binding[];
  revision?: number;
  role?: ResourceRole;
  aiEnabled?: boolean;
  localFile?: { sha256: string; byteLength: number; fileName: string; format: 'nam' | 'wav' };
}
export interface Capability {
  id: Target; name: string; read: boolean; write: boolean; export: boolean;
  status: string; detail: string;
  recoveryRequired?: boolean;
}
export interface Bootstrap {
  aiUsage?: AIUsageAction[];
  aiUsageError?: string;
  rigs: Rig[]; resources: ToneResource[]; equipment: Equipment[];
  capabilities: Capability[]; ai: { provider: string; configured: boolean; manual?: boolean; model?: string };
  valetonDonors?: ValetonDonors;
  valetonInventory?: ValetonBleInventory;
  headrushConnection: HeadRushConnection;
  settings: AppSettings; aiCredentials: AICredentialStatus;
}
export interface HeadRushConnection { host: string; allowWrite: boolean; revision: number }
export interface ValetonDonors {
  count: number; modelIds: string[]; referenceCount?: number; userCount?: number; autoSourceName?: string;
  sources?: { sha256: string; fileName: string; slot: number; protected?: boolean }[];
}
export interface ExportResult { path?: string; message: string }
export interface HeadRushPreview { previewId: string; expiresAt: string; preview: unknown }
export interface HeadRushApplyResult { ok?: boolean; mode?: string; rigName?: string; saved?: boolean; verified?: number; message?: string; notes?: string[]; mismatches?: unknown[] }
export interface ValetonBleDevice { id: string; name: string; rssi?: number; services?: string[]; firmware?: string }
export interface ValetonBleScanResult { devices: ValetonBleDevice[]; message?: string }
/** Observed slot labels, not evidence of capture role or downloaded audio content. */
export interface ValetonBleSlot {
  /** Index reported by the device's names table, not an inferred resource binding. */
  slot: number; name: string; empty?: boolean;
  invalidName?: boolean; rawNameEscaped?: string;
  /** Qualified PRST NAM slot (1..20). Absent for empty or unqualified table entries. */
  rigSlot?: number;
}
export interface ValetonBleInventory {
  device: ValetonBleDevice; presets: ValetonBleSlot[]; nams: ValetonBleSlot[];
  irs: ValetonBleSlot[]; snaptones: ValetonBleSlot[]; observedAt?: string; warnings?: string[];
}
export interface ValetonInventorySyncSummary {
  observedAt: string; installed: { nam: number; ir: number; snaptone: number };
  created: number; matched: number; deactivated: number; ambiguous: number; warnings: string[];
}
export interface ValetonBleInventorySyncResult extends ValetonBleInventory {
  resources: ToneResource[]; sync: ValetonInventorySyncSummary;
}
export interface ValetonBleReadResult {
  rig: Rig; slot: number; name: string; backupPath?: string;
  inventory?: ValetonBleInventory; resources?: ToneResource[]; sync?: ValetonInventorySyncSummary;
}
export interface ValetonBleTestResult {
  ok: boolean; verified: boolean; restored: boolean; backupPath: string;
  deviceRestored?: boolean; selectionRestored?: boolean; recoveryRequired?: boolean;
  reportPath?: string; pendingPath?: string; message: string; warnings?: string[];
  inventory?: ValetonBleInventory; resources?: ToneResource[]; sync?: ValetonInventorySyncSummary;
}
/** A saved candidate remains in device memory; restored refers only to rollback after failure. */
export interface ValetonBleSaveResult extends ValetonBleTestResult {
  saved: boolean; slot: number; name: string;
  initialModified?: boolean; initialEditBufferRestored?: boolean;
  initialPath?: string; initialStoredPath?: string;
  verificationLevel?: 'stored-preset-and-selection';
  selectedEditBufferMatchesStored?: boolean; selectedEditBufferPath?: string;
  restoredSelectionEditBufferMatchesStored?: boolean; restoredSelectionEditBufferPath?: string;
}
export type ValetonResourceVerification = 'binary' | 'ack-name-slot' | 'none';
export interface ValetonBleResourceSource {
  fileName: string; kind: 'nam' | 'ir' | 'snaptone'; byteLength: number; sha256: string;
  format: 'nam' | 'namb' | 'wav' | 'clo' | 'vtsi'; conversion?: string;
}
export interface ValetonBleResourcePicked {
  fileId: string; source: ValetonBleResourceSource; suggestedName: string;
}
export interface ValetonBleResourcePreview {
  id: string; expiresAt: string; source: ValetonBleResourceSource; device: ValetonBleDevice;
  slot: number; displaySlot: number; name: string; occupied: boolean; occupiedName?: string; backupAvailable: boolean;
  dependentPresets: { slot: number; name: string }[]; verificationLevel: ValetonResourceVerification;
  dependentLibraryRigs?: { id: string; name: string; revision: number; enabled: boolean }[];
  backupSource?: ValetonBleResourceSource;
  backupRestoreName?: string;
  backupProvenance?: 'empty-slot' | 'previous-rigstudio-upload' | 'user-supplied-original' | 'unavailable';
  allowed: boolean; blockedReason?: string; warnings: string[];
}
export interface ValetonBleResourceUploadResult {
  ok: boolean; uploaded: boolean; verified: boolean; verificationLevel: ValetonResourceVerification;
  writeStarted?: boolean; preflightFailed?: boolean; contentVerified?: boolean;
  restored?: boolean; recoveryRequired?: boolean; sourcePath?: string; backupPath?: string; reportPath?: string; pendingPath?: string;
  message: string; warnings?: string[]; inventory?: ValetonBleInventory; resources?: ToneResource[];
  sync?: ValetonInventorySyncSummary;
}
export interface ValetonBleResourceDeletePreview {
  id: string; expiresAt: string; device: ValetonBleDevice; kind: 'nam' | 'ir' | 'snaptone';
  slot: number; displaySlot: number; name: string; occupied: boolean; allowed: boolean;
  backupAvailable: boolean; backupSource?: ValetonBleResourceSource; backupSha256?: string;
  backupProvenance?: ValetonBleResourcePreview['backupProvenance']; backupRestoreName?: string;
  dependentPresets: { slot: number; name: string; enabled?: boolean }[];
  dependentLibraryRigs?: { id: string; name: string; revision: number; enabled: boolean }[];
  presetsScanned?: number; verificationLevel: 'empty-slot'; blockedReason?: string; warnings: string[];
  backupPath?: string; reportPath?: string;
}
export interface ValetonBleResourceDeleteResult {
  ok: boolean; deleted: boolean; verified: boolean; verificationLevel: 'empty-slot' | 'none';
  restored?: boolean; recoveryRequired?: boolean; writeStarted?: boolean; preflightFailed?: boolean;
  sourcePath?: string; backupPath?: string; reportPath?: string; pendingPath?: string;
  message: string; warnings?: string[]; inventory?: ValetonBleInventory; resources?: ToneResource[];
  sync?: ValetonInventorySyncSummary;
}
export const TARGET_LABELS: Record<Target, string> = {
  headrush: 'HeadRush', valeton: 'Valeton GP-150', tone3000: 'Plugin TONE3000',
};

export function newRig(): Rig {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(), name: 'Nouveau rig', description: '', kind: 'sound', tags: [],
    notes: '', blocks: [], createdAt: now, updatedAt: now, revision: 0,
  };
}

export function makeBlock(equipment: Equipment): Block {
  return {
    id: crypto.randomUUID(), equipmentId: equipment.id, name: equipment.name, enabled: true,
    settings: Object.fromEntries(equipment.parameters.map(parameter => [parameter.key, parameter.default])),
  };
}
