/** Auditable outcome of the local NAM facts refresh and deterministic rig corrections. */
import type { ToneResource } from './domain';

export interface NamCalibrationReport {
  embeddedResources?: ToneResource[];
  checkedAt: string;
  resourcesScanned: number;
  resourcesUpdated: number;
  rigsScanned: number;
  rigsUpdated: number;
  blocksUpdated: number;
  warnings: string[];
  items: {
    rigId: string; rigName: string; blockId: string; blockName: string;
    status: string; message: string;
  }[];
}
