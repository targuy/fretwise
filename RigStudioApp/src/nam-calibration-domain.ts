/** Declared NAM levels and gain trims. Absolute dBu references never imply a dB correction. */
export type NamCalibrationField = 'inputLevelDbu' | 'outputLevelDbu' | 'loudnessDb' | 'inputGainDb' | 'outputGainDb';
export interface NamCalibrationEvidence {
  source: 'nam-metadata' | 'tone3000-description' | 'nam-description';
  reference: string; path?: string; field: NamCalibrationField; value: number; unit: 'dBu' | 'dB';
  excerpt?: string; scope: 'file' | 'package';
}
export interface NamCalibration {
  schema: 1; sha256?: string; status: 'documented' | 'incomplete' | 'conflict' | 'unknown';
  values: Partial<Record<NamCalibrationField, number>>;
  evidence: NamCalibrationEvidence[]; warnings: string[]; fingerprint: string;
}
