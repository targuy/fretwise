/** Recover only an exact TONE3000 source/model; never infer a capture from its filename. */
import { createHash } from 'node:crypto';
import type { ToneResource } from '../src/domain.js';
import type { ResourceAuditCandidate } from './resource-audit-input.js';
import { canonicalToneUrl, downloadToneModel, inspectToneAccess,
  type ToneAccessOptions, type ToneModelAccess } from './tone3000.js';

export interface ToneAuditRecovery {
  candidate?: ResourceAuditCandidate;
  message: string;
  modelId?: string;
  exactSelection: boolean;
}
interface Dependencies {
  inspect: typeof inspectToneAccess;
  download: typeof downloadToneModel;
}
const MODEL_ID = /^[1-9][0-9]{0,15}$/;
const SHA256 = /^[a-f0-9]{64}$/i;
const MESSAGES = {
  source: 'Source TONE3000 unique et valide introuvable. Aucun fichier récupéré.',
  kind: 'Format NAM ou IR non déterminé. Aucun fichier TONE3000 récupéré.',
  model: 'Modèle TONE3000 ambigu ou indisponible. Sélection explicite nécessaire ; aucun fichier récupéré.',
  unavailable: 'Récupération TONE3000 indisponible. Vérifier la connexion et les droits d’accès.',
  recovered: 'Fichier TONE3000 récupéré depuis le modèle identifié ; installation sur les appareils non modifiée.',
  variant: 'Une nouvelle variante TONE3000 a été récupérée ; son empreinte diffère du fichier attendu. Aucun lien avec l’ancien fichier n’est confirmé.',
} as const;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function source(resource: ToneResource): ReturnType<typeof canonicalToneUrl> | undefined {
  const canonical = (values: unknown[]) => values.flatMap(value => {
    try { return [canonicalToneUrl(value)]; } catch { return []; }
  });
  const direct = canonical([resource.url, resource.metadata.sourceToneUrl]);
  const links = record(resource.metadata.enrichment).sourceLinks;
  const candidates = direct.length ? direct : canonical(Array.isArray(links) && links.length <= 100 ? links : []);
  // Slug changes may identify the same tone, but conflicting tone IDs never choose a winner.
  return new Set(candidates.map(value => value.id)).size === 1 ? candidates[0] : undefined;
}

function chooseModel(resource: ToneResource, models: ToneModelAccess[], format: 'nam' | 'wav'): ToneModelAccess | undefined {
  const evidence = record(record(resource.metadata.enrichment).classification).evidence;
  const names = new Set(Array.isArray(evidence) && evidence.length <= 1000
    ? evidence.flatMap(value => {
      const assertion = record(value);
      return assertion.field === 'model' && assertion.scope === 'file'
        && assertion.confidence === 'documented' && typeof assertion.value === 'string'
        ? [assertion.value] : [];
    }) : []);
  const eligible = models.filter(model => MODEL_ID.test(model.id) && model.format === format);
  if (names.size) {
    if (names.size !== 1) return undefined;
    const matches = eligible.filter(model => names.has(model.name));
    return matches.length === 1 ? matches[0] : undefined;
  }
  return models.length === 1 && eligible.length === 1 ? eligible[0] : undefined;
}

function expectedHashes(resource: ToneResource): string[] {
  const evidence = record(resource.metadata.namEvidence);
  const values = [resource.localFile?.sha256, /^local:([a-f0-9]{64})$/i.exec(resource.id)?.[1],
    record(evidence.match).sha256];
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && SHA256.test(value))
    .map(value => value.toLowerCase()))];
}

/** Return main-process bytes for the vault. Never associate a downloaded file with a device. */
export async function recoverToneAuditResource(
  resource: ToneResource, options: ToneAccessOptions,
  dependencies: Dependencies = { inspect: inspectToneAccess, download: downloadToneModel },
): Promise<ToneAuditRecovery> {
  const canonical = source(resource);
  if (!canonical) return { message: MESSAGES.source, exactSelection: false };
  const format = resource.kind === 'nam' ? 'nam' : resource.kind === 'ir' ? 'wav' : undefined;
  if (!format) return { message: MESSAGES.kind, exactSelection: false };
  let modelId: string | undefined;
  try {
    const known = resource.metadata.toneModelId;
    if (known !== undefined && known !== null && known !== '') {
      modelId = typeof known === 'string' ? known
        : typeof known === 'number' && Number.isSafeInteger(known) ? String(known) : undefined;
      if (!modelId || !MODEL_ID.test(modelId)) return { message: MESSAGES.model, exactSelection: false };
    } else {
      const access = await dependencies.inspect(canonical.url, options);
      modelId = chooseModel(resource, access.models, format)?.id;
      if (!modelId) return { message: MESSAGES.model, exactSelection: false };
    }
    // Download re-resolves the selected ID itself; model URLs never come from the caller.
    const downloaded = await dependencies.download(canonical.url, modelId, options);
    const actualFormat = /\.nam$/i.test(downloaded.fileName) ? 'nam'
      : /\.wav$/i.test(downloaded.fileName) ? 'wav' : undefined;
    if (downloaded.modelId !== modelId || actualFormat !== format
      || downloaded.resource.kind !== resource.kind) {
      return { message: MESSAGES.model, modelId, exactSelection: false };
    }
    const digest = createHash('sha256').update(downloaded.bytes).digest('hex');
    const expected = expectedHashes(resource), exactSelection = expected.every(hash => hash === digest);
    const author = downloaded.resource;
    return { modelId, exactSelection, message: exactSelection ? MESSAGES.recovered : MESSAGES.variant,
      candidate: { target: 'disk', location: `${canonical.url}#model=${modelId}`,
        fileName: downloaded.fileName, format, bytes: downloaded.bytes,
        metadata: { ...resource.metadata, ...author.metadata,
          sourceToneUrl: canonical.url, toneModelId: modelId,
          tone3000Description: { description: author.description, url: canonical.url, modelId, sha256: digest },
          tone3000AuthorSnapshot: { id: author.id, name: author.name, description: author.description,
            url: canonical.url, creator: author.creator, license: author.license, image: author.image,
            retrievedAt: author.retrievedAt, metadata: author.metadata },
          auditRecoveredFor: resource.id, auditExactSelection: exactSelection,
          ...(expected.length ? { auditExpectedSha256: expected } : {}),
        },
      },
    };
  } catch {
    // Credential callbacks, HTTP bodies and transport URLs are never exposed in the report.
    return { message: MESSAGES.unavailable, ...(modelId ? { modelId } : {}), exactSelection: false };
  }
}
