/** One-time, explicit migration into an EMPTY application library. No hardware or API calls. */
import { access, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { Store } from '../electron/store.js';
import { importLegacyResources, legacyImportDefaultPath } from '../electron/legacy-resources.js';
import { importValetonDonors, importValetonPrst, localDeviceEquipment } from '../electron/devices.js';
import { persistDonors } from '../electron/donor-bank.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';

const args=process.argv.slice(2);
if(args.length!==2) throw new Error('Usage: prepare-local-library <dossier exports PRST> <inventaire HeadRush JSON>');
const directory=process.env.RIGSTUDIO_DATA_DIR || join(process.env.APPDATA || join(homedir(),'.config'),'RigStudio');
const database=join(directory,'library.sqlite');
let exists=false;
try {await access(database);exists=true;} catch(error) {
  if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
}
if(exists) throw new Error('Une bibliothèque existe déjà. Utiliser les imports dans RigStudio ; aucun écrasement automatique.');
const equipment=[...REFERENCE_CATALOG,...localDeviceEquipment()];
const paths=(await readdir(resolve(args[0]))).filter(name=>name.toLowerCase().endsWith('.prst')).sort().map(name=>join(resolve(args[0]),name));
const donors=await importValetonDonors(paths);
const resources=[...await importLegacyResources(legacyImportDefaultPath(),[]),...await importLegacyResources(resolve(args[1]),[])];
const source=await importValetonPrst(paths[0]);
const store=new Store(database,equipment);
await store.initialize();
try {
  store.saveResources(resources);
  store.saveRig(source);
  // Reuse the already verified generated example; never issue a paid request here.
  try {
    const sample=JSON.parse(await readFile(resolve('artifacts/ai-smoke.json'),'utf8'));
    store.saveRig({...sample,revision:0});
  } catch(error) {
    if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
  }
  await persistDonors(join(directory,'valeton-donors.json'),[],donors);
  console.log(JSON.stringify({directory,rigs:store.listRigs().length,resources:resources.length,donors:donors.length,
    installationConfirmations:false,hardwareWrites:false},null,2));
} finally {store.close();}
