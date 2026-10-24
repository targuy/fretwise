import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ReaperCommand, ReaperMidiBinding, ReaperPlugin, ReaperSavedRig,
  ReaperSnapshot, ReaperStatus, ReaperUserCommand } from '../src/reaper-domain.js';

const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_REQUEST = 128 * 1024;
// TONE3000 VST3 exposes 2128 parameters in REAPER 7.76; retain the complete set.
const MAX_PARAMETERS = 4096;
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Commande REAPER invalide.');
  return value as Record<string, unknown>;
};
function text(value: unknown, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) throw new Error('Texte REAPER invalide.');
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error('Valeur REAPER hors limites.');
  return value;
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('État REAPER invalide.');
  return value;
}
function identity(value: unknown): string {
  const id = text(value, 128);
  if (!/^[a-zA-Z0-9_.:{}-]+$/.test(id)) throw new Error('Identifiant REAPER invalide.');
  return id;
}
function binding(value: unknown): ReaperMidiBinding | undefined {
  if (value === undefined) return;
  const input = record(value);
  if (input.type !== 'pc' && input.type !== 'cc') throw new Error('Affectation MIDI invalide.');
  return { type: input.type, channel: integer(input.channel, 1, 16),
    number: integer(input.number, 0, 127), device: integer(input.device, -1, 1023) };
}

/** Only bounded musical controls cross renderer IPC; paths and project IDs are main-owned. */
export function validateReaperUserCommand(value: unknown): ReaperUserCommand {
  const input = record(value), payload = record(input.payload);
  switch (input.action) {
    case 'addFx': return { action: input.action, payload: { ident: text(payload.ident, 2048) } };
    case 'removeFx': case 'showFx': return { action: input.action, payload: { guid: identity(payload.guid) } };
    case 'moveFx':
      if (payload.delta !== -1 && payload.delta !== 1) throw new Error('Déplacement REAPER invalide.');
      return { action: input.action, payload: { guid: identity(payload.guid), delta: payload.delta } };
    case 'setParam':
      if (typeof payload.value !== 'number' || !Number.isFinite(payload.value) || payload.value < 0 || payload.value > 1) throw new Error('Paramètre REAPER hors limites.');
      return { action: input.action, payload: { guid: identity(payload.guid), ident: text(payload.ident, 256), value: payload.value } };
    case 'setEnabled': return { action: input.action, payload: { guid: identity(payload.guid), enabled: boolean(payload.enabled) } };
    case 'captureScene': case 'updateScene': return { action: input.action,
      payload: { id: identity(payload.id), name: text(payload.name, 80), midi: binding(payload.midi) } };
    case 'deleteScene': case 'recallScene': return { action: input.action, payload: { id: identity(payload.id) } };
    case 'setMonitoring': return { action: input.action, payload: { enabled: boolean(payload.enabled), input: integer(payload.input, 0, 1023) } };
    default: throw new Error('Commande REAPER non autorisée.');
  }
}

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}
async function boundedJson(path: string): Promise<unknown> {
  if ((await stat(path)).size > MAX_RESPONSE) throw new Error('Réponse REAPER trop volumineuse.');
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}
async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await rename(temporary, path); }
  finally { await unlink(temporary).catch(() => {}); }
}

/** Serialized local mailbox. Timeouts never resend a command or claim successful application. */
export class ReaperBridge {
  private tail: Promise<void> = Promise.resolve();
  private queued = 0;
  private uncertain = false;
  constructor(readonly directory: string, private readonly options: { timeoutMs?: number; pollMs?: number } = {}) {}

  request(command: ReaperCommand): Promise<unknown> {
    if (this.queued >= 32) return Promise.reject(new Error('Trop de commandes REAPER en attente.'));
    this.queued++;
    const result = this.tail.then(() => this.dispatch(command));
    this.tail = result.then(() => {}, () => {}).finally(() => { this.queued--; });
    return result;
  }

