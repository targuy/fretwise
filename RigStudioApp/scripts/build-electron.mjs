import { build } from 'esbuild';
import { resolve } from 'node:path';
import { writeBuildProvenance } from './release-payload.mjs';
await build({entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.mjs',
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  external: ['electron','sql.js']});
await build({entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs',
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron']});
await writeBuildProvenance(resolve(import.meta.dirname, '..'));
