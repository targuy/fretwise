/** Export a complete, verified local model/metadata/image bundle to a new folder. */
import { mkdir, writeFile, rename, unlink, rmdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ToneResource } from '../src/domain.js';
import type { ResourceFileVault } from './resource-files.js';
import type { Tone3000AssetVault } from './tone3000-assets.js';

export async function exportToneBundle(resource: ToneResource, vault: ResourceFileVault,
  assets: Tone3000AssetVault, destinationRoot: string): Promise<{ path: string; imageExported: boolean }> {
  if (!resource.localFile || !resource.metadata.localAssets) throw new Error('Fiche TONE3000 locale absente. Téléchargez à nouveau le modèle.');
  const bytes = await vault.read(resource.localFile);
  const retained = await assets.read(resource.metadata.localAssets as Parameters<Tone3000AssetVault['read']>[0]);
  const name = basename(resource.localFile.fileName);
  const label = resource.name.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 70) || 'Tone3000';
  const identifier = randomUUID();
  const temporary = join(destinationRoot, `.rigstudio-${identifier}`);
  const destination = join(destinationRoot, `${label}-${identifier.slice(0, 8)}`);
  const written: string[] = [];
  await mkdir(temporary);
  try {
    const entries: Array<[string, Uint8Array]> = [[name, bytes], ['metadata.json', retained.metadataBytes]];
    if (retained.image) entries.push([`image.${retained.image.format}`, retained.image.bytes]);
    for (const [fileName, content] of entries) {
      const path = join(temporary, fileName);
      await writeFile(path, content, { flag: 'wx', mode: 0o600 }); written.push(path);
    }
    await rename(temporary, destination);
    return { path: destination, imageExported: Boolean(retained.image) };
  } catch (error) {
    for (const path of written) await unlink(path);
    await rmdir(temporary);
    throw error;
  }
}