  private async dispatch(command: ReaperCommand): Promise<unknown> {
    const readonly = command.action === 'snapshot' || command.action === 'catalog';
    if (this.uncertain && !readonly) throw new Error('Résultat REAPER incertain. Actualisez la connexion avant une nouvelle modification.');
    await mkdir(this.directory, { recursive: true });
    const lockPath = join(this.directory, 'client.lock');
    let lock;
    try { lock = await open(lockPath, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // A different living client owns the mailbox; never race it or steal a timed-out mutation.
      let previous: Record<string, unknown>;
      try { previous = record(await boundedJson(lockPath)); }
      catch { throw new Error('Connexion REAPER occupée. Relancez RigStudio après la fin de l’opération.'); }
      const pid = integer(previous.pid, 1, 2 ** 31 - 1);
      try { process.kill(pid, 0); throw new Error('Une autre instance de RigStudio utilise REAPER.'); }
      catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ESRCH') throw cause;
      }
      await unlink(lockPath);
      lock = await open(lockPath, 'wx', 0o600);
    }
    await lock.writeFile(JSON.stringify({ pid: process.pid }));
    const id = randomUUID(), expiresAt = Date.now() + (this.options.timeoutMs ?? 20_000);
    const requestPath = join(this.directory, 'request.json'), responsePath = join(this.directory, 'response.json');
    let published = false;
    try {
      const request = { protocol: 1, id, expiresAt, ...command };
      if (Buffer.byteLength(JSON.stringify(request)) > MAX_REQUEST) throw new Error('Commande REAPER trop volumineuse.');
      // Expired commands are never useful; a still-live outstanding command belongs to another client.
      if (await exists(requestPath)) {
        const previous = record(await boundedJson(requestPath));
        if (typeof previous.expiresAt !== 'number' || previous.expiresAt >= Date.now()) throw new Error('Une commande REAPER est encore en attente.');
        await unlink(requestPath);
      }
      await atomicJson(requestPath, request); published = true;
      while (Date.now() < expiresAt) {
        let received: unknown;
        try { received = await boundedJson(responsePath); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if (received !== undefined) {
          const response = record(received);
          if (response.id === id) {
            if (response.protocol !== 1 || typeof response.ok !== 'boolean') throw new Error('Réponse REAPER invalide.');
            await unlink(responsePath).catch(() => {});
            if (!response.ok) throw new Error(typeof response.error === 'string' ? response.error : 'Commande refusée par REAPER.');
            if (command.action === 'snapshot') this.uncertain = false;
            return response.result;
          }
        }
        await sleep(this.options.pollMs ?? 40);
      }
      throw new Error('REAPER ne répond pas. Commande non répétée ; actualisez pour vérifier son résultat.');
    } catch (error) {
      if (published && !readonly) this.uncertain = true;
      throw error;
    } finally {
      // Delete only our own unconsumed request. If consumed, the result can still be uncertain.
      if (published && await exists(requestPath)) {
        try { if (record(await boundedJson(requestPath)).id === id) await unlink(requestPath); } catch { /* Leave unknown requests untouched. */ }
      }
      await lock.close();
      await unlink(lockPath).catch(() => {});
    }
  }
}

export function validateReaperSnapshot(value: unknown): ReaperSnapshot {
  const data = record(value);
  if (data.protocol !== 1 || typeof data.projectId !== 'string' || typeof data.version !== 'string'
      || typeof data.name !== 'string' || typeof data.trackGuid !== 'string' || typeof data.projectPath !== 'string'
      || !Array.isArray(data.effects) || !Array.isArray(data.scenes) || !Array.isArray(data.warnings)
      || !Array.isArray(data.audioInputs) || !Array.isArray(data.midiInputs)
      || typeof data.dirty !== 'boolean' || typeof data.monitoring !== 'boolean') throw new Error('État REAPER invalide.');
  if (data.effects.length > 32 || data.scenes.length > 32 || data.audioInputs.length > 1024
      || data.midiInputs.length > 1024 || data.warnings.length > 128) throw new Error('État REAPER trop volumineux.');
  const normalized = (value: unknown): void => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error('Paramètre REAPER hors limites.');
  };
  const seen = new Set<string>();
  if (data.bridgeVersion !== undefined) integer(data.bridgeVersion, 1, 1_000_000);
  for (const item of data.effects) {
    const fx = record(item), guid = identity(fx.guid);
    if (seen.has(guid)) throw new Error('Identité d’effet REAPER dupliquée.');
    seen.add(guid); text(fx.ident, 2048); text(fx.name, 2048); boolean(fx.enabled); boolean(fx.offline);
    if (!Array.isArray(fx.parameters) || fx.parameters.length > MAX_PARAMETERS) throw new Error('Paramètres REAPER invalides.');
    const params = new Set<string>();
    for (const entry of fx.parameters) {
      const param = record(entry), id = text(param.ident, 256);
      if (params.has(id)) throw new Error('Identité de paramètre REAPER dupliquée.');
      params.add(id); integer(param.index, 0, MAX_PARAMETERS - 1); text(param.name, 512); normalized(param.value);
      if (typeof param.formatted !== 'string' || param.formatted.length > 2048) throw new Error('Valeur affichée REAPER invalide.');
      if (param.step !== undefined && (typeof param.step !== 'number' || !Number.isFinite(param.step) || param.step < 0 || param.step > 1)) throw new Error('Pas REAPER invalide.');
      if (param.toggle !== undefined) boolean(param.toggle);
    }
  }
  const scenes = new Set<string>();
  for (const entry of data.scenes) {
    const scene = record(entry), id = identity(scene.id);
    if (scenes.has(id)) throw new Error('Identité de scène REAPER dupliquée.');
    scenes.add(id); text(scene.name, 80); binding(scene.midi);
    if (!Array.isArray(scene.fx) || scene.fx.length > 32) throw new Error('Scène REAPER invalide.');
    for (const entryFx of scene.fx) {
      const fx = record(entryFx); identity(fx.guid); boolean(fx.enabled);
      if (!Array.isArray(fx.parameters) || fx.parameters.length > MAX_PARAMETERS) throw new Error('Scène REAPER invalide.');
      for (const entryParam of fx.parameters) { const param = record(entryParam); text(param.ident, 256); normalized(param.value); }
    }
  }
  for (const input of data.audioInputs) text(input, 2048);
  for (const entry of data.midiInputs) { const input = record(entry); integer(input.id, 0, 1023); text(input.name, 2048); }
  for (const warning of data.warnings) text(warning, 4096);
  integer(data.input, -1, 2 ** 31 - 1);
  if (data.activeSceneId !== undefined) identity(data.activeSceneId);
  if (data.lastMidi !== undefined) {
    const event = record(data.lastMidi); binding(event); integer(event.value, 0, 127);
  }
  return data as unknown as ReaperSnapshot;
}
const snapshot = validateReaperSnapshot;

