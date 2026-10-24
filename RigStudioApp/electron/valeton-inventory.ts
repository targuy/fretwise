/** Merge complete GP-150 name observations without inferring capture audio or tone roles. */
import { createHash } from 'node:crypto';
import type { ToneResource, ValetonBleInventory, ValetonBleSlot, ValetonInventorySyncSummary } from '../src/domain.js';

type InstalledKind = 'nam' | 'ir' | 'snaptone';
interface ObservedResource { kind: InstalledKind; rawSlot: number; slot: number; name: string }
export interface ValetonInventoryPlan {
  inventory: ValetonBleInventory;
  updates: ToneResource[];
  summary: ValetonInventorySyncSummary;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, maximum = 512): value is string {
  return typeof value === 'string' && value.length <= maximum && !/[\u0000-\u001f\u007f]/.test(value);
}

/** Absence has meaning only after every index in the native table was received. */
export function validateValetonInventory(value: unknown): ValetonBleInventory {
  const input = record(value), device = record(input.device);
  if (!text(device.id, 200) || !device.id.trim() || !text(device.name, 200) || !device.name.trim()
      || (device.firmware !== undefined && !text(device.firmware, 100))
      || !text(input.observedAt, 64) || !Number.isFinite(Date.parse(input.observedAt))) {
    throw new Error('Inventaire GP-150 invalide : appareil et date de lecture requis.');
  }
  function table(key: string, size: number): ValetonBleSlot[] {
    const values = input[key];
    if (!Array.isArray(values) || values.length !== size) throw new Error(`Inventaire GP-150 incomplet : ${key}.`);
    const seen = new Set<number>();
    const rows = values.map(value => {
      const row = record(value), slot = Number(row.slot);
      if (!Number.isInteger(row.slot) || slot < 0 || slot >= size || seen.has(slot)
          || !text(row.name, 300) || (row.empty !== undefined && typeof row.empty !== 'boolean')
          || (row.invalidName !== undefined && typeof row.invalidName !== 'boolean')
          || (row.rawNameEscaped !== undefined && !text(row.rawNameEscaped, 24000))) {
        throw new Error(`Inventaire GP-150 invalide ou dupliqué : ${key}.`);
      }
      seen.add(slot);
      // Only explicit device evidence authorizes treating a location as empty.
      // Missing labels can be corrupt; they must not override empty:false or infer absence.
      const result: ValetonBleSlot = { slot, name: row.name, empty: row.empty === true };
      if (row.invalidName || !result.empty && !row.name.trim()) {
        result.empty = false; result.invalidName = true;
        if (!row.name.trim()) result.name = `Nom illisible (slot ${slot})`;
        result.rawNameEscaped = typeof row.rawNameEscaped === 'string' ? row.rawNameEscaped : JSON.stringify(row.name);
      }
      if (!result.invalidName && !result.empty && (key === 'nams' && slot >= 1 && slot <= 20 || key === 'snaptones' && slot >= 1)) result.rigSlot = slot;
      if (!result.invalidName && !result.empty && key === 'irs') result.rigSlot = slot + 1;
      return result;
    });
    return rows.sort((a, b) => a.slot - b.slot);
  }
  if (input.warnings !== undefined && (!Array.isArray(input.warnings) || input.warnings.length > 100
      || input.warnings.some(value => !text(value, 2000)))) throw new Error('Avertissements GP-150 invalides.');
  return {
    device: { id: device.id, name: device.name, ...(device.firmware ? { firmware: String(device.firmware) } : {}) },
    observedAt: input.observedAt,
    presets: table('presets', 200), nams: table('nams', 101), irs: table('irs', 20), snaptones: table('snaptones', 101),
    warnings: [...(input.warnings as string[] | undefined ?? [])],
  };
}

