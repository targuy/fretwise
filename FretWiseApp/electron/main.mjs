/** FretWise desktop shell: one window on the local server, links to Rig Studio, no access to Node from the page. */
import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron';
import { join, resolve } from 'node:path';
import { linkTarget, permissionAllowed } from './policy.mjs';
import { startServer } from './server.mjs';
import { openSplash } from './splash.mjs';

const base = import.meta.dirname;
let window, server, splash;

/** Packaged: the frozen server. Development: the same module from the project environment. */
function serverCommand() {
  const args = ['--config-dir', join(app.getPath('userData'), 'config'),
    '--library', join(app.getPath('documents'), 'FretWise')];
  if (app.isPackaged) {
    const directory = join(process.resourcesPath, 'server');
    return { command: join(directory, process.platform === 'win32' ? 'fretwise-server.exe' : 'fretwise-server'), args, cwd: directory };
  }
  const root = resolve(base, '../..');
  return { command: 'pixi', args: ['run', 'python', 'FretWiseApp/native/server.py', ...args], cwd: root };
}

async function openRigStudio(url) {
  if (!app.getApplicationNameForProtocol('rigstudio://')) {
    await dialog.showMessageBox(window, { type: 'info', title: 'Rig Studio', message: 'Rig Studio n’est pas installé.',
      detail: 'Les rigs se créent dans Rig Studio, une application séparée. Installez-la, puis recommencez : le morceau et l’artiste lui seront transmis.' });
    return;
  }
  await shell.openExternal(url);
}

function openLink(url) {
  const target = linkTarget(url, server.origin);
  const opened = target === 'rigstudio' ? openRigStudio(url) : target === 'web' ? shell.openExternal(url) : undefined;
  opened?.catch(error => dialog.showErrorBox('FretWise', `Ouverture impossible : ${error.message}`));
}

function restrictPage(origin) {
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer, details) =>
    answer(permissionAllowed(permission, details.requestingUrl ?? contents.getURL(), origin, details)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requester, details) =>
    permissionAllowed(permission, requester, origin, details));
}

async function start() {
  server = await startServer({ ...serverCommand(), log: join(app.getPath('userData'), 'logs', 'server.log'),
    onExit: code => {
      dialog.showErrorBox('FretWise', `Le moteur FretWise s’est arrêté (code ${code}). Relancez l’application.\n\nJournal : ${join(app.getPath('userData'), 'logs', 'server.log')}`);
      app.exit(1);
    } });
  restrictPage(server.origin);
  window = new BrowserWindow({ width: 1440, height: 920, minWidth: 960, minHeight: 640, show: false, title: 'FretWise',
    backgroundColor: '#121416', icon: app.isPackaged ? undefined : join(base, '../packaging/icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  window.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', event => {
    if (linkTarget(event.url, server.origin) === 'app') return;
    event.preventDefault();
    openLink(event.url);
  });
  await window.loadURL(`${server.origin}/?splash=off`);
  await splash?.seen();
  window.show();
  splash?.close();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  // macOS needs its menu for copy, paste and quit; elsewhere the page has its own controls.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  // The splash screen can close before the main window exists: that is not a request to quit.
  app.on('window-all-closed', () => { if (window) app.quit(); });
  app.on('will-quit', () => server?.stop());
  app.whenReady().then(async () => {
    splash = await openSplash(resolve(base, '../public/splash.html'));
    await start();
  }).catch(error => {
    splash?.close();
    dialog.showErrorBox('FretWise', error instanceof Error ? error.message : String(error));
    server?.stop();
    app.exit(1);
  });
}
