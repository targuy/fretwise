/** Immutable, content-addressed preset bytes. Neither SQLite nor IPC receives embedded model data. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, link, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { TONE_PRESET_MAX_BYTES, type ToneNativeSource } from '../src/domain.js';

function fingerprint(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }

/** Publish a new complete preset without replacing an existing source or user preset. */
export async function writeNewTonePreset(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = join(dirname(path), `.rigstudio-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(bytes); await handle.sync(); await handle.close();
    try { await link(temporary, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Ce fichier existe déjà. Choisissez un nouveau nom pour conserver vos presets.');
      throw error;
    }
  } finally {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
  }
}

export async function readBoundedToneFile(path: string): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 1 || info.size > TONE_PRESET_MAX_BYTES) throw new Error('Preset TONE3000 attendu, de 1 octet à 128 Mio.');
    const bytes = Buffer.alloc(info.size);
    let position = 0;
    while (position < bytes.length) {
      const part = await handle.read(bytes, position, bytes.length - position, position);
      if (!part.bytesRead) throw new Error('Le fichier TONE3000 a changé pendant sa lecture. Recommencez l’import.');
      position += part.bytesRead;
    }
    const extra = await handle.read(Buffer.alloc(1), 0, 1, position);
    const after = await handle.stat();
    if (extra.bytesRead || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('Le fichier TONE3000 a changé pendant sa lecture. Recommencez l’import.');
    return bytes;
  } finally { await handle.close(); }
}

export class ToneSourceVault {
  constructor(readonly directory: string) {}

  private path(sha256: string): string {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Référence de source TONE3000 invalide.');
    return join(this.directory, `${sha256}.t3kpreset`);
  }

  async read(source: ToneNativeSource): Promise<Buffer> {
    if (source.profile !== 'tone3000-preset-v1' || !Number.isInteger(source.byteLength) || source.byteLength < 1 || source.byteLength > TONE_PRESET_MAX_BYTES) throw new Error('Référence de source TONE3000 invalide.');
    const path = this.path(source.sha256);
    let info;
    try { info = await lstat(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Source TONE3000 absente de cet ordinateur. Réassociez le fichier .t3kpreset d’origine ; le JSON du rig ne contient pas les modèles embarqués.');
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size !== source.byteLength) throw new Error('Source TONE3000 locale modifiée. Réimportez le preset d’origine.');
    const bytes = await readBoundedToneFile(path);
    if (bytes.length !== source.byteLength || fingerprint(bytes) !== source.sha256) throw new Error('Empreinte de source TONE3000 différente. Réimportez le preset d’origine.');
    return bytes;
  }

  /** Call only after the native decoder has accepted the source bytes. */
  async retain(bytes: Uint8Array, fileName: string): Promise<ToneNativeSource> {
    if (!bytes.byteLength || bytes.byteLength > TONE_PRESET_MAX_BYTES) throw new Error('Preset TONE3000 trop volumineux.');
    const source: ToneNativeSource = {profile:'tone3000-preset-v1',sha256:fingerprint(bytes),byteLength:bytes.byteLength,fileName:basename(fileName)};
    if (!source.fileName || source.fileName.length > 255 || !/\.t3kpreset$/i.test(source.fileName) || /[\x00-\x1f]/.test(source.fileName)) throw new Error('Nom de fichier .t3kpreset invalide.');
    await mkdir(this.directory, {recursive:true});
    const path = this.path(source.sha256);
    try {
      await lstat(path);
      await this.read(source);
      return source;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const temporary = `${path}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(bytes); await handle.sync(); await handle.close();
      // Publishing a hard link is atomic and exclusive, including concurrent imports.
      // The complete temporary inode is never exposed under the final name partially.
      try { await link(temporary, path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        await this.read(source);
      }
      return source;
    } finally {
      await handle.close().catch(() => undefined);
      await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
    }
  }
}
