/** Explicit one-call paid native-generation check. Exports files only; never touches a device. */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { aiStatus, generateRig } from '../electron/ai.js';
import { importValetonDonors, importValetonPrst, localDeviceEquipment, valetonDonorEquipmentIds, exportDevice, validatePrst } from '../electron/devices.js';

if (process.argv[2] !== '--run-paid') throw new Error('Appel IA payant explicite : live-valeton-ai-smoke.ts --run-paid [dossier PRST] [nom du PRST source]');
const directory = resolve(process.argv[3] || '../tools/valeton_gp150_lab/samples/capture_01/backup');
const sourceName = process.argv[4] || '003-Tweedy OD.prst';
if (sourceName !== basename(sourceName)) throw new Error('Indiquer un nom de PRST source dans le dossier de banque.');
const paths = (await readdir(directory)).filter(name => name.toLowerCase().endsWith('.prst')).sort().map(name => join(directory, name));
const donors = await importValetonDonors(paths);
const source = await importValetonPrst(join(directory, sourceName));
const ids = valetonDonorEquipmentIds(donors);
const status = aiStatus();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const prefix = resolve('artifacts', `valeton-ai-${stamp}`);
await mkdir(resolve('artifacts'), { recursive: true });
const report: Record<string, unknown> = { provider: status.provider, model: status.model, source: sourceName, sourceSha256: source.native?.sha256, donors: donors.length, allowedModels: ids.length, target: 'valeton', hardwareWrites: false, paidCalls: 0 };
try {
  console.log(JSON.stringify({ stage: 'generate', ...report }));
  report.paidCalls = 1;
  const rig = await generateRig({
    target: 'valeton', kind: 'sound', rig: source,
    description: 'Créer un rig blues guitare chaleureux, dynamique et légèrement crunchy. Nom exact BLUES. Rester bref. Utiliser seulement les modèles et contrôles natifs qualifiés fournis, avec un ampli et baffle internes et un court delay discret. Ne sélectionner aucun nouveau NAM ni IR externe ; ne pas ajouter de resourceId. Le module N->S doit rester bypassé. Préserver les paramètres absents/synchronisés opaques. Une occurrence maximum par module, pas de doublon. Réglages concrets, notes françaises courtes.',
  }, [], localDeviceEquipment(), ids);
  await writeFile(`${prefix}.rig.json`, JSON.stringify(rig, null, 2));
  report.generated = true;
  report.blocks = rig.blocks.length;
  const result = await exportDevice(rig, 'valeton', { donors, resources: [], name: rig.name, slot: source.native!.slot });
  const bytes = validatePrst(result.data);
  await writeFile(`${prefix}.prst`, bytes);
  const original = await readFile(join(directory, sourceName));
  report.exported = true;
  report.size = bytes.length;
  report.slot = bytes.readUInt16LE(4);
  report.name = bytes.subarray(44, 60).toString('ascii').replace(/\0.*$/, '');
  report.sha256 = createHash('sha256').update(bytes).digest('hex');
  report.changedBytes = [...bytes].filter((value, index) => value !== original[index]).length;
  report.crcValid = true;
  report.files = [`${prefix}.rig.json`, `${prefix}.prst`];
} catch (error) {
  report.error = error instanceof Error ? error.message : 'Échec natif';
  process.exitCode = 1;
}
await writeFile(`${prefix}.report.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
