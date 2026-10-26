/** Install a new self-contained single-model preset through TONE3000's public preset format.
 * Official evidence: plugin/src/Processor{Presets,State,History}.cpp and plugin/docs/local-models.md.
 * Existing presets/session state are never edited; loading the new preset remains a plugin action.
 */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToneResource } from '../src/domain.js';
import { resourceRole } from '../src/resource-policy.js';
import { assertTone3000NamA2 } from './nam-a2.js';
import type { ResourceFileVault } from './resource-files.js';
import type { Tone3000AssetVault, Tone3000AssetBytes, Tone3000AssetReference } from './tone3000-assets.js';
import { canonicalToneUrl } from './tone3000.js';
import { encodeTonePreset, parseTonePreset, getToneProperty, type ToneTree } from './tone-preset.js';
import { decodeTonePresetRig } from './tone-native.js';
import { writeNewTonePreset } from './tone-source-vault.js';
import { validateResource } from './store.js';

export interface Tone3000LocalPreview {
  previewId: string; expiresAt: string; presetName: string; presetPath: string; bundlePath: string;
  fileName: string; byteLength: number; imageCopied: boolean; imageMode: 'public-url' | 'none';
  requiresReopen: true; warning: string;
}
export interface Tone3000LocalResult {
  resource: ToneResource; presetPath: string; bundlePath: string; modelPath: string;
  presetId: string; presetName: string; imageCopied: boolean; requiresReopen: true; message: string;
}
interface Options {
  vault: ResourceFileVault; assets: Tone3000AssetVault; appDataDirectory: string | (() => string); now?: () => number;
}
interface Plan { preview: Tone3000LocalPreview; resourceHash: string; root: string; id: string; assetsHash: string }
const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const fingerprint = (resource: ToneResource): string => hash(JSON.stringify(resource));
const tree = (type: string, values: Record<string, string | number | boolean> = {}, children: ToneTree[] = []): ToneTree => ({
  type, properties: Object.entries(values).map(([name, value]) => ({ name, value: typeof value === 'boolean'
    ? { type: 'boolean', value } : typeof value === 'number' ? { type: Number.isInteger(value) ? 'int32' : 'double', value }
      : { type: 'string', value } })), children,
});

