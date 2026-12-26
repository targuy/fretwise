/** Explicit local data import. No provider calls, device writes or guessed installation paths. */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, constants, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../electron/store.js';
import { localDeviceEquipment, valetonGenerationEquipment } from '../electron/devices.js';
import { loadValetonReferences } from '../electron/valeton-reference.js';
import { tonePresetEquipment } from '../electron/tone-native.js';
import { buildAIContext, canonicalJSON } from '../electron/ai-context.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { resourceEligibleForAI } from '../src/resource-policy.js';
import { REFERENCE_NAM_BANK, planReferenceNamImport } from './reference-nam-bank.js';
import { planHeadRushReferenceBindings } from './headrush-reference-nams.js';
import { headrushBinding, headrushGenerationEquipment } from '../electron/headrush.js';
import { newRig } from '../src/domain.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const invalidate = args.includes('--invalidate-old-valeton-nams');
const valuedOptions = new Set(['--database', '--headrush-observation', '--headrush-mapping']);
const options = new Map<string, string>();
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (valuedOptions.has(arg) && args[index + 1] && !args[index + 1].startsWith('--') && !options.has(arg)) options.set(arg, args[++index]);
  else if (!['--apply', '--invalidate-old-valeton-nams'].includes(arg)) throw new Error(`Argument invalide : ${arg}`);
}
if (!options.has('--database') || options.has('--headrush-observation') !== options.has('--headrush-mapping')) {
  throw new Error('Usage: import-reference-nams --database <library.sqlite> [--invalidate-old-valeton-nams] [--headrush-observation <json> --headrush-mapping <json>] [--apply]');
}
const databasePath = resolve(options.get('--database')!);
const observation = options.has('--headrush-observation') ? JSON.parse(readFileSync(resolve(options.get('--headrush-observation')!), 'utf8')) as unknown : undefined;
const mapping = options.has('--headrush-mapping') ? JSON.parse(readFileSync(resolve(options.get('--headrush-mapping')!), 'utf8')) as unknown : undefined;
if (!existsSync(databasePath)) throw new Error('Bibliothèque existante requise ; aucun fichier vide ne sera créé.');
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Check app processes without returning command lines or secrets. Refuse an uncertain check. */
function requireClosedApplication(): void {
  if (process.platform === 'win32') {
    const command = "$ErrorActionPreference='Stop'; $items=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'RigStudio.exe' -or ($_.Name -eq 'electron.exe' -and $_.CommandLine -match 'RigStudioApp|RigStudio') }); if ($items.Count -gt 0) { exit 3 }";
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, stdio: 'pipe', timeout: 15000 });
  } else {
    const processes = execFileSync('ps', ['-A', '-o', 'comm='], { encoding: 'utf8', timeout: 10000 });
    if (/rigstudio|electron/i.test(processes)) throw new Error('Fermer RigStudio et Electron avant cet import local.');
  }
}

