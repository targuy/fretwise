/** Startup migration runs inside the sole application instance; never edits a live foreign Store. */
import { copyFile, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { enrichResources, type EnrichmentReport } from './resource-enrichment.js';
import type { Store } from './store.js';

export async function migrateResourceEvidence(store:Store,databasePath:string):Promise<EnrichmentReport> {
  const result=enrichResources(store.listResources());
  if(!result.report.changed)return result.report;
  const bytes=await readFile(databasePath),digest=createHash('sha256').update(bytes).digest('hex');
  const backup=`${databasePath}.before-evidence-v1-${digest.slice(0,16)}`;
  try {await copyFile(databasePath,backup,constants.COPYFILE_EXCL);}
  catch(error) {
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    if(createHash('sha256').update(await readFile(backup)).digest('hex')!==digest)throw new Error('Sauvegarde de bibliothèque différente. Migration des ressources arrêtée.');
  }
  const changed=new Set(result.report.changedIds);
  store.saveResources(result.resources.filter(resource=>changed.has(resource.id)));
  return result.report;
}
