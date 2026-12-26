/** Local REAPER adapter. Native projects own complete plugin state; scenes store live controls. */
export interface ReaperPlugin { name: string; ident: string }
export interface ReaperParameter {
  ident: string; index: number; name: string; value: number; formatted: string;
  step?: number; toggle?: boolean;
}
export interface ReaperFx {
  guid: string; ident: string; name: string; enabled: boolean; offline: boolean;
  parameters: ReaperParameter[];
}
export interface ReaperMidiBinding {
  type: 'pc' | 'cc'; channel: number; number: number;
  /** REAPER MIDI input index; -1 accepts every enabled control input. */
  device: number;
}
export interface ReaperScene {
  id: string; name: string; midi?: ReaperMidiBinding;
  fx: { guid: string; enabled: boolean; parameters: { ident: string; value: number }[] }[];
}
export interface ReaperSnapshot {
  /** Absent in the first bridge; native preset identity verification requires version 2. */
  bridgeVersion?: number;
  protocol: 1; version: string; projectId: string; name: string; projectPath: string;
  trackGuid: string; effects: ReaperFx[]; scenes: ReaperScene[]; activeSceneId?: string;
  dirty: boolean; monitoring: boolean; input: number; audioInputs: string[];
  midiInputs: { id: number; name: string }[];
  lastMidi?: { type: 'pc' | 'cc'; channel: number; number: number; value: number; device: number };
  warnings: string[];
}
export interface ReaperSavedRig { id: string; name: string; savedAt: string; path: string }
export interface ReaperStatus {
  installed: boolean; executable?: string; connected: boolean; bridgePath: string;
  detail: string; snapshot?: ReaperSnapshot; rigs: ReaperSavedRig[];
}
export type ReaperCommand =
  | { action: 'snapshot' }
  | { action: 'catalog' }
  | { action: 'createRig'; payload: { id: string; name: string; starter: boolean } }
  | { action: 'loadTonePreset'; payload: { guid: string; presetName: string; presetId: string; primerName: string; primerId: string } }
  | { action: 'addFx'; payload: { ident: string } }
  | { action: 'removeFx'; payload: { guid: string } }
  | { action: 'moveFx'; payload: { guid: string; delta: -1 | 1 } }
  | { action: 'setParam'; payload: { guid: string; ident: string; value: number } }
  | { action: 'setEnabled'; payload: { guid: string; enabled: boolean } }
  | { action: 'showFx'; payload: { guid: string } }
  | { action: 'captureScene'; payload: { id: string; name: string; midi?: ReaperMidiBinding } }
  | { action: 'updateScene'; payload: { id: string; name: string; midi?: ReaperMidiBinding } }
  | { action: 'deleteScene'; payload: { id: string } }
  | { action: 'recallScene'; payload: { id: string } }
  | { action: 'setMonitoring'; payload: { enabled: boolean; input: number } }
  | { action: 'saveProject'; payload: { path: string } }
  | { action: 'openProject'; payload: { path: string } };

export type ReaperUserCommand = Exclude<ReaperCommand,
  { action: 'saveProject' | 'openProject' | 'createRig' | 'loadTonePreset' | 'catalog' | 'snapshot' }>;