async function safeDirectory(path: string): Promise<void> {
  let current = resolve(path);
  while (true) {
    try { const info = await lstat(current); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Dossier TONE3000 non régulier. Aucun fichier envoyé.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
}
async function absent(path: string): Promise<void> {
  try { await lstat(path); throw new Error('Ce fichier TONE3000 existe déjà. Refaire l’aperçu pour conserver les presets existants.'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
function safeText(value: unknown, limit: number): string {
  return typeof value === 'string' && !/(?:Bearer\s|t3k_(?:cs|pub)_)/i.test(value)
    ? value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, limit) : '';
}
function safeNames(value: unknown): { name: string }[] {
  return Array.isArray(value) ? value.slice(0, 100).flatMap(item => {
    const name = safeText(typeof item === 'string' ? item : object(item).name, 200); return name ? [{ name }] : [];
  }) : [];
}
function publicImage(value: unknown): string {
  if (typeof value !== 'string') return '';
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'api.tone3000.com' &&
    !url.username && !url.password && !url.port && !url.search && !url.hash &&
    /^\/storage\/v1\/object\/public\/images\/[\w-]+\.(?:png|jpe?g|webp)$/i.test(url.pathname) ? url.href : ''; }
  catch { return ''; }
}
function origin(resource: ToneResource): { id: number; url: string } {
  try { const parsed = canonicalToneUrl(resource.url || resource.metadata.sourceToneUrl); return { id: Number(parsed.id), url: parsed.url }; }
  catch { return { id: 0, url: '' }; }
}
function modelId(resource: ToneResource): number {
  const value = Number(resource.metadata.toneModelId);
  return Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff ? value
    : Number.parseInt(resource.localFile!.sha256.slice(0, 7), 16) + 1;
}
function makePreset(resource: ToneResource, bytes: Uint8Array, name: string, id: string, modelPath: string): Buffer {
  const source = origin(resource), number = modelId(resource), facts = object(resource.metadata.publicFacts);
  const gear = resourceRole(resource) === 'amp_cab' ? 'amp-cab' : resourceRole(resource);
  const image = source.id ? publicImage(resource.image) : '';
  const tone = { id: source.id, ...(source.id ? {} : { local: true }),
    title: safeText(resource.name, 300), description: safeText(resource.description, 20000),
    format: resource.kind === 'nam' ? 'nam' : 'ir', ...(gear !== 'unknown' ? { gear } : {}),
    url: source.url, license: safeText(resource.license, 500), images: image ? [image] : [],
    user: { username: safeText(resource.creator, 200) }, makes: safeNames(facts.makes), tags: safeNames(facts.tags),
    models_count: 1, a2_models_count: resource.kind === 'nam' ? 1 : 0,
    models: [{ id: number, tone_id: source.id, name: safeText(basename(resource.localFile!.fileName).replace(/\.(nam|wav)$/i, ''), 200),
      model_url: pathToFileURL(modelPath).href, ...(resource.kind === 'nam' ? { architecture_version: '2' } : {}) }],
  };
  const cached = tree('CachedModel', { modelId: number });
  cached.properties.push({ name: 'data', value: { type: 'binary', data: Buffer.from(bytes) } });
  const block = tree('ChainBlock', { id: randomUUID().replaceAll('-', ''), type: resource.kind === 'nam' ? 'nam' : 'ir',
    enabled: true, normalize: true, slimSize: 1, inputGain: 0.5, outputGain: 0.5, mix: 1,
    toneId: source.id, toneJson: JSON.stringify(tone), activeModelId: number }, [tree('ModelCache', {}, [cached])]);
  const root = tree('T3KPreset', { schemaVersion: 1, name, id }, [
    tree('ChainSnapshot', { stereoEnabled: false, branchSide: 'left', branchAfterBlockId: '' },
      [tree('ChainBlocks', {}, [block]), tree('RightChainBlocks')]), tree('Params'),
  ]);
  const encoded = encodeTonePreset({ format: 'T3KH', header: tree('T3KPresetHeader', { id, name }), root, trailing: Buffer.alloc(0) });
  const decoded = decodeTonePresetRig(encoded);
  if (decoded.blocks.length !== 2 || getToneProperty(parseTonePreset(encoded).root, 'id') !== id) throw new Error('Preset TONE3000 reconstruit invalide.');
  return encoded;
}

/** Preview before publishing: plans are short-lived and single-use, including a failed attempt. */
export class Tone3000LocalTransfers {
  private readonly plans = new Map<string, Plan>();
  private busy = false;
  constructor(private readonly options: Options) {}

  private directory(): string {
    const value = typeof this.options.appDataDirectory === 'function' ? this.options.appDataDirectory() : this.options.appDataDirectory;
    if (!isAbsolute(value)) throw new Error('Dossier application TONE3000 absolu requis.');
    return resolve(value);
  }
  private now(): number { return (this.options.now ?? Date.now)(); }
  private async read(resource: ToneResource): Promise<{ bytes: Buffer; assets?: Tone3000AssetBytes }> {
    if (!resource.localFile || !['nam', 'ir'].includes(resource.kind) || resource.localFile.format !== (resource.kind === 'nam' ? 'nam' : 'wav')) {
      throw new Error('Choisir un fichier NAM/IR conservé localement.');
    }
    const bytes = await this.options.vault.read(resource.localFile);
    if (bytes.length > 50 * 1024 * 1024) throw new Error('Fichier local TONE3000 limité à 50 Mio.');
    if (resource.kind === 'nam') assertTone3000NamA2(bytes);
    const assets = resource.metadata.localAssets
      ? await this.options.assets.read(resource.metadata.localAssets as Tone3000AssetReference) : undefined;
    return { bytes, assets };
  }
  async preview(resource: ToneResource, options: { name?: string } = {}): Promise<Tone3000LocalPreview> {
    if (this.busy) throw new Error('Un envoi TONE3000 est déjà en cours.');
    const retained = await this.read(resource), root = this.directory(), id = randomUUID().replaceAll('-', '');
    const requested = options.name?.trim() || resource.name;
    const clean = safeText(requested, 110).replace(/[<>:"/\\|?*]/g, '-').replace(/[. ]+$/g, '');
    if (!clean) throw new Error('Nom du preset TONE3000 requis.');
    const presetName = `RigStudio ${clean} ${id.slice(0, 8)}`;
    const presetPath = join(root, 'Presets', `RigStudio-${id}.t3kpreset`);
    const bundlePath = join(root, 'RigStudio Imports', id);
    await safeDirectory(root); await safeDirectory(dirname(presetPath)); await safeDirectory(dirname(bundlePath));
    await absent(presetPath); await absent(bundlePath);
    const imageMode = origin(resource).id && publicImage(resource.image) ? 'public-url' : 'none';
    const preview: Tone3000LocalPreview = { previewId: randomUUID(), expiresAt: new Date(this.now() + 5 * 60_000).toISOString(),
      presetName, presetPath, bundlePath, fileName: resource.localFile!.fileName, byteLength: retained.bytes.length,
      imageCopied: !!retained.assets?.image, imageMode, requiresReopen: true,
      warning: imageMode === 'public-url' ? 'Photo originale conservée à côté du NAM ; affichage de la photo dans TONE3000 dépend de son URL publique.'
        : 'NAM/IR et informations conservés ; le logiciel peut afficher une icône pour les fichiers locaux.' };
    for (const [key, plan] of this.plans) if (Date.parse(plan.preview.expiresAt) <= this.now()) this.plans.delete(key);
    if (this.plans.size >= 20) throw new Error('Trop d’aperçus TONE3000 ouverts. Réessayer dans cinq minutes.');
    this.plans.set(preview.previewId, { preview, resourceHash: fingerprint(resource), root, id,
      assetsHash: hash(retained.assets?.metadataBytes ?? Buffer.alloc(0)) });
    return { ...preview };
  }
  async apply(resource: ToneResource, request: { previewId: string; confirm: boolean }): Promise<Tone3000LocalResult> {
    if (request.confirm !== true) throw new Error('Confirmer l’envoi du NAM/IR vers TONE3000.');
    if (this.busy) throw new Error('Un envoi TONE3000 est déjà en cours.');
    const plan = this.plans.get(request.previewId); this.plans.delete(request.previewId);
    if (!plan || Date.parse(plan.preview.expiresAt) <= this.now()) throw new Error('Aperçu TONE3000 absent ou expiré. Refaire l’aperçu.');
    if (plan.resourceHash !== fingerprint(resource) || plan.root !== this.directory()) throw new Error('Ressource ou destination modifiée. Refaire l’aperçu TONE3000.');
    this.busy = true;
    const { preview } = plan;
    let temporary: string | undefined;
    try {
      const retained = await this.read(resource);
      if (hash(retained.assets?.metadataBytes ?? Buffer.alloc(0)) !== plan.assetsHash) throw new Error('Informations source modifiées. Refaire l’aperçu.');
      await safeDirectory(plan.root); await mkdir(dirname(preview.presetPath), { recursive: true });
      await mkdir(dirname(preview.bundlePath), { recursive: true });
      await safeDirectory(dirname(preview.presetPath)); await safeDirectory(dirname(preview.bundlePath));
      await absent(preview.presetPath); await absent(preview.bundlePath);
      temporary = `${preview.bundlePath}.${randomUUID()}.tmp`; await mkdir(temporary);
      const modelName = resource.localFile!.format === 'nam' ? 'model.nam' : 'model.wav';
      const modelPath = join(preview.bundlePath, modelName);
      const files: [string, Uint8Array][] = [[modelName, retained.bytes]];
      const metadata = { schema: 1, name: safeText(resource.name, 300), description: safeText(resource.description, 20000),
        creator: safeText(resource.creator, 500), license: safeText(resource.license, 500), sourceUrl: origin(resource).url,
        role: resourceRole(resource), kind: resource.kind, file: resource.localFile,
        preset: { id: plan.id, name: preview.presetName, fileName: basename(preview.presetPath) },
        ...(retained.assets ? { source: JSON.parse(Buffer.from(retained.assets.metadataBytes).toString('utf8')) as unknown } : {}) };
      files.push(['metadata.json', Buffer.from(JSON.stringify(metadata, null, 2))]);
      if (retained.assets?.image) files.push([`image.${retained.assets.image.format}`, retained.assets.image.bytes]);
      const presetBytes = makePreset(resource, retained.bytes, preview.presetName, plan.id, modelPath);
      for (const [name, bytes] of files) {
        const file = join(temporary, name), handle = await open(file, 'wx', 0o600);
        try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
        if (hash(await readFile(file)) !== hash(bytes)) throw new Error('Copie TONE3000 différente de la source.');
      }
      await safeDirectory(dirname(preview.bundlePath)); await absent(preview.bundlePath);
      await rename(temporary, preview.bundlePath); temporary = undefined;
      await safeDirectory(dirname(preview.presetPath)); await writeNewTonePreset(preview.presetPath, presetBytes);
      if (hash(await readFile(preview.presetPath)) !== hash(presetBytes)) throw new Error('Preset TONE3000 publié non conforme.');
      const installedAt = new Date(this.now()).toISOString();
      const updated = validateResource({ ...resource,
        bindings: [...resource.bindings.filter(binding => binding.target !== 'tone3000'), {
          target: 'tone3000', fileName: basename(preview.presetPath), confirmed: true,
          notes: 'Preset autonome publié et relu. Fermer/réouvrir le plugin puis choisir ce preset ; chargement audio non vérifié.',
        }], metadata: { ...resource.metadata, tone3000LocalInstallation: { presetId: plan.id,
          presetPath: preview.presetPath, presetName: preview.presetName, modelPath, bundlePath: preview.bundlePath,
          installedAt, sourceSha256: resource.localFile!.sha256, imageCopied: preview.imageCopied,
          audioQualified: false, loadedVerified: false } } });
      return { resource: updated, presetPath: preview.presetPath, presetId: plan.id, presetName: preview.presetName,
        bundlePath: preview.bundlePath, modelPath, imageCopied: preview.imageCopied, requiresReopen: true,
        message: `Preset « ${preview.presetName} » ajouté à TONE3000 avec NAM/IR et informations. Fermez et rouvrez le plugin, puis choisissez-le dans Your Presets.` };
    } finally {
      this.busy = false;
      if (temporary) {
        // Only known files inside this call's exclusively-created temporary directory are removed.
        for (const name of ['model.nam', 'model.wav', 'metadata.json', 'image.png', 'image.jpg', 'image.webp']) {
          await unlink(join(temporary, name)).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
        }
        await rmdir(temporary);
      }
    }
  }
}
