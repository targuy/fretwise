/** Explicit, reproducible packaging of the user's archived GP-150 references.
 * Run only when creating a new immutable bundle version. Sources remain read-only.
 */
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { importValetonDonors, valetonDonorEquipmentIds, localDeviceEquipment, isValetonPlayableEquipment, validatePrst, hasValetonSound, decodeValetonPrst } from '../electron/devices.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encode = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
const sourceDirectory = resolve(process.argv[2] ?? '../tools/valeton_gp150_lab/samples/capture_01/backup');
const registryPath = resolve(process.argv[3] ?? join(homedir(), '.fretwise/valeton-studio/resources/current.json'));
const observationsPath = resolve(process.argv[4] ?? '../tools/valeton_gp150_lab/reports/suite_resource_observations.json');
const destination = resolve(process.argv[5] ?? 'resources/valeton-gp150/v1');
const names = (await readdir(sourceDirectory)).filter(name => name.toLowerCase().endsWith('.prst')).sort();
if (names.length !== 200) throw new Error('Exactly 200 archived PRST exports are required.');
const donors = await importValetonDonors(names.map(name => join(sourceDirectory, name)));
if (donors.length !== 200) throw new Error('The archive contains duplicate snapshots.');
const sourceSlots = donors.map(donor => validatePrst(Buffer.from(donor.dataBase64, 'base64')).readUInt16LE(4)).sort((a,b) => a-b);
if (sourceSlots.some((slot, index) => slot !== index)) throw new Error('Archive must cover each preset slot 0–199 exactly once.');
const templateDonor = donors.find(donor => Buffer.from(donor.dataBase64, 'base64').readUInt16LE(4) === 105)!;
const template = validatePrst(Buffer.from(templateDonor.dataBase64, 'base64'));
if (hasValetonSound(decodeValetonPrst(template))) throw new Error('Slot 105 is not the expected empty native template.');
const registryBytes = await readFile(registryPath), observationBytes = await readFile(observationsPath);
if (registryBytes.length > 4*1024*1024 || observationBytes.length > 4*1024*1024) throw new Error('Source inventory too large.');
const registry = JSON.parse(registryBytes.toString('utf8'));
const observations = JSON.parse(observationBytes.toString('utf8'));
if (registry.schemaVersion !== 1 || registry.device !== 'gp150' || !Array.isArray(registry.entries) || registry.entries.length !== 40) throw new Error('Expected observed 40-entry GP-150 registry.');
const observed = new Map<string, {name:string; observedAt:string}>();
for (const page of observations.observations) {
  if (!['nam','ir'].includes(page.kind) || typeof page.tree !== 'string') throw new Error('Invalid UI observation.');
  for (const match of page.tree.matchAll(/Groupe (\d{2}) (.+)/g)) {
    const key = `${page.kind}:${Number(match[1])}`, name = match[2].trim();
    if (observed.has(key) && observed.get(key)!.name !== name) throw new Error(`Conflicting UI names at ${key}.`);
    if (!observed.has(key)) observed.set(key, {name, observedAt:page.at});
  }
}
if (observed.size !== 40) throw new Error('Expected 20 NAM and 20 IR names observed in Suite.');
const entries = registry.entries.map((entry: Record<string, unknown>) => {
  const item = observed.get(`${entry.kind}:${entry.slot}`);
  if (!item || item.name !== entry.name || entry.status !== 'observed') throw new Error('Registry no longer matches the archived observation.');
  return {kind:entry.kind, slot:entry.slot, name:item.name,
    description:entry.description, role:'unknown', status:'observed', observedAt:item.observedAt,
    provenance:'Valeton Suite / Manage Files / NAM Files et User IR Files ; observation UI du 2026-10-22.',
    observedName:item.name, observedSlot:entry.slot};
});
for (const kind of ['nam','ir']) {
  const slots = entries.filter((entry:{kind:unknown}) => entry.kind===kind).map((entry:{slot:unknown}) => Number(entry.slot)).sort((a:number,b:number)=>a-b);
  if (slots.length!==20 || slots.some((slot:number,index:number)=>slot!==index+1)) throw new Error(`Invalid ${kind} inventory.`);
}
const inventory = {schemaVersion:1,device:'gp150',revision:1,updatedAt:'2026-10-22T16:28:10.083266+00:00',entries};
const ids = valetonDonorEquipmentIds(donors).sort();
const catalogIds = localDeviceEquipment().filter(item => item.id.startsWith('valeton:')).map(item=>item.id).sort();
const coverage = {catalogModels:catalogIds.length,donorModels:ids.length,
  usableCatalogModels:catalogIds.filter(isValetonPlayableEquipment).length,
  usableDonorModels:ids.filter(isValetonPlayableEquipment).length,
  namSlots:20,irSlots:20,
  missingModelIds:catalogIds.filter(id=>!ids.includes(id)),
  donorNamSlots:ids.filter(id=>/^valeton:3:/.test(id)).map(id=>Number(id.split(':')[2])-0x10000000+1).filter(slot=>slot>=1&&slot<=20).sort((a,b)=>a-b),
  donorIrSlots:ids.filter(id=>/^valeton:6:/.test(id)).map(id=>Number(id.split(':')[2])-0x0a100000+1).filter(slot=>slot>=1&&slot<=20).sort((a,b)=>a-b)};