export interface ReaperServiceOptions {
  templatePath: string;
  executable?: string;
  launchProcess?: (executable: string, args: string[]) => Promise<void>;
  bridge?: ReaperBridge;
}

/** App-owned project library and REAPER lifecycle; never opens or overwrites arbitrary user files. */
export class ReaperService {
  readonly bridge: ReaperBridge;
  private executable?: string;
  private ready?: Promise<void>;
  private launchInFlight?: Promise<ReaperStatus>;
  constructor(readonly directory: string, private readonly options: ReaperServiceOptions) {
    this.directory = resolve(directory);
    this.bridge = options.bridge ?? new ReaperBridge(this.directory);
    this.executable = options.executable;
  }
  get scriptPath(): string { return join(this.directory, 'RigStudio.lua'); }
  private get projectsPath(): string { return join(this.directory, 'projects'); }

  async prepare(): Promise<void> {
    if (!this.ready) this.ready = this.initialize().catch(error => { this.ready = undefined; throw error; });
    return this.ready;
  }
  private async initialize(): Promise<void> {
    await mkdir(this.projectsPath, { recursive: true });
    const source = await readFile(this.options.templatePath, 'utf8');
    if (!source.includes('__RIGSTUDIO_BRIDGE_DIR__')) throw new Error('Connecteur REAPER incomplet.');
    const script = source.replaceAll('__RIGSTUDIO_BRIDGE_DIR__', JSON.stringify(this.directory.replaceAll('\\', '/')));
    await writeFile(this.scriptPath, script, { mode: 0o600 });
    await this.detectExecutable();
  }
  private async detectExecutable(): Promise<void> {
    if (!this.executable) {
      const candidates = process.platform === 'win32'
        ? [join(process.env.ProgramFiles ?? 'C:/Program Files', 'REAPER (x64)', 'reaper.exe'), join(process.env.ProgramFiles ?? 'C:/Program Files', 'REAPER', 'reaper.exe')]
        : process.platform === 'darwin' ? ['/Applications/REAPER.app/Contents/MacOS/REAPER'] : ['/usr/bin/reaper', '/usr/local/bin/reaper'];
      for (const candidate of candidates) if (await exists(candidate)) { this.executable = candidate; break; }
    }
  }

