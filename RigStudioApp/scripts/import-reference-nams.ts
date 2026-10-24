/** Explicit local data import. No provider calls, device writes or guessed installation paths. */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, constants, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Store } from '../electron/store.js';
import { localDeviceEquipment } from '../electron/devices.js';
import { tonePresetEquipment } from '../electron/tone-native.js';
import { buildAIContext, canonicalJSON } from '../electron/ai-context.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { resourceEligibleForAI } from '../src/resource-policy.js';
import { REFERENCE_NAM_BANK, planReferenceNamImport } from './reference-nam-bank.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const invalidate = args.includes('--invalidate-old-valeton-nams');
const databaseArgument = args.indexOf('--database');
const accepted = new Set(['--apply', '--invalidate-old-valeton-nams', '--database']);
if (databaseArgument < 0 || !args[databaseArgument + 1] || args.some((arg, index) => index !== databaseArgument + 1 && !accepted.has(arg))) {
  throw new Error('Usage: import-reference-nams --database <library.sqlite> [--invalidate-old-valeton-nams] [--apply]');
}
const databasePath = resolve(args[databaseArgument + 1]);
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
  if (canonicalJSON(store.listRigs()) !== beforeRigs) throw new Error('Import annulé : modification inattendue des rigs.');
  const resources = store.listResources();
  const references = resources.filter(resource => plan.referenceIds.includes(resource.id));
  const context = buildAIContext({ description: 'Rechercher un son dans les références NAM ampli + baffle de l’utilisateur.',
    kind: 'sound', target: 'reference', language: 'fr', equipment: REFERENCE_CATALOG, resources });
  const eligibleReferences = context.manifest.resources.filter(item => plan.referenceIds.includes(item.id) && item.eligible);
  const previousIDs = new Set(beforeResources.map(resource => resource.id));
  for (const id of plan.addedIds) {
    if (previousIDs.has(id) || !eligibleReferences.some(resource => resource.id === id)) throw new Error('Nouvelle référence absente des choix IA.');
  }
  const candidateBytes = readFileSync(candidatePath);
  let backupPath: string | undefined;
  let published = false;
  if (apply && plan.resourcesToSave.length) {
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
      [target, references.filter(resource => resourceEligibleForAI(resource, target)).length])),
    genericContextBytes: context.manifest.promptBytes,
    references: references.map(({ id, name, role, aiEnabled, bindings }) => ({ id, name, role, aiEnabled, bindings })),
    invalidatedIds: plan.invalidatedIds,
  };
  const reportPath = join(runDirectory, 'report.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...report, references: undefined, invalidatedIds: undefined, reportPath }, null, 2));
} finally { store.close(); }
