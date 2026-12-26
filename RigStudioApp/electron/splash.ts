/** Picture shown while the library, catalogues and devices load. It must never prevent RigStudio from opening. */
import { BrowserWindow } from 'electron';

/** Half the picture's 1672 x 941 pixels: sharp on high-density screens, smaller than the smallest app window. */
const WIDTH = 836, HEIGHT = 470;
/** Below this the picture would only flash. */
const MIN_VISIBLE_MS = 1500;
/** A picture that is not ready by then is skipped. */
const MAX_WAIT_MS = 2000;

const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

export interface Splash {
  /** Resolves once the picture has been visible long enough to be seen. */
  seen(): Promise<void>;
  close(): void;
}

export async function openSplash(file: string): Promise<Splash> {
  let splash: BrowserWindow | undefined, shownAt = 0;
  const close = () => { if (splash && !splash.isDestroyed()) splash.destroy(); splash = undefined; };
  try {
    // Not closable: closing the only window would quit RigStudio in the middle of its start.
    const opened = splash = new BrowserWindow({ width: WIDTH, height: HEIGHT, useContentSize: true, center: true, frame: false,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false, closable: false, show: false,
      title: 'RigStudio', backgroundColor: '#0a0504',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    opened.webContents.on('will-navigate', event => event.preventDefault());
    const ready = new Promise<boolean>(done => opened.once('ready-to-show', () => done(true)));
    const loaded = opened.loadFile(file).then(() => ready);
    if (await Promise.race([loaded, pause(MAX_WAIT_MS).then(() => false)])) { opened.show(); shownAt = Date.now(); }
    else { loaded.catch(() => undefined); close(); }
  } catch { console.warn('Écran de démarrage indisponible ; ouverture de RigStudio sans image.'); close(); }
  return { seen: () => splash ? pause(Math.max(0, shownAt + MIN_VISIBLE_MS - Date.now())) : Promise.resolve(), close };
}