function normalized(value: string): string {
  // Device labels omit punctuation and truncate filenames (NAM: 14 chars, IR: 10).
  return value.split(/[\\/]/).at(-1)!.replace(/\.(nam|wav)$/i, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function aliases(resource: ToneResource): string[] {
  const observed = record(resource.metadata.valetonObservation), declaration = record(resource.metadata.userDeclaration);
  return [...new Set([resource.name, resource.localFile?.fileName, declaration.name, observed.reportedName,
    ...resource.bindings.filter(binding => binding.target === 'valeton').map(binding => binding.fileName)]
    .filter((value): value is string => typeof value === 'string' && !!value).map(normalized).filter(Boolean))];
}
function observationId(observed: ObservedResource): { id: string; identity: string } {
  // BLE addresses change after reboot. Slot + reported name define this observation,
  // not a claimed audio/content identity and not a permanent physical device identity.
  const identity = `gp150-bluetooth-v1:${observed.kind}:${observed.slot}:${observed.name}`;
  return { identity, id: `studio:valeton:${createHash('sha256').update(identity).digest('hex').slice(0, 32)}` };
}

export function planValetonInventorySync(resources: readonly ToneResource[], value: unknown): ValetonInventoryPlan {
  const inventory = validateValetonInventory(value), observedAt = inventory.observedAt!;
  const summary: ValetonInventorySyncSummary = {
    observedAt, installed: { nam: 0, ir: 0, snaptone: 0 }, created: 0, matched: 0, deactivated: 0, ambiguous: 0,
    warnings: [...inventory.warnings ?? []],
  };
  const observations: ObservedResource[] = [];
  for (const [kind, rows] of [['nam', inventory.nams], ['ir', inventory.irs], ['snaptone', inventory.snaptones]] as const) {
    for (const row of rows) {
      if (row.invalidName || row.empty || !row.name.trim() || kind !== 'ir' && row.slot === 0) continue;
      if (kind === 'nam' && row.slot > 20) {
        summary.warnings.push(`NAM observé à l’index ${row.slot}, hors des 20 slots NAM qualifiés : aucune affectation créée.`);
        continue;
      }
      observations.push({ kind, rawSlot: row.slot, slot: kind === 'ir' ? row.slot + 1 : row.slot, name: row.name });
      summary.installed[kind]++;
    }
  }
  const next = new Map(resources.map(resource => [resource.id, structuredClone(resource)]));
  const selected = new Set<string>();
  const matches = new Map<ObservedResource, { resource?: ToneResource; method: string; ambiguous: boolean }>();
  const nameCounts = new Map<string, number>();
  for (const row of observations) {
    const key = `${row.kind}:${normalized(row.name)}`;
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  // First retain unambiguous known slot declarations. A short label never moves
  // rich metadata to another slot. Same-label duplicates rely on their known slot.
  for (const row of observations) {
    const label = normalized(row.name), candidates = resources.filter(resource => resource.kind === row.kind);
    const sameSlot = candidates.filter(resource => {
      const binding = resource.bindings.find(binding => binding.target === 'valeton');
      const prior = record(resource.metadata.valetonObservation);
      if (prior.status === 'replaced-by-upload' && !binding?.confirmed) return false;
      if (binding?.slot !== row.slot || !(binding.confirmed || prior.present === true || prior.reportedName === row.name)) return false;
      return aliases(resource).some(alias => alias === label || Math.min(alias.length, label.length) >= 6 && (alias.startsWith(label) || label.startsWith(alias)));
    });
    if (sameSlot.length === 1 && !selected.has(sameSlot[0].id)) {
      selected.add(sameSlot[0].id);
      matches.set(row, { resource: sameSlot[0], method: 'known-slot-and-label', ambiguous: false });
    } else if (sameSlot.length > 1) matches.set(row, { method: 'ambiguous-slot-and-label', ambiguous: true });
  }
  for (const row of observations) {
    if (matches.has(row)) continue;
    const exact = resources.filter(resource => resource.kind === row.kind && !selected.has(resource.id)
      && aliases(resource).includes(normalized(row.name)));
    if (exact.length === 1 && nameCounts.get(`${row.kind}:${normalized(row.name)}`) === 1) {
      selected.add(exact[0].id);
      matches.set(row, { resource: exact[0], method: 'unique-exact-label', ambiguous: false });
    } else {
      const identity = observationId(row), existing = resources.find(resource => resource.id === identity.id && !selected.has(resource.id));
      if (existing) selected.add(existing.id);
      matches.set(row, { resource: existing, method: 'observed-slot', ambiguous: exact.length > 0 || (nameCounts.get(`${row.kind}:${normalized(row.name)}`) ?? 0) > 1 });
    }
  }
  const provenance = { source: 'gp150-bluetooth', observedAt, deviceId: inventory.device.id, deviceName: inventory.device.name,
    ...(inventory.device.firmware ? { firmware: inventory.device.firmware } : {}), contentIdentityVerified: false };
  for (const resource of next.values()) {
    const binding = resource.bindings.find(binding => binding.target === 'valeton');
    if (!binding || selected.has(resource.id)) continue;
    if (binding.confirmed) summary.deactivated++;
    if (binding.confirmed || record(resource.metadata.valetonObservation).present === true) {
      binding.confirmed = false;
      resource.metadata.valetonObservation = { ...record(resource.metadata.valetonObservation), ...provenance,
        kind: resource.kind, slot: binding.slot, present: false, status: 'absent-or-replaced' };
    }
  }
  for (const row of observations) {
    const match = matches.get(row)!;
    if (match.ambiguous) summary.ambiguous++;
    // A deterministic observation may have been edited since its first read.
    // Ambiguous matching must never replace that document with a blank new one.
    let resource = match.resource && next.get(match.resource.id) || next.get(observationId(row).id);
    if (resource) summary.matched++;
    else {
      const identity = observationId(row);
      resource = {
        id: identity.id, url: '', name: row.name, kind: row.kind, role: 'unknown', aiEnabled: false,
        description: 'Nom et emplacement relevés sur le GP-150. Contenu sonore et rôle non qualifiés.',
        metadata: { source: 'studio-valeton-inventory', identity: identity.identity, contentKnown: false },
        retrievedAt: observedAt, bindings: [], revision: 0,
      };
      next.set(resource.id, resource);
      summary.created++;
    }
    const previous = resource.bindings.find(binding => binding.target === 'valeton');
    resource.bindings = [...resource.bindings.filter(binding => binding.target !== 'valeton'),
      { ...previous, target: 'valeton', slot: row.slot, fileName: row.name, confirmed: true }];
    resource.metadata.valetonObservation = { ...provenance, kind: row.kind, rawSlot: row.rawSlot, slot: row.slot,
      reportedName: row.name, present: true, status: match.ambiguous ? 'observed-ambiguous' : 'observed', matchMethod: match.method };
  }
  if (summary.ambiguous) summary.warnings.push(`${summary.ambiguous} emplacement(s) ambigu(s) : aucune qualification sonore déduite du nom.`);
  const originals = new Map(resources.map(resource => [resource.id, JSON.stringify(resource)]));
  return { inventory, summary, updates: [...next.values()].filter(resource => originals.get(resource.id) !== JSON.stringify(resource)) };
}
