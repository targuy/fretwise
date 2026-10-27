/** Retain downloaded files through the same validated vault as local NAM/IR imports. */
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ToneResource } from '../src/domain.js';
import { ResourceFileVault, mergeToneRefresh } from './resource-files.js';
import { downloadToneModel, type ToneAccessOptions } from './tone3000.js';
import type { Tone3000AssetVault } from './tone3000-assets.js';
import { calibrateNamResource } from './nam-calibration.js';

export async function retainToneModel(
  input: string, modelId: string, vault: ResourceFileVault, existing: ToneResource[],
  temporaryRoot: string, options: ToneAccessOptions = {},
  download: typeof downloadToneModel = downloadToneModel,
  assets?: Tone3000AssetVault,
): Promise<ToneResource[]> {
  const downloaded = await download(input, modelId, options);
  const temporary = await mkdtemp(join(temporaryRoot, 'rigstudio-tone3000-'));
  const path = join(temporary, basename(downloaded.fileName));
  try {
    await writeFile(path, downloaded.bytes, { flag: 'wx', mode: 0o600 });
    const imported = await vault.importFiles([path], existing);
    return await Promise.all(imported.map(async local => {
      const retained = assets && local.localFile ? await assets.retain(downloaded.resource, local.localFile) : undefined;
      const merged = mergeToneRefresh({
      ...downloaded.resource, id: local.id, url: '', kind: local.kind, localFile: local.localFile,
      metadata: { ...downloaded.resource.metadata, ...local.metadata,
        downloadedFrom: 'tone3000', sourceToneUrl: downloaded.resource.url, toneModelId: downloaded.modelId,
        tone3000Description: { description: downloaded.resource.description, url: downloaded.resource.url,
          modelId: downloaded.modelId, sha256: local.localFile?.sha256 },
        ...(retained ? { localAssets: retained.metadata, assetWarning: retained.warning ?? '' } : {}) },
    }, existing.find(resource => resource.id === local.id));
      return merged.kind === 'nam' ? calibrateNamResource(merged, downloaded.bytes) : merged;
    }));
  } finally {
    await unlink(path).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
    await rmdir(temporary);
  }
}