const readme = Buffer.from(`Références GP-150 — photographie du 22 octobre 2026\n\nCes fichiers constituent la base interne de RigStudio. Ne pas les modifier.\nRigStudio crée de nouveaux PRST et conserve ces références intactes.\n\n200 exports originaux (slots de presets 0 à 199) sont encodés dans donors.json.\nLe fichier template.prst est la copie exacte du slot 105, vide sauf étage de volume.\nCe modèle technique n'est pas un rig sonore prêt à jouer. Il ne faut pas importer\nles fichiers JSON dans le pédalier. Utiliser les PRST créés par RigStudio.\n\nCouverture : ${coverage.donorModels} identités de modèles présentes sur ${coverage.catalogModels} cataloguées ;\n${coverage.usableDonorModels} modèles utilisables pour concevoir un son sur ${coverage.usableCatalogModels} catalogués.\nLes modèles absents ne sont pas inventés. Des exports personnels peuvent compléter la banque.\n\nL'inventaire comprend les noms et slots de 20 NAM et 20 IR observés dans Valeton Suite.\nIl ne contient aucun fichier audio IR ni poids de modèle NAM. Les noms affichés peuvent\nêtre tronqués. L'identité du contenu embarqué n'a pas été vérifiée par empreinte.\nLes références historiques restent à confirmer dans les ressources de RigStudio\nsi le contenu du pédalier a changé. Les déclarations personnelles restent séparées.\n\nLes empreintes et contrôles CRC garantissent l'intégrité du format de cette copie.\nIls ne remplacent ni l'import officiel dans Valeton Suite ni l'écoute du résultat.\n`, 'utf8');
const payloads = new Map<string,Buffer>([['donors.json',encode(donors)],['template.prst',template],['inventory.json',encode(inventory)],['LISEZMOI.txt',readme]]);
const manifest = {schema:'rigstudio.valeton-reference.v1',version:'2026-10-22.v1',device:'gp150',
  source:{kind:'user-authorized-archived-suite-exports',capture:'capture_01/backup',capturedDate:'2026-10-22',
    uiObservationsSha256:sha(observationBytes),registrySha256:sha(registryBytes),audioIncluded:false},
  donorCount:200,template:{slot:105,sha256:templateDonor.sha256,sourceFileName:templateDonor.fileName},
  inventory:{observedDate:'2026-10-22',contentIdentityVerified:false,installationCurrentVerified:false},
  coverage,files:[...payloads].map(([file,bytes])=>({file,byteLength:bytes.length,sha256:sha(bytes)}))};
payloads.set('manifest.json',encode(manifest));
// Publication never overwrites an existing version, even during development.
await mkdir(destination,{recursive:true});
for (const [file,bytes] of payloads) {
  try { const existing=await readFile(join(destination,file));if(!existing.equals(bytes)) throw new Error(`Immutable bundle already exists with different bytes: ${file}`); }
  catch(error) { if((error as NodeJS.ErrnoException).code==='ENOENT') await writeFile(join(destination,file),bytes,{flag:'wx'});else throw error; }
}
console.log(JSON.stringify({directory:destination,manifestSha256:sha(payloads.get('manifest.json')!),coverage,donors:donors.length},null,2));
