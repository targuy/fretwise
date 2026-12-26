import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { dirname, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { HeadrushConnection } from './headrush-connection.js';

export type HeadRushAction='ping'|'status'|'validate'|'preview'|'apply'|'acknowledge'|'gp150.scan'|'gp150.inventory'|'gp150.read'|'gp150.test'|'gp150.save'|'gp150.resource.inspect'|'gp150.resource.preview'|'gp150.resource.apply'|'gp150.resource.delete.preview'|'gp150.resource.delete.apply';
export type NativeRequest=(action:HeadRushAction,payload:Record<string,unknown>)=>Promise<Record<string,unknown>>;
interface QueuedRequest {
  id:string; action:HeadRushAction; encoded:string;
  resolve:(value:Record<string,unknown>)=>void; reject:(reason:Error)=>void;
}
interface ActiveRequest extends QueuedRequest {timer:ReturnType<typeof setTimeout>}
const LIMIT=4*1024*1024;
const MAX_PENDING=32;

/** Framed stdio to the bundled FretWise executable. Never starts a server or retries a call. */
export class HeadrushWorker {
  private child?:ChildProcessWithoutNullStreams;
  private output=Buffer.alloc(0);
  private active?:ActiveRequest;
  private queue:QueuedRequest[]=[];
  constructor(private readonly executable:string,private readonly options:{timeoutMs?:number;args?:string[]}={}) {
    if(!isAbsolute(executable)) throw new Error('Chemin absolu du moteur HeadRush requis.');
  }
  private start(): ChildProcessWithoutNullStreams {
    if(this.child) return this.child;
    // No AI keys, Python paths or inherited write authorization in the native process.
    const env:NodeJS.ProcessEnv={PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'};
    for(const name of ['SystemRoot','WINDIR','TEMP','TMP','HOME','LANG','LC_ALL']) {
      if(process.env[name]) env[name]=process.env[name];
    }
    const child=spawn(this.executable,this.options.args??[],{cwd:dirname(this.executable),env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.child=child;this.output=Buffer.alloc(0);
    child.on('error',()=>this.fail(child,new Error('Moteur HeadRush embarqué indisponible. Recompiler ou réinstaller RigStudio.')));
    child.on('close',()=>this.fail(child,new Error('Moteur HeadRush arrêté. Aucun envoi n’est rejoué automatiquement.')));
    child.stdout.on('data',(chunk:Buffer)=>this.receive(child,chunk));
    // Drain diagnostics, but never publish arbitrary subprocess output or secrets to the renderer.
    child.stderr.on('data',()=>undefined);
    child.stdin.on('error',()=>this.fail(child,new Error('Connexion au moteur HeadRush interrompue.')));
    return child;
  }
  private fail(child:ChildProcessWithoutNullStreams,error:Error): void {
    if(this.child!==child) return;
    this.child=undefined;this.output=Buffer.alloc(0);
    this.rejectPending(error);child.kill();
  }
  private rejectPending(error:Error):void {
    if(this.active){clearTimeout(this.active.timer);this.active.reject(error);this.active=undefined;}
    for(const entry of this.queue)entry.reject(error);
    this.queue=[];
  }
  private dispatch():void {
    if(this.active||!this.queue.length)return;
    let child:ChildProcessWithoutNullStreams;
    try {child=this.start();}
    catch {this.rejectPending(new Error('Moteur HeadRush embarqué indisponible. Recompiler ou réinstaller RigStudio.'));return;}
    const entry=this.queue.shift()!;
    // The Python worker is sequential. A queued status must never time out and
    // terminate an apply that is still within its own execution budget.
    const timeout=this.options.timeoutMs??(entry.action==='gp150.resource.preview'||entry.action==='gp150.resource.apply'||entry.action.startsWith('gp150.resource.delete.')?600000:entry.action==='gp150.test'||entry.action==='gp150.save'?300000:entry.action.startsWith('gp150.')?120000:entry.action==='apply'?300000:entry.action==='preview'?90000:entry.action==='status'?30000:15000);
    const timer=setTimeout(()=>this.fail(child,new Error(entry.action==='gp150.test'
      ?'Test GP-150 interrompu : résultat et restauration non confirmés. Consulter la sauvegarde avant toute nouvelle tentative.'
      :entry.action==='gp150.save'?'Enregistrement GP-150 interrompu : résultat non confirmé. Consulter la sauvegarde avant toute nouvelle tentative.'
      :entry.action.startsWith('gp150.')?'Communication Bluetooth GP-150 : délai dépassé.'
      :entry.action==='apply'
      ?'Résultat d’écriture HeadRush non confirmé : délai dépassé. Vérifier le Core avant toute nouvelle tentative.'
      :'Le moteur HeadRush a dépassé le délai autorisé.')),timeout);
    this.active={...entry,timer};
    try {child.stdin.write(entry.encoded,'utf8');}
    catch {this.fail(child,new Error('Connexion au moteur HeadRush interrompue.'));}
  }
  private receive(child:ChildProcessWithoutNullStreams,chunk:Buffer): void {
    if(this.child!==child) return;
    this.output=Buffer.concat([this.output,chunk]);
    if(this.output.length>LIMIT) {this.fail(child,new Error('Réponse du moteur HeadRush trop volumineuse.'));return;}
    let end:number;
    while((end=this.output.indexOf(10))>=0) {
      const line=this.output.subarray(0,end);this.output=this.output.subarray(end+1);
      try {
        const message:unknown=JSON.parse(line.toString('utf8'));
        if(!message||typeof message!=='object'||Array.isArray(message)) throw new Error();
        const row=message as Record<string,unknown>;
        const entry=this.active;
        if(!entry||row.id!==entry.id) throw new Error();
        this.active=undefined;clearTimeout(entry.timer);
        if(typeof row.error==='string') entry.reject(new Error(row.error.slice(0,2000)));
        else if(row.result && typeof row.result==='object'&&!Array.isArray(row.result)) entry.resolve(row.result as Record<string,unknown>);
        else {entry.reject(new Error('Réponse invalide du moteur HeadRush.'));throw new Error();}
      } catch {this.fail(child,new Error('Protocole du moteur HeadRush invalide.'));return;}
    }
    this.dispatch();
  }
  request:NativeRequest=(action,payload)=>{
    const id=randomUUID(),encoded=JSON.stringify({...payload,id,action})+'\n';
    if(Buffer.byteLength(encoded)>1024*1024) return Promise.reject(new Error('Requête HeadRush trop volumineuse.'));
    if(this.queue.length+(this.active?1:0)>=MAX_PENDING) return Promise.reject(new Error('File de requêtes HeadRush pleine. Attendre les opérations en cours.'));
    return new Promise((resolve,reject)=>{
      this.queue.push({id,action,encoded,resolve,reject});this.dispatch();
    });
  };
  close():void {if(this.child)this.fail(this.child,new Error('RigStudio se ferme.'));}
}

interface Runtime {request:NativeRequest;connection:()=>HeadrushConnection;dataDirectory:string}
let runtime:Runtime|undefined;
/** Installed by the Electron main process; tests inject an isolated deterministic transport. */
export function configureHeadrushRuntime(value:Runtime):void {runtime=value;}
export function headrushConnection():HeadrushConnection {
  if(!runtime) throw new Error('Moteur HeadRush non initialisé.');
  return runtime.connection();
}
export async function requestHeadrush(action:HeadRushAction,payload:Record<string,unknown>={}):Promise<Record<string,unknown>> {
  if(!runtime) throw new Error('Moteur HeadRush non initialisé.');
  const connection=runtime.connection();
  return runtime.request(action,{...payload,host:connection.host,allowWrite:connection.allowWrite,
    connectionRevision:connection.revision,dataDir:runtime.dataDirectory});
}
