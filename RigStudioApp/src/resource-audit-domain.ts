/** Presence observations distinguish a file's exact content from a device's name-only index. */
export type ResourceAuditTarget = 'disk' | 'headrush' | 'valeton' | 'tone3000' | 'reaper';
export interface ResourceAuditLocation {
  target: ResourceAuditTarget; location: string; observedAt: string;
  presence: 'present' | 'missing' | 'unreachable';
  verification: 'sha256' | 'embedded-sha256' | 'name-index' | 'upload-history';
  sha256?: string;
}
export interface ResourceAuditEntry {
  id: string; resourceId?: string; name: string; kind: 'nam' | 'ir';
  sha256?: string; local: 'present' | 'missing' | 'unverified';
  locations: ResourceAuditLocation[]; warnings: string[];
}
export interface ResourceAuditReport {
  checkedAt: string; libraryDirectory: string;
  scannedFiles: number; importedFiles: number; uniqueFiles: number; duplicateFiles: number;
  targets: { target: ResourceAuditTarget; label: string; state: 'complete' | 'partial' | 'unreachable';
    observedAt: string; files: number; binaryRecovery: boolean; message: string }[];
  entries: ResourceAuditEntry[]; warnings: string[];
}
