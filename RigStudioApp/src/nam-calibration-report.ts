/** Auditable outcome of the local NAM facts refresh and deterministic rig corrections. */
export interface NamCalibrationReport {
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
