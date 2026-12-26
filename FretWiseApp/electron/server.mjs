/** Start and stop of the FretWise server process. */
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { serverEnvironment } from './policy.mjs';

/** First start after an installation: the antivirus reads every file. */
const START_TIMEOUT_MS = 90_000;

/**
 * Start the server and wait until it answers.
 * @param {{command: string, args: string[], cwd: string, log: string, onExit: (code: number | null) => void}} options
 * @returns {Promise<{origin: string, stop: () => void}>}
 */
export async function startServer({ command, args, cwd, log, onExit }) {
  await mkdir(dirname(log), { recursive: true });
  // The server stops when this pipe closes, even if the application is killed.
  const child = spawn(command, args, {
    cwd, env: serverEnvironment(process.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  child.stdin.on('error', () => undefined);
  child.stderr.pipe(createWriteStream(log));
  let stopping = false;
  const stop = () => { stopping = true; child.stdin.end(); };
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { stop(); child.kill(); reject(Error('Le moteur FretWise ne répond pas.')); }, START_TIMEOUT_MS);
    const settle = (action, value) => { clearTimeout(timer); action(value); };
    child.once('error', error => settle(reject, error));
    child.once('exit', code => settle(reject, Error(`Le moteur FretWise s’est arrêté au démarrage (code ${code}).`)));
    createInterface({ input: child.stdout }).on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.event === 'ready' && Number.isInteger(message.port)) settle(resolve, message.port);
      if (message.event === 'error') settle(reject, Error(String(message.message)));
    });
  });
  child.once('exit', code => { if (!stopping) onExit(code); });
  return { origin: `http://127.0.0.1:${port}`, stop };
}
