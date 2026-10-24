import type { Binding,ResourceRole,Setting,Target } from './domain';

/** Immutable description of what was actually exported, independent of later library edits. */
export interface RigExportRecord {
  id:string; createdAt:string; rigId:string; rigRevision:number; rigName:string; rigSha256:string;
  target:Target|'json'|'pdf'; mode:'file'|'device'; variant?:'internal'|'nam'|'source';
  exportName:string; presetSlot?:number; filePath?:string; fileSha256?:string;
  chain:Array<{name:string;equipmentId:string;modelName:string;enabled:boolean;settings:Record<string,Setting>;
    resource?:{id:string;name:string;role:ResourceRole;binding?:Binding}}>;
}
