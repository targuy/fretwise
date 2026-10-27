import type { ResourceAuditLocation, ResourceAuditTarget } from '../src/resource-audit-domain.js';

/** Main-process bytes only. Never include this object in an IPC response or persisted report. */
export interface ResourceAuditCandidate {
  target: ResourceAuditTarget; location: string; fileName: string; format: 'nam' | 'wav';
  bytes: Uint8Array; embedded?: boolean; metadata?: Record<string, unknown>;
}
export interface ResourceAuditRemoteFile {
  target: 'headrush' | 'valeton'; location: string; name: string; kind: 'nam' | 'ir';
  observedAt: string; verification: ResourceAuditLocation['verification']; sha256?: string;
  resourceId?: string;
  role?: 'cab' | 'reverb';
}
export type ResourceAuditAccept = (candidate: ResourceAuditCandidate) => Promise<void>;