if (apply) requireClosedApplication();
const originalBytes = readFileSync(databasePath);
const beforeSha256 = digest(originalBytes);
const evidenceRoot = resolve('artifacts/reference-nam-imports');
mkdirSync(evidenceRoot, { recursive: true });
const runDirectory = mkdtempSync(join(evidenceRoot, 'import-'));
const candidatePath = join(runDirectory, 'candidate.sqlite');
writeFileSync(candidatePath, originalBytes, { flag: 'wx' });
const equipment = [...REFERENCE_CATALOG, ...localDeviceEquipment(), ...tonePresetEquipment()];
const store = new Store(candidatePath, equipment);
await store.initialize();
try {
  const beforeResources = store.listResources();
  const beforeRigs = canonicalJSON(store.listRigs());
  const plan = planReferenceNamImport(REFERENCE_NAM_BANK, beforeResources, {
    now: new Date().toISOString(), invalidatePreviousValetonNamBindings: invalidate,
  });
  if (plan.resourcesToSave.length) store.saveResources(plan.resourcesToSave);
  const headrushPlan = observation === undefined ? undefined : planHeadRushReferenceBindings(REFERENCE_NAM_BANK, store.listResources(), observation, mapping);
  if (headrushPlan?.resourcesToSave.length) store.saveResources(headrushPlan.resourcesToSave);
  if (canonicalJSON(store.listRigs()) !== beforeRigs) throw new Error('Import annulé : modification inattendue des rigs.');
  const resources = store.listResources();
  const references = resources.filter(resource => plan.referenceIds.includes(resource.id));
  // Installed captures belong to device adaptation, never the independent
  // musical conception. Validate this declared GP-150 bank against that target.
  const valetonPack = await loadValetonReferences(resolve('resources/valeton-gp150/v1'));
  const context = buildAIContext({ description: 'Adapter un son aux références NAM ampli + baffle installées sur le GP-150.',
    kind: 'sound', target: 'valeton', language: 'fr',
    equipment: valetonGenerationEquipment(valetonPack.template, valetonPack.donors), resources });
  const eligibleReferences = context.manifest.resources.filter(item => plan.referenceIds.includes(item.id) && item.eligible);
  const previousIDs = new Set(beforeResources.map(resource => resource.id));
  for (const id of plan.addedIds) {
    if (previousIDs.has(id) || !eligibleReferences.some(resource => resource.id === id)) throw new Error('Nouvelle référence absente des choix IA.');
  }
  let headrushVerification: object | undefined;
  if (headrushPlan) {
    const bankIds = new Set(headrushPlan.bindings.map(binding => binding.id));
    const nativeContext = buildAIContext({ description: 'Choisir la variante NAM adaptée au son demandé parmi les références installées.',
      kind: 'sound', target: 'headrush', language: 'fr', equipment: headrushGenerationEquipment(), resources });
    const admitted = new Set(nativeContext.manifest.resources.filter(item => item.eligible).map(item => item.id));
    const usable = resources.filter(resource => bankIds.has(resource.id) && resourceEligibleForAI(resource, 'headrush'));
    for (const resource of usable) {
      if (!admitted.has(resource.id)) throw new Error('Variante HeadRush absente du contexte IA.');
      const rig = { ...newRig(), name: 'REF NAM', blocks: [{ id: randomUUID(), equipmentId: 'headrush:Neural Amp Modeler',
        name: resource.name.slice(0, 150), enabled: true, settings: { Doubling: false }, resourceId: resource.id }] };
      const binding = headrushBinding(rig, resources) as { blocks: { files?: Record<string, string> }[] };
      const fileName = resource.bindings.find(binding => binding.target === 'headrush')!.fileName!;
      if (binding.blocks.length !== 1 || !Object.values(binding.blocks[0].files ?? {}).includes(fileName)) throw new Error('Chemin NAM perdu pendant la compilation du rig HeadRush.');
    }
    headrushVerification = { ...headrushPlan.counts, observationSha256: headrushPlan.observationSha256,
      eligibleAndCompiledPaths: usable.length, promptBytes: nativeContext.manifest.promptBytes,
      bankFileCount: headrushPlan.bindings.length, hardwareTransferTested: false };
  }
  const candidateBytes = readFileSync(candidatePath);
  let backupPath: string | undefined;
  let published = false;
  if (apply && (plan.resourcesToSave.length || headrushPlan?.resourcesToSave.length)) {
    requireClosedApplication();
    if (digest(readFileSync(databasePath)) !== beforeSha256) throw new Error('Bibliothèque modifiée depuis sa lecture : aucun changement appliqué.');
    const token = randomUUID();
    backupPath = join(dirname(databasePath), `library.before-reference-nams-${token}.sqlite`);
    copyFileSync(databasePath, backupPath, constants.COPYFILE_EXCL);
    if (digest(readFileSync(backupPath)) !== beforeSha256) throw new Error('Sauvegarde incohérente : aucun changement appliqué.');
    const temporaryPath = `${databasePath}.reference-${token}.tmp`;
    const descriptor = openSync(temporaryPath, 'wx', 0o600);
    try { writeFileSync(descriptor, candidateBytes); fsyncSync(descriptor); } finally { closeSync(descriptor); }
    requireClosedApplication();
    if (digest(readFileSync(databasePath)) !== beforeSha256) throw new Error('Bibliothèque modifiée pendant la préparation : aucun changement appliqué.');
    renameSync(temporaryPath, databasePath);
    published = true;
    if (digest(readFileSync(databasePath)) !== digest(candidateBytes)) throw new Error('Contrôle après publication échoué ; sauvegarde conservée.');
  }
  const report = {
    schemaVersion: 'rigstudio.reference-nam-import.v1', createdAt: new Date().toISOString(),
    bank: REFERENCE_NAM_BANK.id, databasePath, mode: apply ? 'apply' : 'preview', published,
    beforeSha256, candidateSha256: digest(candidateBytes), backupPath, ...plan.counts,
    resourceCountBefore: beforeResources.length, resourceCountAfter: resources.length,
    rigsUnchanged: true, hardwareWrites: false, providerCalls: false,
    referenceCandidates: Object.fromEntries((['reference', 'headrush', 'valeton'] as const).map(target =>
      [target, target === 'reference' ? 0 : references.filter(resource => resourceEligibleForAI(resource, target)).length])),
    valetonContextBytes: context.manifest.promptBytes, headrushVerification,
    references: references.map(({ id, name, role, aiEnabled, bindings }) => ({ id, name, role, aiEnabled, bindings })),
    invalidatedIds: plan.invalidatedIds,
  };
  const reportPath = join(runDirectory, 'report.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...report, references: undefined, invalidatedIds: undefined, reportPath }, null, 2));
} finally { store.close(); }
