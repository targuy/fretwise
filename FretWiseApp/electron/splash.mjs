/** Picture shown while the server and its models load. It must never prevent FretWise from opening. */
import { BrowserWindow } from 'electron';

/** Same picture size and timings as RigStudio (RigStudioApp/electron/splash.ts). */
const WIDTH = 836, HEIGHT = 470;
const MIN_VISIBLE_MS = 1500;
const MAX_WAIT_MS = 2000;

const pause = ms => new Promise(done => setTimeout(done, ms));

export async function openSplash(file) {
  let splash, shownAt = 0;
  const close = () => { if (splash && !splash.isDestroyed()) splash.destroy(); splash = undefined; };
  try {
    // Not closable: closing the only window would quit FretWise in the middle of its start.
    const opened = splash = new BrowserWindow({ width: WIDTH, height: HEIGHT, useContentSize: true, center: true, frame: false,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false, closable: false, show: false,
      title: 'FretWise', backgroundColor: '#0a0504',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    opened.webContents.on('will-navigate', event => event.preventDefault());
    const ready = new Promise(done => opened.once('ready-to-show', () => done(true)));
    const loaded = opened.loadFile(file).then(() => ready);
    if (await Promise.race([loaded, pause(MAX_WAIT_MS).then(() => false)])) { opened.show(); shownAt = Date.now(); }
    else { loaded.catch(() => undefined); close(); }
  } catch { console.warn('Écran de démarrage indisponible ; ouverture de FretWise sans image.'); close(); }
  return { seen: () => splash ? pause(Math.max(0, shownAt + MIN_VISIBLE_MS - Date.now())) : Promise.resolve(), close };
}
