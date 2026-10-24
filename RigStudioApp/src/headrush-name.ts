import type { AdaptationVariant } from './domain';

/** Product display limit, including the reserved prefix; not a claimed hardware limit. */
export const HEADRUSH_NAME_MAX_LENGTH = 32;
const PREFIX = '#RS ';

/** Derive a compact device name without changing the library's descriptive title. */
export function headrushRigName(title: string, variant?:AdaptationVariant): string {
  let name = title.normalize('NFKD').replace(/\p{Mark}/gu, '').trim();
  // Imports may already carry either RigStudio or legacy FretWise prefixes.
  name = name.replace(/^(?:#(?:RS|FW)(?=\s|[-–—:]|$)\s*[-–—:]?\s*)+/i, '');
  // Keep year ranges (1977–1982); discard descriptive subtitles after a long separator.
  name = name.split(/\s+[–—]\s+|—/, 1)[0]
    .replace(/[‐‑‒–−]/g, '-').replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7e]|[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim();
  const suffix=variant==='internal'?' INT':variant==='nam'?' NAM':'';
  if(suffix)name=name.replace(/\s+(?:INT|NAM)$/i,'').trim();
  const available = HEADRUSH_NAME_MAX_LENGTH - PREFIX.length - suffix.length;
  if (name.length > available) {
    const clipped = name.slice(0, available);
    const boundary = clipped.lastIndexOf(' ');
    // Prefer a whole word; avoid reducing a long single-word title to a tiny first word.
    name = name[available] === ' ' || boundary < available / 2 ? clipped : clipped.slice(0, boundary);
  }
  return PREFIX + (name.replace(/[ ._-]+$/, '') || 'Rig') + suffix;
}

/** The native preview is authoritative when it names the planned device rig. */
export function headrushPreviewName(preview: unknown, title: string): string {
  if (preview && typeof preview === 'object' && 'rigName' in preview && typeof preview.rigName === 'string' && preview.rigName.trim()) return preview.rigName;
  return headrushRigName(title);
}
