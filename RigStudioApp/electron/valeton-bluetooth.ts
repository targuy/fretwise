/** Main-process GP-150 Bluetooth boundary. Discovery and reading never authorize a write. */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Rig, ToneResource, ValetonBleDevice, ValetonBleInventory, ValetonBleReadResult,
  ValetonBleScanResult, ValetonBleSlot, ValetonBleTestResult, ValetonBleSaveResult } from '../src/domain.js';
import { decodeValetonPrst, exportDevice, validatePrst, type ValetonDonor } from './devices.js';
import { withAutomaticValetonSource } from './valeton-library.js';
import { inferDesignTarget } from '../src/rig-workflow.js';

export type ValetonBleAction = 'gp150.scan' | 'gp150.inventory' | 'gp150.read' | 'gp150.test' | 'gp150.save'
  | 'gp150.resource.inspect' | 'gp150.resource.preview' | 'gp150.resource.apply'
  | 'gp150.resource.delete.preview' | 'gp150.resource.delete.apply';
export interface ValetonResourceOperation {
  request: Runtime['request']; evidenceDirectory: string;
  beginWrite: () => void; finishWrite: (recoveryRequired: boolean) => void;
}
interface Runtime {
  request: (action: ValetonBleAction, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  evidenceDirectory: string; template: Uint8Array;
  donors: () => ValetonDonor[]; resources: () => ToneResource[];
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Réponse Bluetooth GP-150 invalide.');
  return value as Record<string, unknown>;
}
function label(value: unknown, max = 256): string {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x08\x0b-\x1f]/.test(value)) throw new Error('Libellé Bluetooth GP-150 invalide.');
  return value;
}
function address(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2}(?::[0-9a-f]{2}){5}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(value)) {
    throw new Error('Sélectionnez un GP-150 détecté par Bluetooth.');
  }
  return value;
}
function presetSlot(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 199) throw new Error('Choisissez un slot GP-150 de 0 à 199.');
  return Number(value);
}
function strings(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 256) throw new Error('Liste Bluetooth GP-150 invalide.');
  return value.map(item => label(item, 2000));
}
function device(value: unknown): ValetonBleDevice {
  const input = object(value);
  const result: ValetonBleDevice = { id: address(input.id), name: label(input.name) };
  if (input.firmware !== undefined) result.firmware = label(input.firmware);
  if (input.services !== undefined) result.services = strings(input.services);
  if (input.rssi !== undefined) {
    if (typeof input.rssi !== 'number' || !Number.isFinite(input.rssi)) throw new Error('Signal Bluetooth GP-150 invalide.');
    result.rssi = input.rssi;
  }
  return result;
}
function slots(value: unknown, maximum: number, table: string): ValetonBleSlot[] {
  if (!Array.isArray(value) || value.length > maximum + 1) throw new Error('Inventaire Bluetooth GP-150 invalide.');
  const seen = new Set<number>();
  return value.map(item => {
    const input = object(item), slot = input.slot;
    if (!Number.isInteger(slot) || Number(slot) < 0 || Number(slot) > maximum || seen.has(Number(slot))) throw new Error('Slot Bluetooth GP-150 invalide ou dupliqué.');
    seen.add(Number(slot));
    if (input.empty !== undefined && typeof input.empty !== 'boolean') throw new Error('État de slot Bluetooth GP-150 invalide.');
    if (typeof input.name !== 'string' || input.name.length > 4096) throw new Error(`Libellé Bluetooth GP-150 invalide : ${table}, slot ${slot}, type ou longueur inattendu.`);
    if (input.name.length > 256 || /[\x00-\x1f\x7f\ufffd]/.test(input.name)) {
      // An unreadable name is not an empty slot and cannot identify installed content.
      // Retain escaped evidence instead of stripping bytes into a plausible model name.
      return { slot: Number(slot), name: `Nom illisible (slot ${slot})`, empty: false,
        invalidName: true, rawNameEscaped: JSON.stringify(input.name) };
    }
    return { slot: Number(slot), name: label(input.name), ...(input.empty === undefined ? {} : { empty: input.empty as boolean }) };
  });
}

