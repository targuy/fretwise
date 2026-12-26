/** Observe native NAM/IR indexes. This adapter never reads bytes or changes the pedal. */
import { browseHeadRushFilesFlat } from './headrush-file-browser.js';
import { validateHeadrushHost } from './headrush-connection.js';
import { headrushEquipment } from './headrush.js';
import type { ResourceAuditRemoteFile } from './resource-audit-input.js';

export interface HeadRushResourceAudit {
  files: ResourceAuditRemoteFile[];
  complete: boolean;
  warnings: string[];
}

const COLLECTIONS = [
  { equipmentId: 'headrush:Neural Amp Modeler', selector: 'LoadedClone', kind: 'nam', label: 'NAM' },
  { equipmentId: 'headrush:IR', selector: 'IR', kind: 'ir', role: 'cab', label: 'IR de baffle' },
  { equipmentId: 'headrush:C-Verb', selector: 'ReverbFile', kind: 'ir', role: 'reverb', label: 'IR de réverbération' },
] as const;

/** Complete means all three native indexes were traversed, never that their bytes are retained. */
export async function auditHeadRushFiles(
  host: string, options: { fetch?: typeof fetch } = {},
): Promise<HeadRushResourceAudit> {
  const address = validateHeadrushHost(host), equipment = headrushEquipment();
  const files: ResourceAuditRemoteFile[] = [], warnings: string[] = [
    'HeadRush : noms observés uniquement ; récupération des fichiers par Wi-Fi non prise en charge.',
  ];
  let complete = true;
  for (const collection of COLLECTIONS) {
    try {
      // The catalogue supplies the root; the production reader checks it against live
      // selector metadata and follows only child folders advertised by FileAccess.ls.
      const listing = await browseHeadRushFilesFlat(address, collection, equipment, options.fetch);
      for (const entry of listing.entries) {
        files.push({ target: 'headrush', location: entry.path, name: entry.name,
          kind: collection.kind, observedAt: listing.observedAt, verification: 'name-index',
          ...('role' in collection ? { role: collection.role } : {}),
        });
      }
    } catch {
      complete = false;
      // Do not expose transport bodies/URLs or classify an unreadable collection as empty.
      warnings.push(`HeadRush : inventaire ${collection.label} incomplet. Présence et absence non déterminées pour cette collection.`);
    }
  }
  return { files, complete, warnings };
}
