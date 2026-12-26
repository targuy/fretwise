/** Public destination-transfer receipts. No credentials, provider URLs or file bytes cross IPC. */
export type ResourceTransferTarget = 'headrush' | 'tone3000';

export interface ResourceTargetPreview {
  id: string;
  expiresAt: string;
  target: ResourceTransferTarget;
  path: string;
  name: string;
  deviceName?: string;
  warnings?: string[];
  details?: string[];
}

export interface ResourceTargetReceipt {
  path: string;
  message: string;
  details?: string[];
  warnings?: string[];
}