/** One operation at a time; no renderer paths, automatic retries, or implicit device writes. */
export class ValetonBluetooth {
  private busy = false;
  private recoveryRequired = false;
  private testInFlight = false;
  constructor(private readonly runtime: Runtime) {
    if (!isAbsolute(runtime.evidenceDirectory)) throw new Error('Dossier de sauvegarde Bluetooth absolu requis.');
  }
  /** Closing the application must not terminate an upload or its restoration. */
  isTesting(): boolean { return this.testInFlight; }
  isWriting(): boolean { return this.testInFlight; }
  /** Trusted main-process resource service shares every BLE and shutdown guard. */
  resourceOperation<T>(writing: boolean, task: (operation: ValetonResourceOperation) => Promise<T>): Promise<T> {
    if (writing && this.recoveryRequired) throw new Error('Un résultat Bluetooth GP-150 reste incertain. Vérifiez le pédalier et les fichiers de récupération avant tout nouvel envoi.');
    return this.exclusive(async () => {
      let started = false;
      if (writing) this.testInFlight = true;
      try {
        return await task({ request: this.runtime.request, evidenceDirectory: this.runtime.evidenceDirectory,
          beginWrite: () => {
            if (!writing || started) throw new Error('Frontière d’écriture de ressource GP-150 invalide.');
            started = true; this.recoveryRequired = true;
          },
          finishWrite: recoveryRequired => {
            if (!writing || !started || typeof recoveryRequired !== 'boolean') throw new Error('Résultat d’écriture de ressource GP-150 invalide.');
            this.recoveryRequired = recoveryRequired;
          },
        });
      } finally { if (writing) this.testInFlight = false; }
    });
  }
  private async exclusive<T>(task: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Une opération Bluetooth GP-150 est déjà en cours.');
    this.busy = true;
    try { return await task(); } finally { this.busy = false; }
  }
  private evidencePath(value: unknown): string {
    const path = label(value, 4096);
    const inside = relative(resolve(this.runtime.evidenceDirectory), resolve(path));
    if (!isAbsolute(path) || !inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) throw new Error('Chemin de sauvegarde Bluetooth GP-150 invalide.');
    return path;
  }
  scan(): Promise<ValetonBleScanResult> {
    return this.exclusive(async () => {
      const result = await this.runtime.request('gp150.scan', {});
      if (!Array.isArray(result.devices) || result.devices.length > 256) throw new Error('Détection Bluetooth GP-150 invalide.');
      return { devices: result.devices.map(device), ...(typeof result.message === 'string' ? { message: label(result.message, 2000) } : {}) };
    });
  }
  inventory(selected: unknown): Promise<ValetonBleInventory> {
    const selectedAddress = address(selected);
    return this.exclusive(async () => {
      const result = await this.runtime.request('gp150.inventory', { address: selectedAddress, evidenceDir: this.runtime.evidenceDirectory });
      const found = device(result.device);
      if (found.id.toLowerCase() !== selectedAddress.toLowerCase()) throw new Error('L’identité Bluetooth a changé pendant la lecture.');
      // The GP-150 reports 101 NAM/SnapTone records, including unused slots.
      // Preserve raw indices; the PRST compiler still supports NAM slots 1..20.
      const nams = slots(result.nams, 100, 'NAM').map(entry => ({ ...entry,
        ...(!entry.invalidName && !entry.empty && entry.name.trim() && entry.slot >= 1 && entry.slot <= 20
          ? { rigSlot: entry.slot } : {}) }));
      const presets = slots(result.presets, 199, 'presets'), irs = slots(result.irs, 19, 'IR'), snaptones = slots(result.snaptones, 100, 'SnapTone');
      const unreadable = [['presets', presets], ['NAM', nams], ['IR', irs], ['SnapTone', snaptones]] as const;
      return { device: found, presets, nams, irs, snaptones,
        ...(typeof result.observedAt === 'string' ? { observedAt: label(result.observedAt) } : {}), warnings: [
          ...strings(result.warnings) ?? [], ...unreadable.flatMap(([table, rows]) => rows.filter(row => row.invalidName)
            .map(row => `Nom illisible dans ${table}, index ${row.slot}. Emplacement conservé comme occupé ; aucune ressource confirmée depuis ce nom.`)),
        ] };
    });
  }
  readPreset(selected: unknown, destination: unknown): Promise<ValetonBleReadResult> {
    const selectedAddress = address(selected), slot = presetSlot(destination);
    return this.exclusive(async () => {
      const result = await this.runtime.request('gp150.read', { address: selectedAddress, slot, evidenceDir: this.runtime.evidenceDirectory });
      if (typeof result.prstBase64 !== 'string' || result.prstBase64.length !== 1504) throw new Error('Preset Bluetooth GP-150 incomplet.');
      const bytes = validatePrst(Buffer.from(result.prstBase64, 'base64'));
      if (bytes.toString('base64') !== result.prstBase64 || bytes.readUInt16LE(4) !== slot || result.slot !== slot) throw new Error('La relecture Bluetooth ne correspond pas au slot demandé.');
      const rig = decodeValetonPrst(bytes);
      return { rig, slot, name: rig.name,
        ...(result.backupPath === undefined ? {} : { backupPath: this.evidencePath(result.backupPath) }) };
    });
  }
  testRig(selected: unknown, destination: unknown, rig: Rig, confirmed: unknown): Promise<ValetonBleTestResult> {
    if (confirmed !== true) throw new Error('Confirmez le test GP-150 avec sauvegarde, envoi, relecture et restauration.');
    if (this.recoveryRequired) throw new Error('Un résultat Bluetooth GP-150 reste incertain. Vérifiez le pédalier et les fichiers de récupération avant tout nouvel envoi.');
    const selectedAddress = address(selected), slot = presetSlot(destination);
    if (inferDesignTarget(rig) !== 'valeton') throw new Error('Choisissez une adaptation GP-150 avant le test Bluetooth.');
    return this.exclusive(async () => {
      this.testInFlight = true;
      try {
      const source = withAutomaticValetonSource(rig, this.runtime.template);
      const output = await exportDevice(source, 'valeton', { slot, name: 'RSTEST', format: 'native',
        donors: this.runtime.donors(), resources: this.runtime.resources() });
      const bytes = validatePrst(output.data);
      if (bytes.readUInt16LE(4) !== slot) throw new Error('Le preset compilé ne correspond pas au slot demandé.');
      // A lost response must never make a second test overwrite the recovery snapshot.
      // The worker additionally persists this guard across application restarts.
      this.recoveryRequired = true;
      const result = await this.runtime.request('gp150.test', { address: selectedAddress, slot,
        prstBase64: bytes.toString('base64'), evidenceDir: this.runtime.evidenceDirectory, confirmed: true });
      if (result.preflightFailed === true && result.writeStarted === false &&
          result.verified === undefined && result.restored === undefined && result.backupPath === undefined &&
          typeof result.message === 'string') {
        // This structured statement comes from the trusted worker's pre-effect
        // boundary. Unknown transport errors must retain the uncertainty latch.
        const message = label(result.message, 2000);
        this.recoveryRequired = false;
        throw new Error(message);
      }
      if (typeof result.ok !== 'boolean' || typeof result.verified !== 'boolean' || typeof result.restored !== 'boolean' ||
          result.ok !== (result.verified && result.restored && result.recoveryRequired !== true)) throw new Error('Résultat du test Bluetooth incomplet. Vérifiez le GP-150 avant toute nouvelle tentative.');
      for (const key of ['deviceRestored', 'selectionRestored', 'recoveryRequired']) {
        if (result[key] !== undefined && typeof result[key] !== 'boolean') throw new Error('État de restauration Bluetooth GP-150 invalide.');
      }
      if (result.restored && (result.deviceRestored === false || result.selectionRestored === false)) throw new Error('Restauration Bluetooth GP-150 incohérente.');
      const report: ValetonBleTestResult = { ok: result.ok, verified: result.verified, restored: result.restored, backupPath: this.evidencePath(result.backupPath),
        ...(typeof result.deviceRestored === 'boolean' ? { deviceRestored: result.deviceRestored } : {}),
        ...(typeof result.selectionRestored === 'boolean' ? { selectionRestored: result.selectionRestored } : {}),
        ...(typeof result.recoveryRequired === 'boolean' ? { recoveryRequired: result.recoveryRequired } : {}),
        ...(result.reportPath === undefined ? {} : { reportPath: this.evidencePath(result.reportPath) }),
        ...(result.pendingPath === undefined ? {} : { pendingPath: this.evidencePath(result.pendingPath) }),
        message: typeof result.message === 'string' ? label(result.message, 2000) : result.ok
          ? 'Test GP-150 vérifié. Le preset original a été restauré et relu.'
          : result.restored ? 'Le test GP-150 a échoué. Le preset original a été restauré et relu.'
            : 'Restauration GP-150 non confirmée. Conservez la sauvegarde et vérifiez l’appareil avant toute nouvelle tentative.',
        warnings: strings(result.warnings) };
      this.recoveryRequired = !report.restored || report.recoveryRequired === true;
      return report;
      } finally { this.testInFlight = false; }
    });
  }
  /** Save once with the displayed native name; the worker backs up and verifies before success. */
  saveRig(selected: unknown, destination: unknown, rig: Rig, requestedName: unknown,
          confirmed: unknown): Promise<ValetonBleSaveResult> {
    if (confirmed !== true) throw new Error('Confirmez l’enregistrement sur le GP-150 avec sauvegarde et relecture.');
    if (this.recoveryRequired) throw new Error('Un résultat Bluetooth GP-150 reste incertain. Vérifiez le pédalier et les fichiers de récupération avant tout nouvel envoi.');
    const selectedAddress = address(selected), slot = presetSlot(destination);
    if (typeof requestedName !== 'string' || !/^[\x20-\x7e]{1,8}$/.test(requestedName) ||
        !requestedName.trim() || requestedName !== requestedName.trim()) {
      throw new Error('Nom GP-150 : 1 à 8 caractères ASCII imprimables, sans espaces au début ou à la fin.');
    }
    const name = requestedName;
    if (inferDesignTarget(rig) !== 'valeton') throw new Error('Choisissez une adaptation GP-150 avant l’enregistrement Bluetooth.');
    return this.exclusive(async () => {
      this.testInFlight = true;
      try {
        const source = withAutomaticValetonSource(rig, this.runtime.template);
        const output = await exportDevice(source, 'valeton', { slot, name, format: 'native',
          donors: this.runtime.donors(), resources: this.runtime.resources() });
        const bytes = validatePrst(output.data);
        if (bytes.readUInt16LE(4) !== slot || decodeValetonPrst(bytes).name !== name) {
          throw new Error('Le preset compilé ne correspond pas au nom et au slot demandés.');
        }
        this.recoveryRequired = true;
        const result = await this.runtime.request('gp150.save', { address: selectedAddress, slot, name,
          prstBase64: bytes.toString('base64'), evidenceDir: this.runtime.evidenceDirectory, confirmed: true });
        if (result.preflightFailed === true && result.writeStarted === false &&
            result.saved === undefined && result.verified === undefined && result.restored === undefined &&
            result.backupPath === undefined && typeof result.message === 'string') {
          const message = label(result.message, 2000);
          this.recoveryRequired = false;
          throw new Error(message);
        }
        if (typeof result.ok !== 'boolean' || typeof result.saved !== 'boolean' ||
            typeof result.verified !== 'boolean' || typeof result.restored !== 'boolean' ||
            result.slot !== slot || result.name !== name ||
            result.ok !== (result.saved && result.verified && !result.restored && result.recoveryRequired !== true) ||
            (result.saved && (!result.verified || result.restored))) {
          throw new Error('Résultat de l’enregistrement Bluetooth incomplet. Vérifiez le GP-150 avant toute nouvelle tentative.');
        }
        for (const key of ['deviceRestored', 'selectionRestored', 'recoveryRequired', 'initialModified', 'initialEditBufferRestored', 'selectedEditBufferMatchesStored', 'restoredSelectionEditBufferMatchesStored']) {
          if (result[key] !== undefined && typeof result[key] !== 'boolean') throw new Error('État de restauration Bluetooth GP-150 invalide.');
        }
        if (result.restored && (result.deviceRestored === false || result.selectionRestored === false)) {
          throw new Error('Restauration Bluetooth GP-150 incohérente.');
        }
        if (result.verificationLevel !== undefined && result.verificationLevel !== 'stored-preset-and-selection') {
          throw new Error('Résultat de l’enregistrement Bluetooth incomplet. Vérifiez le GP-150 avant toute nouvelle tentative.');
        }
        const report: ValetonBleSaveResult = {
          ok: result.ok, saved: result.saved, verified: result.verified, restored: result.restored, slot, name,
          backupPath: this.evidencePath(result.backupPath),
          ...(result.verificationLevel === 'stored-preset-and-selection' ? { verificationLevel: result.verificationLevel } : {}),
          ...(typeof result.selectedEditBufferMatchesStored === 'boolean' ? { selectedEditBufferMatchesStored: result.selectedEditBufferMatchesStored } : {}),
          ...(typeof result.restoredSelectionEditBufferMatchesStored === 'boolean' ? { restoredSelectionEditBufferMatchesStored: result.restoredSelectionEditBufferMatchesStored } : {}),
          ...(result.selectedEditBufferPath === undefined ? {} : { selectedEditBufferPath: this.evidencePath(result.selectedEditBufferPath) }),
          ...(result.restoredSelectionEditBufferPath === undefined ? {} : { restoredSelectionEditBufferPath: this.evidencePath(result.restoredSelectionEditBufferPath) }),
          ...(typeof result.initialModified === 'boolean' ? { initialModified: result.initialModified } : {}),
          ...(typeof result.initialEditBufferRestored === 'boolean' ? { initialEditBufferRestored: result.initialEditBufferRestored } : {}),
          ...(result.initialPath === undefined ? {} : { initialPath: this.evidencePath(result.initialPath) }),
          ...(result.initialStoredPath === undefined ? {} : { initialStoredPath: this.evidencePath(result.initialStoredPath) }),
          ...(typeof result.deviceRestored === 'boolean' ? { deviceRestored: result.deviceRestored } : {}),
          ...(typeof result.selectionRestored === 'boolean' ? { selectionRestored: result.selectionRestored } : {}),
          ...(typeof result.recoveryRequired === 'boolean' ? { recoveryRequired: result.recoveryRequired } : {}),
          ...(result.reportPath === undefined ? {} : { reportPath: this.evidencePath(result.reportPath) }),
          ...(result.pendingPath === undefined ? {} : { pendingPath: this.evidencePath(result.pendingPath) }),
          message: label(result.message, 2000), warnings: strings(result.warnings),
        };
        this.recoveryRequired = report.recoveryRequired === true || (!report.saved && !report.restored);
        return report;
      } finally { this.testInFlight = false; }
    });
  }
}