  async list(): Promise<ReaperSavedRig[]> {
    await this.prepare();
    const result: ReaperSavedRig[] = [];
    for (const entry of await readdir(this.projectsPath)) {
      if (!/^[a-zA-Z0-9-]+\.json$/.test(entry)) continue;
      try {
        const meta = record(await boundedJson(join(this.projectsPath, entry)));
        const id = identity(meta.id), path = this.projectPath(id);
        if (entry !== `${id}.json` || !await exists(path)) continue;
        result.push({ id, name: text(meta.name), savedAt: text(meta.savedAt), path });
      } catch { /* Incomplete receipt is not a successfully saved library entry. */ }
    }
    return result.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async status(): Promise<ReaperStatus> {
    await this.prepare();
    await this.detectExecutable();
    const rigs = await this.list();
    const base = { installed: !!this.executable, executable: this.executable, bridgePath: this.scriptPath, rigs };
    // Do not make the disconnected page wait for an ordinary command timeout.
    if (!await exists(join(this.directory, 'heartbeat.json'))) return { ...base, connected: false, detail: 'Lancez REAPER pour connecter le studio PC.' };
    try {
      const heartbeat = await stat(join(this.directory, 'heartbeat.json'));
      if (Date.now() - heartbeat.mtimeMs > 5000) return { ...base, connected: false, detail: 'Connexion REAPER interrompue. Relancez le connecteur.' };
      return { ...base, connected: true, snapshot: snapshot(await this.bridge.request({ action: 'snapshot' })), detail: 'REAPER connecté.' };
    } catch (error) { return { ...base, connected: false, detail: error instanceof Error ? error.message : 'Connexion REAPER indisponible.' }; }
  }

  launch(): Promise<ReaperStatus> {
    if (!this.launchInFlight) {
      this.launchInFlight = this.launchHost().finally(() => { this.launchInFlight = undefined; });
    }
    return this.launchInFlight;
  }

  private async launchHost(): Promise<ReaperStatus> {
    await this.prepare();
    const current = await this.status();
    if (current.connected) return current;
    const pidFile = join(this.directory, 'host.json');
    if (await exists(pidFile)) {
      const previous = record(await boundedJson(pidFile));
      if (typeof previous.pid === 'number') {
        try {
          process.kill(integer(previous.pid, 1, 2 ** 31 - 1), 0);
          return { ...current, detail: 'REAPER est déjà lancé. Terminez ses fenêtres de démarrage, puis actualisez la connexion.' };
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      }
    }
    if (!this.executable) throw new Error('REAPER introuvable. Installez REAPER 64 bits, puis relancez RigStudio.');
    const config = join(this.directory, 'reaper.ini');
    if (!await exists(config)) await writeFile(config, '[REAPER]\n', { flag: 'wx', mode: 0o600 });
    const args = ['-newinst', '-cfgfile', config, '-new', '-nosplash', this.scriptPath];
    if (this.options.launchProcess) await this.options.launchProcess(this.executable, args);
    else await new Promise<void>((done, reject) => {
      const child = spawn(this.executable!, args, { shell: false, windowsHide: true, detached: true, stdio: 'ignore' });
      child.once('error', reject); child.once('spawn', () => {
        child.unref();
        atomicJson(pidFile, { pid: child.pid, startedAt: new Date().toISOString() }).then(done, reject);
      });
    });
    for (let attempt = 0; attempt < 40; attempt++) {
      await sleep(250);
      const observed = await this.status();
      if (observed.connected) return observed;
    }
    return { ...current, detail: 'REAPER lancé. Terminez ses éventuelles fenêtres de démarrage, puis actualisez la connexion.' };
  }

  async catalog(): Promise<ReaperPlugin[]> {
    const result = await this.bridge.request({ action: 'catalog' });
    if (!Array.isArray(result) || result.length > 20_000) throw new Error('Catalogue REAPER invalide.');
    return result.map(item => { const data = record(item); return { name: text(data.name, 2048), ident: text(data.ident, 2048) }; });
  }

  async create(name: unknown, starter: unknown): Promise<ReaperSnapshot> {
    await this.prepare();
    return snapshot(await this.bridge.request({ action: 'createRig', payload: { id: randomUUID(), name: text(name, 100), starter: boolean(starter) } }));
  }
  async command(value: unknown): Promise<ReaperSnapshot> {
    return snapshot(await this.bridge.request(validateReaperUserCommand(value)));
  }
  async loadTonePreset(payload: Extract<ReaperCommand, { action: 'loadTonePreset' }>['payload']): Promise<ReaperSnapshot> {
    return snapshot(await this.bridge.request({ action: 'loadTonePreset', payload: {
      guid: identity(payload.guid), presetName: text(payload.presetName), presetId: text(payload.presetId),
      primerName: text(payload.primerName), primerId: text(payload.primerId),
    } }));
  }
  private projectPath(id: string): string {
    if (!/^[a-zA-Z0-9-]{1,128}$/.test(id)) throw new Error('Projet REAPER invalide.');
    return join(this.projectsPath, `${id}.rpp`);
  }
  async save(): Promise<ReaperStatus> {
    await this.prepare();
    const before = snapshot(await this.bridge.request({ action: 'snapshot' }));
    const path = this.projectPath(before.projectId);
    const after = snapshot(await this.bridge.request({ action: 'saveProject', payload: { path } }));
    if (after.projectId !== before.projectId || after.dirty || resolve(after.projectPath).toLowerCase() !== resolve(path).toLowerCase()
        || !await exists(path) || (await stat(path)).size < 20) throw new Error('Sauvegarde REAPER non confirmée. Actualisez avant de réessayer.');
    await atomicJson(join(this.projectsPath, `${before.projectId}.json`),
      { id: before.projectId, name: after.name, savedAt: new Date().toISOString() });
    return this.status();
  }
  async open(id: unknown): Promise<ReaperStatus> {
    const key = identity(id), selected = (await this.list()).find(item => item.id === key);
    if (!selected) throw new Error('Rig REAPER introuvable dans la bibliothèque.');
    const after = snapshot(await this.bridge.request({ action: 'openProject', payload: { path: this.projectPath(key) } }));
    if (after.projectId !== key || resolve(after.projectPath).toLowerCase() !== resolve(this.projectPath(key)).toLowerCase()) throw new Error('Identité du projet REAPER incohérente.');
    return this.status();
  }
}
