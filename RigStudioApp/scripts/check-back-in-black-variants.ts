/** Four paid adaptations of an existing design; isolated files, no library/device writes. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { aiStatus, configureAISettings, configureGenerationTracing, generateRig } from '../electron/ai.js';
import { decodeValetonPrst, exportDevice, localDeviceEquipment, validatePrst } from '../electron/devices.js';
import { GenerationTraceVault } from '../electron/generation-trace.js';
import { configureHeadrushRuntime, HeadrushWorker } from '../electron/headrush-runtime.js';
import { legacyCredential, validateSettings } from '../electron/settings.js';
import { validateRig } from '../electron/store.js';
import { withAutomaticValetonSource } from '../electron/valeton-library.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import type { Rig, ToneResource } from '../src/domain.js';
import { assertAdaptationVariant, assertResourceChain, equipmentResourceKind, resourceRole } from '../src/resource-policy.js';
import { adaptationDraft } from '../src/rig-workflow.js';

if (process.argv[2] !== '--run-paid') throw new Error(
  'Usage: check-back-in-black-variants.ts --run-paid [existing musical-design.json]. Four generation requests; no device writes.');
const designPath = resolve(process.argv[3] ??
  'artifacts/back-in-black-workflow-2026-10-24T09-08-34-441Z/musical-design.json');
assert.ok(process.env.APPDATA, 'APPDATA unavailable.');
// Explicit profile avoids MSIX AppData virtualization when testing the installed app.
const userDirectory = process.argv[4] ? resolve(process.argv[4]) : join(process.env.APPDATA, 'RigStudio');
const targets = process.argv[5] === 'headrush' ? ['headrush'] as const
  : process.argv[5] === 'valeton' ? ['valeton'] as const : ['headrush', 'valeton'] as const;
const databasePath = join(userDirectory, 'library.sqlite');
const settingsPath = join(userDirectory, 'settings.json');
const [designBytes, personalBytes, settingsBytes] = await Promise.all([
  readFile(designPath), readFile(databasePath), readFile(settingsPath),
]);
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const settings = validateSettings(JSON.parse(settingsBytes.toString('utf8')));
const usedSecrets = new Set<string>();
configureAISettings({ settings: () => settings, key: provider => {
  const key = legacyCredential(provider).key;
  if (key) usedSecrets.add(key);
  return key;
} });
assert.equal(aiStatus().configured, true, 'Existing AI configuration unavailable.');
const require = createRequire(import.meta.url);
const sql = await initSqlJs({ locateFile: file => require.resolve(`sql.js/dist/${file}`) });
const db = new sql.Database(personalBytes);
let resources: ToneResource[];
try {
  resources = (db.exec('SELECT document FROM resources')[0]?.values ?? [])
    .map(row => JSON.parse(String(row[0])) as ToneResource);
} finally { db.close(); }
const pack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
const equipment = [...REFERENCE_CATALOG, ...localDeviceEquipment()];
const design = validateRig(JSON.parse(designBytes.toString('utf8')), equipment, []);
assert.ok(design.blocks.every(block => !block.resourceId && !equipmentResourceKind({ id: block.equipmentId })),
  'Reuse a generic musical design, not an existing device adaptation.');
const original = JSON.stringify(design), resourcesOriginal = JSON.stringify(resources);
const nativeSources = [pack.template, ...pack.donors.map(donor => Buffer.from(donor.dataBase64, 'base64'))];
const nativeHashes = nativeSources.map(hash);
await mkdir(resolve('artifacts'), { recursive: true });
const directory = await mkdtemp(resolve('artifacts', 'back-in-black-variants-'));
const write = (name: string, bytes: string | Uint8Array) => writeFile(join(directory, name), bytes, { flag: 'wx' });
const vault = new GenerationTraceVault(join(directory, 'traces'));
configureGenerationTracing(trace => vault.save(trace), { required: true });
const worker = new HeadrushWorker(resolve('native-dist/headrush-worker/headrush-worker.exe'));
const workerValidations: Record<string, unknown>[] = [];
configureHeadrushRuntime({
  connection: () => ({ host: '127.0.0.1', allowWrite: false, revision: 0 }),
  dataDirectory: join(directory, 'native'),
  request: async (action, payload) => {
    if (action !== 'validate') throw new Error('Offline campaign permits only native validation.');
    const result = await worker.request(action, payload);
    workerValidations.push(result);
    return result;
  },
});

function auditValeton(rig: Rig, data: Uint8Array, variant: 'internal' | 'nam') {
  const bytes = validatePrst(data), decoded = decodeValetonPrst(bytes);
  assert.equal(bytes.readUInt16LE(4), 105, 'Explicit candidate slot 105 (UI slot 106).');
  const parameters: { module: number; key: string; requested: number; actual: number }[] = [];
  const modules = rig.blocks.map(block => Number(block.equipmentId.split(':')[1]));
  let mask = 0;
  for (const block of rig.blocks) {
    const [, moduleText, uidText] = block.equipmentId.split(':');
    const module = Number(moduleText), start = 132 + module * 68;
    const resource = resources.find(item => item.id === block.resourceId);
    const binding = resource?.bindings.find(item => item.target === 'valeton' && item.confirmed);
    const kind = equipmentResourceKind({ id: block.equipmentId });
    const expectedUid = resource ? (kind === 'nam' ? 0x10000000 : 0x0a100000) + binding!.slot! - 1 : Number(uidText);
    assert.equal(bytes.readUInt32LE(start + 4), expectedUid, `Module ${module}: exact native identity.`);
    assert.equal(bytes.readUInt16LE(start), Number(block.enabled));
    assert.equal(bytes.readUInt16LE(start + 2), 0, 'Secondary flag remains qualified.');
    if (block.enabled) mask |= 1 << module;
    for (const [key, value] of Object.entries(block.settings)) {
      assert.equal(typeof value, 'number');
      const actual = bytes.readFloatLE(start + 8 + Number(key) * 4);
      assert.equal(actual, Math.fround(Number(value)), `Module ${module}, parameter ${key}.`);
      parameters.push({ module, key, requested: Number(value), actual });
    }
  }
  assert.equal(bytes.readUInt32LE(1092), mask);
  assert.deepEqual([...bytes.subarray(120, 120 + modules.length)], modules);
  for (let module = 0; module < 12; module++) {
    if (!modules.includes(module)) assert.equal(bytes.readUInt16LE(132 + module * 68), 0, 'Omitted module bypassed.');
  }
  if (variant === 'nam') assert.equal(bytes.readUInt16LE(42), 1, 'NAM playback mode.');
  else assert.ok(decoded.blocks.filter(block => block.enabled).every(block => !equipmentResourceKind({ id: block.equipmentId })));
  const source = Buffer.from(rig.native!.dataBase64, 'base64');
  const mutable = (offset: number) => offset >= 4 && offset < 6 || offset >= 14 && offset < 16 ||
    offset >= 42 && offset < 60 || offset >= 120 && offset < 948 || offset >= 1092 && offset < 1096;
  for (let offset = 0; offset < bytes.length; offset++) {
    if (!mutable(offset)) assert.equal(bytes[offset], source[offset], `Opaque byte ${offset}.`);
  }
  return { crcValid: true, slot: 105, activationMask: mask, parameterCount: parameters.length, parameters,
    activeModules: decoded.blocks.filter(block => block.enabled).map(block => block.equipmentId), opaqueEnvelopePreserved: true };
}

const report: Record<string, unknown> = {
  directory, startedAt: new Date().toISOString(), reusedMusicalDesign: designPath, designSha256: hash(designBytes),
  inventoryCount: resources.length, inventorySha256: hash(personalBytes), provider: aiStatus().provider, model: aiStatus().model,
  generationRequests: 0, expectedGenerationRequests: targets.length * 2, hardwareWrites: false, deviceConnections: false,
  audioQualified: false, officialEditorRoundTrip: false, stages: [],
};
const rigs: Rig[] = [];
try {
  await write('musical-design.json', JSON.stringify(design, null, 2));
  for (const target of targets) {
    for (const variant of ['internal', 'nam'] as const) {
      const stage: Record<string, unknown> = { target, variant, success: false };
      (report.stages as unknown[]).push(stage);
      console.log(JSON.stringify({ stage: 'adaptation', target, variant, directory }));
      try {
        const draft = target === 'valeton'
          ? withAutomaticValetonSource(adaptationDraft(design, target), pack.template) : adaptationDraft(design, target);
        draft.generationTrace = undefined;
        draft.adaptation = { ...draft.adaptation!, variant, preferred: false };
        const name = target === 'valeton' ? (variant === 'internal' ? 'BIBINT' : 'BIBNAM') : `#RS BIB ${variant}`;
        report.generationRequests = Number(report.generationRequests) + 1;
        const adapted = await generateRig({
          description: `Adapter la conception conservée « ${design.name} » : ${design.description}. Préserver son intention et présenter les modèles internes et les captures comme deux choix de même importance. Expliquer les écarts et réglages sans prétendre avoir écouté les captures.`,
          kind: design.kind, target, variant, rig: draft,
        }, resources, equipment, [], undefined, pack.donors,
        async candidate => { await exportDevice(candidate, target, { resources, donors: pack.donors }); });
        assertAdaptationVariant(adapted, variant, resources, equipment, target);
        assertResourceChain(adapted, resources, equipment);
        assert.equal(adapted.adaptation?.sourceRigId, design.id);
        assert.equal(adapted.adaptation?.variant, variant);
        assert.ok(!rigs.some(rig => rig.id === adapted.id) && adapted.id !== design.id);
        const exported = await exportDevice(adapted, target, { resources, donors: pack.donors, name, slot: 105 });
        const stem = `${target}-${variant}`;
        const fileName = target === 'valeton' ? `${stem}.prst` : `${stem}.headrush.binding.json`;
        const nativeValidation = target === 'valeton' ? auditValeton(adapted, exported.data, variant) : workerValidations.at(-1);
        await write(`${stem}.rig.json`, JSON.stringify(adapted, null, 2));
        await write(fileName, exported.data);
        rigs.push(adapted);
        Object.assign(stage, { success: true, rigId: adapted.id, traceId: adapted.generationTrace?.id,
          fileName, sha256: hash(exported.data), nativeValidation, exportMessage: exported.message,
          blocks: adapted.blocks, selected: adapted.blocks.filter(block => block.enabled && block.resourceId).map(block => {
            const resource = resources.find(item => item.id === block.resourceId)!;
            return { id: resource.id, name: resource.name, role: resourceRole(resource),
              binding: resource.bindings.find(item => item.target === target && item.confirmed) };
          }) });
      } catch (error) {
        let message = error instanceof Error ? error.message : 'Validation failed.';
        for (const secret of usedSecrets) message = message.split(secret).join('[REDACTED]');
        stage.error = message.slice(0, 2400);
      }
      assert.equal(JSON.stringify(design), original, 'Generic design mutated.');
      assert.equal(JSON.stringify(resources), resourcesOriginal, 'Inventory snapshot mutated.');
      assert.deepEqual(nativeSources.map(hash), nativeHashes, 'Native source/donor mutated.');
    }
  }
} finally {
  worker.close();
  report.personalDatabaseUnchanged = hash(await readFile(databasePath)) === hash(personalBytes);
  report.settingsUnchanged = hash(await readFile(settingsPath)) === hash(settingsBytes);
  report.designFileUnchanged = hash(await readFile(designPath)) === hash(designBytes);
  report.sourceDocumentsUnchanged = JSON.stringify(design) === original && JSON.stringify(resources) === resourcesOriginal;
  report.nativeSourcesUnchanged = JSON.stringify(nativeSources.map(hash)) === JSON.stringify(nativeHashes);
  report.success = rigs.length === targets.length * 2 && report.personalDatabaseUnchanged === true && report.settingsUnchanged === true &&
    report.designFileUnchanged === true && report.sourceDocumentsUnchanged === true && report.nativeSourcesUnchanged === true;
  report.finishedAt = new Date().toISOString();
  await write('report.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ directory, success: report.success, passedVariants: rigs.length, report: join(directory, 'report.json') }));
  if (!report.success) process.exitCode = 1;
}
