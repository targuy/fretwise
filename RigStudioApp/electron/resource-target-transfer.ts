/** Bind successful target imports to the current catalogue without changing any open rig. */
import type { ToneResource } from '../src/domain.js';
import type { ResourceTargetPreview, ResourceTargetReceipt, ResourceTransferTarget } from '../src/resource-transfer-domain.js';
import type { HeadRushResourceUploader } from './headrush-resource-upload.js';

interface LocalPreview {
  previewId: string; expiresAt: string; presetName: string; presetPath: string;
  bundlePath: string; imageCopied: boolean; warning?: string;
}
interface LocalResult {
  resource: ToneResource; presetPath: string; bundlePath: string; imageCopied: boolean;
  message: string;
}
interface LocalTransfers {
  preview(resource: ToneResource, input: { name: string }): Promise<LocalPreview>;
  apply(resource: ToneResource, input: { previewId: string; confirm: boolean }): Promise<LocalResult>;
}
interface Dependencies {
  resource: (id: string) => ToneResource | undefined;
  save: (resource: ToneResource) => ToneResource;
  headrush: HeadRushResourceUploader;
  local: LocalTransfers;
  hardwareBusy: () => boolean;
  invalidateRigPreviews: () => void;
}
const HEADRUSH_LIMIT = 'Présence dans l’index NAM vérifiée ; chargement audio non testé.';
const LOCAL_LIMIT = 'Rouvrez TONE3000 puis choisissez le nouveau preset dans Your Presets.';
const LOCAL_ASSETS = 'Le fichier, la fiche JSON et l’image disponible sont conservés dans le dossier associé.';

/** One shared operation lock spans native transfer, catalogue persistence and recovery. */
export class ResourceTargetTransfers {
  private busy = false;
  private writing = false;
  private readonly previews = new Map<string, { target: ResourceTransferTarget; resourceId: string }>();
  constructor(private readonly dependencies: Dependencies) {}
  isBusy(): boolean { return this.busy; }
  isWriting(): boolean { return this.writing; }
  invalidate(): void { this.previews.clear(); this.dependencies.headrush.invalidate(); }
  private resource(id: unknown): ToneResource {
    if (typeof id !== 'string') throw new Error('Ressource NAM locale requise.');
    const value = this.dependencies.resource(id);
    if (!value || value.kind !== 'nam' || value.localFile?.format !== 'nam') throw new Error('Ressource NAM locale requise.');
    return value;
  }
  private target(value: unknown): ResourceTransferTarget {
    if (value !== 'headrush' && value !== 'tone3000') throw new Error('Destination NAM inconnue.');
    return value;
  }
  private async run<T>(writing: boolean, action: () => Promise<T>): Promise<T> {
    if (this.busy || this.dependencies.hardwareBusy()) throw new Error('Un transfert est déjà en cours. Attendez son résultat.');
    this.busy = true; this.writing = writing;
    try { return await action(); } finally { this.busy = false; this.writing = false; }
  }
  async preview(input: { target: unknown; resourceId: unknown; name: unknown }): Promise<ResourceTargetPreview> {
    return this.run(false, async () => {
      const target = this.target(input.target), resource = this.resource(input.resourceId);
      if (typeof input.name !== 'string') throw new Error('Nom du NAM requis.');
      const name = input.name;
      let preview: ResourceTargetPreview;
      if (target === 'headrush') {
        const result = await this.dependencies.headrush.preview(resource, name);
        preview = { id: result.previewId, expiresAt: result.expiresAt, target, name, path: result.path,
          deviceName: result.deviceName, details: ['NAM A2', `Taille : ${result.byteLength} octets`], warnings: [HEADRUSH_LIMIT] };
      } else {
        const result = await this.dependencies.local.preview(resource, { name });
        preview = { id: result.previewId, expiresAt: result.expiresAt, target, name, path: result.presetPath,
          details: [LOCAL_ASSETS, result.bundlePath], warnings: [LOCAL_LIMIT, ...(result.warning ? [result.warning] : [])] };
      }
      this.previews.clear();
      this.previews.set(preview.id, { target, resourceId: resource.id });
      return preview;
    });
  }
  async apply(input: { target: unknown; resourceId: unknown; previewId: unknown; confirm: unknown }): Promise<ResourceTargetReceipt> {
    return this.run(true, async () => {
      const target = this.target(input.target), resource = this.resource(input.resourceId);
      if (input.confirm !== true || typeof input.previewId !== 'string') throw new Error('Confirmation du transfert NAM requise.');
      const preview = this.previews.get(input.previewId);
      this.previews.delete(input.previewId);
      if (!preview || preview.target !== target || preview.resourceId !== resource.id) throw new Error('Aperçu de transfert NAM absent ou incompatible.');
      this.dependencies.invalidateRigPreviews();
      if (target === 'headrush') {
        const result = await this.dependencies.headrush.apply(resource, { previewId: input.previewId, confirm: true });
        return this.persistHeadRush(result.resource, result.path);
      }
      const result = await this.dependencies.local.apply(resource, { previewId: input.previewId, confirm: true });
      try { this.dependencies.save(result.resource); }
      catch {
        // Publication already happened. A catalogue conflict must not invite duplicate native presets.
        return { path: result.presetPath, message: result.message, details: [LOCAL_ASSETS, result.bundlePath],
          warnings: [LOCAL_LIMIT, 'Copie effectuée, mais sa liaison locale n’a pas pu être enregistrée. Actualisez la bibliothèque.'] };
      }
      return { path: result.presetPath, message: result.message, details: [LOCAL_ASSETS, result.bundlePath], warnings: [LOCAL_LIMIT] };
    });
  }
  private async persistHeadRush(resource: ToneResource, path: string): Promise<ResourceTargetReceipt> {
    const saved = this.dependencies.save(resource);
    const warnings = [HEADRUSH_LIMIT];
    try { await this.dependencies.headrush.complete(saved); }
    catch { warnings.push('Import vérifié et liaison enregistrée ; le journal attend encore une vérification.'); }
    return { path, message: 'NAM importé sur le HeadRush. Son chemin est associé à cette ressource.', warnings };
  }
  async recover(input: { target: unknown; resourceId: unknown }): Promise<ResourceTargetReceipt> {
    return this.run(true, async () => {
      if (this.target(input.target) !== 'headrush') throw new Error('Cette vérification concerne un envoi HeadRush interrompu.');
      const resource = this.resource(input.resourceId);
      const result = await this.dependencies.headrush.recover(resource);
      this.dependencies.invalidateRigPreviews();
      return this.persistHeadRush(result.resource, result.path);
    });
  }
}
