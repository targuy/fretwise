import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const directory = resolve('artifacts', `reaper-ui-${new Date().toISOString().replaceAll(':', '-')}`);
await mkdir(directory, { recursive: true });
await build({ entryPoints: ['electron/reaper-ui-smoke.ts'], outfile: join(directory, 'main.mjs'),
  bundle: true, platform: 'node', target: 'node22', format: 'esm', external: ['electron'] });
await build({ entryPoints: ['electron/preload.ts'], outfile: join(directory, 'preload.cjs'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'] });
const env = { ...process.env, RIGSTUDIO_REAPER_UI_SMOKE_DIR: directory };
delete env.ELECTRON_RUN_AS_NODE;
const electron = createRequire(import.meta.url)('electron');
const child = spawn(electron, [join(directory, 'main.mjs')], { env, stdio: 'inherit', windowsHide: true });
const timeout = setTimeout(() => { child.kill(); process.exitCode = 1; }, 60000);
child.on('exit', code => { clearTimeout(timeout); process.exitCode = code ?? 1; console.log(`REAPER UI evidence: ${directory}`); });
