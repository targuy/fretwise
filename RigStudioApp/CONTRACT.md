# RigStudioApp implementation contract

User brief 2026-10-23 is the product specification. Standalone Electron + React/TypeScript,
SQLite via sql.js in main process. Portable domain/UI; mobile requires a Capacitor storage/native
adapter later. No dependency on Python for library/editing/PDF/TONE3000 metadata.

All work scoped to RigStudioApp, on codex/rigstudio-app. Preserve parent dirty files.
Use Pixi to manage Node commands. Never expose credentials to renderer. Hardware writes only via
explicit preview/apply workflow, otherwise offline files or manual transfer sheets.

IPC: window.rigStudio.call(action: string, payload?: unknown): Promise<any> (typed client wrapper).
Actions: bootstrap -> {rigs: Rig[], resources: ToneResource[], equipment: Equipment[], capabilities: Capability[], ai: {provider:string, configured:boolean}};
saveRig(payload Rig) -> Rig; deleteRig({id}) -> void; importTone({url}) -> ToneResource;
saveResource(payload ToneResource) -> ToneResource; generate({description,kind:'sound'|'genre'|'song',rig?:Rig}) -> Rig;
exportPdf({rig}) -> {path:string}|null; exportJson({rig}) -> {path:string}|null;
importRig() -> Rig|null; exportDevice({rig,target,options?}) -> {path?:string,message:string};
probeDevices() -> Capability[]; openExternal({url}) -> void.
previewHeadrush({rig}) -> {previewId:string,expiresAt:string,preview:object};
applyHeadrush({rig,previewId,confirm:true}) -> object. Single-use preview, explicit UI confirmation.
bootstrap additionally returns valetonDonors:{count:number,modelIds:string[]}.
importValetonDonors() -> {count:number,modelIds:string[]}|null, native multiple-file dialog.
importLegacyResources() -> {count:number}|null, native inventory dialog and atomic migration.
generate accepts target?:'reference'|'headrush'|'valeton'; donor whitelist is supplied only by main.

Domain JSON uses camelCase. Rig {id:string, name:string, description:string, kind:'sound'|'genre'|'song', tags:string[], notes:string, blocks:Block[], createdAt:string, updatedAt:string, revision:number}.
Block {id:string, equipmentId:string, name:string, enabled:boolean, settings:Record<string,number|string|boolean>, resourceId?:string}.
Equipment {id:string, name:string, manufacturer:string, category:string, description:string, image?:string, imageSource?:string, parameters:Parameter[], targets:string[]}.
Parameter {key:string,label:string,min?:number,max?:number,step?:number,default:number|string|boolean,unit?:string,options?:string[]}.
ToneResource {id:string,url:string,name:string,description:string,kind:'nam'|'ir'|'unknown',creator?:string,license?:string,image?:string,metadata:Record<string,unknown>,retrievedAt:string,bindings:Binding[]}.
Binding {target:'headrush'|'valeton'|'tone3000',slot?:number,fileName?:string,confirmed:boolean,notes?:string}.
Capability {id:'headrush'|'valeton'|'tone3000',name:string,read:boolean,write:boolean,export:boolean,status:string,detail:string}.

Main agent owns package/build/pixi, Electron main/preload, PDF, integration/docs.
Frontend agent owns src/App.tsx, src/styles.css, src/domain.ts, src/client.ts, src/main.tsx, src/catalog.ts.
Backend agent owns electron/store.ts, electron/ai.ts, electron/tone3000.ts and tests for them.
Adapter agent owns electron/devices.ts, scripts/ device integration and corresponding tests.
Backend store constructor file path, async initialize(); listRigs/saveRig/deleteRig,
listResources/saveResource methods; export class Store. AI generateRig(input,resources,equipment)
and aiStatus() exports. Tone importTone(url) export. Devices export functions
probeDevices(), exportDevice(rig,target,options) returning {data?:Uint8Array,fileName?:string,message:string};
functions may be async. Communicate contract updates before implementation diverges.
