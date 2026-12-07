// Desktop shell: runs the existing server inside the app and shows the panel as a private overlay.
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, screen, session } from 'electron';
import { release } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createSpeechEngine } from '../server/speech/engine.js';
import { hasModel } from '../server/speech/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Built app: keys live in .env beside the exe, never inside the packaged files.
const envFile = app.isPackaged ? path.join(path.dirname(process.execPath), '.env') : path.join(here, '..', '.env');
// First Windows 10 build that can leave a window out of screen capture entirely.
const MIN_BUILD = 19041;

app.setName('meeting-reference-panel');
// A text panel needs no graphics acceleration, and leaving it off saves about 100 MB.
app.disableHardwareAcceleration();

let win = null;
let origin = '';

function canStayPrivate() {
  return process.platform === 'win32' && Number(release().split('.')[2]) >= MIN_BUILD;
}

function loadEnv() {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// A fixed port keeps saved settings between launches; any free one will do if it is taken.
function startServer() {
  loadEnv();
  const log = (message) => console.log(message);
  const speech = createSpeechEngine({ log });
  speech.warmUp(); // loading takes a few seconds, so start before the meeting does
  const server = createApp(loadConfig(), { log, speech, envFile });
  const listen = (port) => new Promise((resolve, reject) => {
    const s = server.listen(port, '127.0.0.1', (error) => (error ? reject(error) : resolve(s)));
  });
  return listen(Number(process.env.DESKTOP_PORT) || 3939).catch(() => listen(0));
}

const send = (name, value) => win?.webContents.send('command', name, value);

function hide() {
  win.hide();
  send('visibility', false);
}

function show() {
  win.setContentProtection(true);
  win.showInactive(); // the meeting window keeps keyboard focus
  send('visibility', true);
}

let clickThrough = false;
function toggleClickThrough() {
  clickThrough = !clickThrough;
  win.setIgnoreMouseEvents(clickThrough);
}

const fade = (step) => win.setOpacity(Math.min(1, Math.max(0.4, win.getOpacity() + step)));

// These work while any other application has focus.
const SHORTCUTS = {
  'Control+Alt+H': () => (win.isVisible() ? hide() : show()),
  'Control+Alt+A': () => send('answer'),
  'Control+Alt+0': () => send('speaker', 0),
  'Control+Alt+1': () => send('speaker', 1),
  'Control+Alt+2': () => send('speaker', 2),
  'Control+Alt+M': toggleClickThrough,
  'Control+Alt+PageUp': () => fade(0.1),
  'Control+Alt+PageDown': () => fade(-0.1),
  'Control+Alt+Q': () => app.quit()
};

// Only this app's own page may use audio capture or write to the clipboard.
function limitPermissions() {
  const kinds = ['media', 'display-capture', 'clipboard-sanitized-write'];
  const allowed = (permission, url) => kinds.includes(permission) && url?.startsWith(origin);
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) => done(allowed(permission, contents.getURL())));
  session.defaultSession.setPermissionCheckHandler((contents, permission, from) => allowed(permission, `${from}`.replace(/\/$/, '')));
  // getDisplayMedia from our own page: grant the computer's own sound (loopback).
  // Chromium needs a video source in the grant, so a screen source is attached and the page drops
  // its video track at once. No picker window appears (it would show on a share). The handler always
  // calls done() so the page's getDisplayMedia never hangs; on any trouble it denies cleanly.
  session.defaultSession.setDisplayMediaRequestHandler((request, done) => {
    if (!request.frame?.url?.startsWith(origin)) return done({});
    let answered = false;
    const finish = (value) => { if (!answered) { answered = true; done(value); } };
    // Never leave the request open: deny after a moment if the sources call stalls.
    const guard = setTimeout(() => finish({}), 2000);
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then((sources) => {
      clearTimeout(guard);
      if (!sources.length) return finish({});
      finish({ video: sources[0], audio: 'loopback' });
    }).catch(() => { clearTimeout(guard); finish({}); });
  }, { useSystemPicker: false });
  // A save dialog would be a separate window that others could see, so save straight to Downloads.
  session.defaultSession.on('will-download', (event, item) => {
    item.setSavePath(path.join(app.getPath('downloads'), `meeting-notes-${Date.now()}.txt`));
  });
}

async function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  // Three quarters of the screen wide and most of it tall, so answers need little scrolling. Centred at the top.
  const width = Math.round(area.width * 0.75);
  const height = Math.round(area.height * 0.85);
  win = new BrowserWindow({
    width, height, x: area.x + Math.round((area.width - width) / 2), y: area.y + 8,
    minWidth: 640, minHeight: 300,
    title: 'Meeting Reference Panel',
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    minimizable: false, // with no taskbar button a minimised window would be lost
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false, // no dictionaries to load
      backgroundThrottling: false, // keeps listening while hidden
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.removeMenu();
  // Set before the window is ever shown, so it never appears in a shared screen.
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setOpacity(0.96);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  // When unsure, show nothing.
  if (win.isContentProtected?.() === false) throw new Error('Windows would not keep the panel out of screen sharing.');
  win.on('closed', () => { win = null; });
  await win.loadURL(origin);
  win.show();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => win && show());
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
  ipcMain.on('hide', () => win && hide());

  app.whenReady().then(async () => {
    if (!canStayPrivate()) {
      // When unsure, show nothing.
      dialog.showErrorBox('Meeting Reference Panel', 'This computer cannot keep the panel out of a shared screen. Windows 10 version 2004 or later is needed.');
      return app.quit();
    }
    if (!hasModel()) {
      dialog.showErrorBox('Meeting Reference Panel', 'The speech model is missing. Run "npm run get-model" in the app folder, then start again.');
      return app.quit();
    }
    const server = await startServer();
    origin = `http://127.0.0.1:${server.address().port}`;
    limitPermissions();
    await createWindow();
    for (const [keys, action] of Object.entries(SHORTCUTS)) {
      if (!globalShortcut.register(keys, () => win && action())) console.log(`shortcut not available: ${keys}`);
    }
  }).catch((error) => {
    dialog.showErrorBox('Meeting Reference Panel', `Could not start: ${error.message}`);
    app.quit();
  });
}
