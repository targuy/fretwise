/** Reproduce the saved ZZ Top design through both Valeton variants, without personal/device writes. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { aiStatus, configureAISettings, configureGenerationTracing, generateRigVariants } from '../electron/ai.js';
import { decodeValetonPrst, exportDevice, localDeviceEquipment, validatePrst, valetonDonorEquipmentIds } from '../electron/devices.js';
import { loadDonors } from '../electron/donor-bank.js';
import { GenerationTraceVault } from '../electron/generation-trace.js';
import { legacyCredential, validateSettings } from '../electron/settings.js';
import { validateRig } from '../electron/store.js';
import { mergeValetonLibraries, withAutomaticValetonSource } from '../electron/valeton-library.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import type { Rig, ToneResource } from '../src/domain.js';
import { assertAdaptationVariant, assertResourceChain, equipmentResourceKind, resourceEligibleForAI, resourceRole } from '../src/resource-policy.js';

if (process.argv[2] !== '--run-paid') throw new Error('Usage: check-valeton-zz-top.ts --run-paid. Two variants; no device writes.');
assert.ok(process.env.APPDATA, 'APPDATA unavailable.');
const userDirectory = process.argv[3] ? resolve(process.argv[3]) : join(process.env.APPDATA, 'RigStudio');
const databasePath = join(userDirectory, 'library.sqlite');
const settingsPath = join(userDirectory, 'settings.json');
const donorPath = join(userDirectory, 'valeton-donors.json');
const [personalBytes, settingsBytes, donorBytes] = await Promise.all([readFile(databasePath), readFile(settingsPath), readFile(donorPath)]);
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const settings = validateSettings(JSON.parse(settingsBytes.toString('utf8')));
const secrets = new Set<string>();
configureAISettings({ settings: () => settings, key: provider => {
  const key = legacyCredential(provider).key;
  if (key) secrets.add(key);
  return key;
} });
assert.equal(aiStatus().configured, true, 'Existing AI configuration unavailable.');
const require = createRequire(import.meta.url);
const sql = await initSqlJs({ locateFile: file => require.resolve(`sql.js/dist/${file}`) });
const db = new sql.Database(personalBytes);
let resources: ToneResource[], saved: Rig[];
try {
  resources = (db.exec('SELECT document FROM resources')[0]?.values ?? []).map(row => JSON.parse(String(row[0])));
  saved = (db.exec('SELECT document FROM rigs')[0]?.values ?? []).map(row => JSON.parse(String(row[0])));
} finally { db.close(); }
const equipment = [...REFERENCE_CATALOG, ...localDeviceEquipment()];
let source = saved.find(rig => !rig.adaptation && /Boogie country-rock/i.test(rig.name));
let designProvenance = 'personal library snapshot';
if (!source) {
  const tracePath = join(userDirectory, 'generation-traces', '560b13a6-ee0d-474e-9c5d-69830ee85bc9.json');
  const trace = JSON.parse(await readFile(tracePath, 'utf8'));
  const archived = JSON.parse(trace.request.prompt).rig as Rig;
  assert.equal(archived.adaptation?.sourceName, 'Boogie country-rock façon ZZ Top');
  source = { ...archived, id: archived.adaptation!.sourceRigId, revision: archived.adaptation!.sourceRevision,
    adaptation: undefined, native: undefined, generationTrace: undefined };
  designProvenance = `archived generic design from rejected trace ${trace.id}; original musical blocks preserved`;
}
assert.ok(source, 'Saved generic ZZ Top design absent.');
const design = validateRig(source, equipment, resources);
const original = JSON.stringify(design), resourcesOriginal = JSON.stringify(resources);
const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
const donors = mergeValetonLibraries(await loadDonors(donorPath), pack.donors);
const donorOriginal = JSON.stringify(donors);
await mkdir(resolve('artifacts'), { recursive: true });
const directory = await mkdtemp(resolve('artifacts', 'valeton-zz-top-'));
const write = (name: string, value: string | Uint8Array) => writeFile(join(directory, name), value, { flag: 'wx' });
const vault = new GenerationTraceVault(join(directory, 'traces'));
configureGenerationTracing(trace => vault.save(trace), { required: true });
const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(), directory, sourceRigId: design.id, sourceName: design.name, designProvenance,
  inventoryCount: resources.length, donorCount: donors.length, userDirectory,
  qualifiedValetonAmpCaptures: resources.filter(resource => resource.kind === 'nam' && ['amp', 'amp_cab'].includes(resourceRole(resource)) && resourceEligibleForAI(resource, 'valeton')).length,
  provider: aiStatus().provider, model: aiStatus().model,
  hardwareWrites: false, deviceConnections: false, audioQualified: false, officialEditorRoundTrip: false,
  stages: [],
};
try {
  await write('musical-design.json', JSON.stringify(design, null, 2));
  const draft = withAutomaticValetonSource(structuredClone(design), pack.template);
  const result = await generateRigVariants({ description: 'Adapter cette conception boogie country-rock façon ZZ Top : compression légère, Blues Driver, crunch Marshall JCM800 et baffle 4x12. Préserver cette intention ; expliquer les compromis matériels et les choix de captures installées.', kind: design.kind, target: 'valeton', rig: draft },
    resources, equipment, valetonDonorEquipmentIds(donors), undefined, donors,
    async candidate => { await exportDevice(candidate, 'valeton', { resources, donors }); });
  report.unavailable = result.unavailable;
  for (const rig of result.rigs) {
    const variant = rig.adaptation!.variant as 'internal' | 'nam';
    assertAdaptationVariant(rig, variant, resources, equipment, 'valeton');
    assertResourceChain(rig, resources, equipment);
    const exported = await exportDevice(rig, 'valeton', { resources, donors, name: variant === 'internal' ? 'ZZINT' : 'ZZNAM', slot: 105 });
    const bytes = validatePrst(exported.data), decoded = decodeValetonPrst(bytes);
    const modules = rig.blocks.map(block => Number(block.equipmentId.split(':')[1]));
    assert.equal(new Set(modules).size, modules.length);
    assert.deepEqual([...bytes.subarray(120, 120 + modules.length)], modules);
    assert.equal(bytes.readUInt16LE(4), 105);
    let mask = 0;
    for (const block of rig.blocks) {
      const [, moduleText, uidText] = block.equipmentId.split(':');
      const module = Number(moduleText), start = 132 + module * 68;
      const resource = resources.find(item => item.id === block.resourceId);
      const binding = resource?.bindings.find(item => item.target === 'valeton' && item.confirmed);
      const kind = equipmentResourceKind({ id: block.equipmentId });
      const uid = resource ? (kind === 'nam' ? 0x10000000 : 0x0a100000) + binding!.slot! - 1 : Number(uidText);
      assert.equal(bytes.readUInt32LE(start + 4), uid);
      assert.equal(bytes.readUInt16LE(start), Number(block.enabled));
      for (const [key, value] of Object.entries(block.settings)) assert.equal(bytes.readFloatLE(start + 8 + Number(key) * 4), Math.fround(Number(value)));
      if (block.enabled) mask |= 1 << module;
    }
    assert.equal(bytes.readUInt32LE(1092), mask);
    for (let module = 0; module < 12; module++) if (!modules.includes(module)) assert.equal(bytes.readUInt16LE(132 + module * 68), 0);
    const selected = rig.blocks.filter(block => block.enabled && block.resourceId).map(block => {
      const resource = resources.find(item => item.id === block.resourceId)!;
      return { id: resource.id, name: resource.name, role: resourceRole(resource), binding: resource.bindings.find(item => item.target === 'valeton' && item.confirmed) };
    });
    if (selected.some(item => item.role === 'amp_cab')) assert.ok(!rig.blocks.some(block => block.enabled && [4, 6].includes(Number(block.equipmentId.split(':')[1]))));
    await write(`${variant}.rig.json`, JSON.stringify(rig, null, 2));
    await write(`${variant}.prst`, bytes);
    (report.stages as unknown[]).push({ variant, success: true, traceId: rig.generationTrace?.id, blocks: rig.blocks, selected,
      crcValid: true, slot: 105, nativeOrder: modules, activeModules: decoded.blocks.filter(block => block.enabled).map(block => block.equipmentId), sha256: hash(bytes) });
  }
  report.success = result.rigs.length === 2 && result.unavailable.length === 0;
} catch (error) {
  let message = error instanceof Error ? error.message : 'Validation failed.';
  for (const secret of secrets) message = message.split(secret).join('[REDACTED]');
  report.error = message.slice(0, 2400);
  report.success = false;
} finally {
  report.personalDatabaseUnchanged = hash(await readFile(databasePath)) === hash(personalBytes);
  report.settingsUnchanged = hash(await readFile(settingsPath)) === hash(settingsBytes);
  report.personalDonorsUnchanged = hash(await readFile(donorPath)) === hash(donorBytes);
  report.documentsUnchanged = JSON.stringify(design) === original && JSON.stringify(resources) === resourcesOriginal && JSON.stringify(donors) === donorOriginal;
  report.success = report.success === true && report.personalDatabaseUnchanged === true && report.settingsUnchanged === true && report.personalDonorsUnchanged === true && report.documentsUnchanged === true;
  report.finishedAt = new Date().toISOString();
  await write('report.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ directory, success: report.success, report: join(directory, 'report.json') }));
  if (!report.success) process.exitCode = 1;
}
