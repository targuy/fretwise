/** Explicit, read-only standalone verification; never inherits the user's write authorization. */
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { HeadrushWorker, configureHeadrushRuntime } from '../electron/headrush-runtime.js';
import { validateHeadrushHost } from '../electron/headrush-connection.js';

export async function verificationRuntime(): Promise<{
  executable: string; dataDirectory: string; host: string; close: () => void;
}> {
  const position=process.argv.indexOf('--host');
  if(position<0 || !process.argv[position+1]) throw new Error('Adresse explicite requise : --host <adresse-du-Core>.');
  const host=validateHeadrushHost(process.argv[position+1]);
  const app=resolve(fileURLToPath(new URL('..',import.meta.url)));
  const packaged=process.argv.includes('--packaged');
  if(packaged && process.platform!=='win32') throw new Error('Vérification du paquet Windows uniquement.');
  const version=String(JSON.parse(await readFile(join(app,'package.json'),'utf8')).version);
  const nativeRoot=packaged?join(app,'release',version,'win-unpacked/resources/native'):join(app,'native-dist/headrush-worker');
  const executable=join(nativeRoot,process.platform==='win32'?'headrush-worker.exe':'headrush-worker');
  const dataDirectory=join(app,'artifacts','headrush-verification',randomUUID());
  await mkdir(dataDirectory,{recursive:true});
  const worker=new HeadrushWorker(executable);
  const fetchBefore=globalThis.fetch;
  // Former Studio calls used fetch. Make any accidental regression fail immediately.
  globalThis.fetch=async()=>{throw new Error('Réseau Node interdit pendant vérification du moteur autonome.');};
  configureHeadrushRuntime({dataDirectory,connection:()=>({host,allowWrite:false,revision:0}),
    request:(action,payload)=>{
      if(!['ping','status','validate','preview'].includes(action)) throw new Error('Action non autorisée pour cette vérification en lecture seule.');
      return worker.request(action,payload);
    }});
  return {executable,dataDirectory,host,close:()=>{worker.close();globalThis.fetch=fetchBefore;}};
}
