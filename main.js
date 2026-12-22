'use strict';
// Green Room main process: one window, SmartSpectra's IPC bridge, camera
// permission for our own page only, and nothing written to disk.
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, ipcMain, session, safeStorage, shell } = require('electron');
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

// Optional .env next to the app (KEY=value lines). Never committed.
function loadDotEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
loadDotEnv();

const QA_DIR = process.env.GREENROOM_QA ? path.resolve(process.env.GREENROOM_QA) : null;
const QA_LIVE = !!QA_DIR && process.env.GREENROOM_QA_MODE === 'live';
const QA_RELAUNCH = !!QA_DIR && process.env.GREENROOM_QA_MODE === 'relaunch';
if (QA_LIVE) {
  // Live-path check without a webcam: Chromium's built-in fake camera.
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  // Optional: a video file as the fake camera, to test a slow 15-20 fps webcam.
  if (process.env.GREENROOM_FAKE_CAM) app.commandLine.appendSwitch('use-file-for-fake-video-capture', process.env.GREENROOM_FAKE_CAM);
}

// The API key can also be pasted into the app. If the person ticks "Remember",
// it's kept in the app's own folder, encrypted with the OS keychain when available.
const keyFile = () => path.join(app.getPath('userData'), 'smartspectra-key.bin');
function readSavedKey() {
  try {
    const buf = fs.readFileSync(keyFile());
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
  } catch { return ''; }
}
ipcMain.handle('green-room:save-key', (_e, key) => {
  const k = String(key || '').trim();
  if (!k) { fs.rmSync(keyFile(), { force: true }); return true; }
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(k) : Buffer.from(k, 'utf8');
  fs.writeFileSync(keyFile(), data, { mode: 0o600 });
  return true;
});

// Optional demo recording of the Green Room window (opt-in on the start
// screen). Saved to the person's Videos folder, then shown in the folder.
ipcMain.handle('green-room:save-recording', async (_e, bytes) => {
  const dir = path.join(app.getPath('videos'), 'Green Room');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const file = path.join(dir, `green-room-demo-${stamp}.webm`);
  fs.writeFileSync(file, Buffer.from(bytes));
  if (!QA_DIR) shell.showItemInFolder(file);
  return file;
});

ipcMain.handle('green-room:config', () => ({
  apiKey: process.env.SMARTSPECTRA_API_KEY || readSavedKey(),
  // SDK telemetry is opt-in in Green Room (the SDK's own default is on).
  telemetry: process.env.GREENROOM_TELEMETRY === '1',
  qa: !!QA_DIR,
  qaMode: QA_LIVE ? 'live' : 'sim',
}));

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#0d0b14',
    title: 'Green Room',
    webPreferences: {
      // Keep feeding camera frames to the SDK even when the window isn't in front.
      backgroundThrottling: false,
      preload: path.join(__dirname, 'dist', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  bindSmartSpectraIpc(win);

  // Capture for the opt-in demo recording: only ever this window's own page.
  win.webContents.session.setDisplayMediaRequestHandler((_req, callback) => {
    callback({ video: win.webContents.mainFrame });
  });

  // Stay on our own page: no navigation, no pop-ups.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'), QA_DIR ? { query: { qa: QA_LIVE ? 'live' : QA_RELAUNCH ? 'relaunch' : '1' } } : undefined);
  if (QA_DIR) runQa(win);
}

// Camera only, and only for our bundled page. Everything else is denied.
function lockDownPermissions() {
  const isOurs = (url) => typeof url === 'string' && url.startsWith('file://');
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    const mediaTypes = (details && details.mediaTypes) || [];
    const cameraOnly = mediaTypes.every((t) => t === 'video');
    // 'display-capture' is the opt-in demo recording, which is limited to this
    // window by the display-media handler in createWindow().
    callback(isOurs(url) && ((permission === 'media' && cameraOnly) || permission === 'display-capture'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) =>
    (permission === 'media' || permission === 'display-capture') && isOurs(origin || (wc && wc.getURL())));
}

// Automated UI check (npm run qa): the page runs a simulated warm-up at high
// speed; we save a screenshot each time the phase changes and log every
// console warning or error.
function runQa(win) {
  fs.mkdirSync(QA_DIR, { recursive: true });
  const log = [];
  win.webContents.on('console-message', (event) => {
    const level = event.level ?? event.params?.level;
    const message = event.message ?? event.params?.message;
    if (level === 'warning' || level === 'error' || level >= 2) log.push(`[${level}] ${message}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => log.push(`[crash] ${d.reason}`));
  win.webContents.once('did-finish-load', () => setTimeout(async () => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(QA_DIR, '00-welcome.png'), img.toPNG());
    // A real user gesture, as a person's click would be.
    if (QA_LIVE) win.webContents.executeJavaScript("document.getElementById('startLive').click()", true);
    else if (!QA_RELAUNCH) win.webContents.executeJavaScript("document.getElementById('startSim').click()", true);
  }, 600));
  let n = 0;
  win.on('page-title-updated', (_e, title) => {
    const tag = String(title).replace(/^Green Room\s*[·-]?\s*/, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'start';
    const idx = String(++n).padStart(2, '0');
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(QA_DIR, `${idx}-${tag}.png`), img.toPNG());
      if (tag === 'ready-card') {
        const note = await win.webContents.executeJavaScript("document.getElementById('cardNote').textContent");
        log.push(`[info] ${note}`);
        fs.writeFileSync(path.join(QA_DIR, 'console.log'), log.join('\n') + '\n');
        setTimeout(() => app.quit(), 300);
      }
    }, tag === 'ready-card' ? 900 : 1200);
  });
  if (QA_RELAUNCH) {
    // Second launch: the key, consent and choices from the last run should be ready.
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      const r = await win.webContents.executeJavaScript(`JSON.stringify({ keyBoxHidden: document.getElementById('keyBox').classList.contains('hidden'), consent: document.getElementById('consentCheck').checked, record: document.getElementById('recordDemo').checked, startEnabled: !document.getElementById('startLive').disabled })`);
      fs.writeFileSync(path.join(QA_DIR, 'relaunch.json'), r);
      app.quit();
    }, 1200));
    return;
  }
  if (QA_LIVE) {
    // Live-path run with the fake camera: camera check, readings paused by a
    // low-frame-rate stop, and the warm-up still running to its ready card.
    const js = (code) => win.webContents.executeJavaScript(code);
    const out = {};
    const finish = (why) => {
      out.end = why;
      fs.writeFileSync(path.join(QA_DIR, 'live-result.json'), JSON.stringify(out, null, 2));
      fs.writeFileSync(path.join(QA_DIR, 'console.log'), log.join('\n') + '\n');
      app.quit();
    };
    win.on('page-title-updated', async (_e, title) => {
      if (/Check-in/.test(title) && !out.checkin) {
        out.checkin = await js(`JSON.stringify({ rates: window.__qa.rates(), quality: document.getElementById('quality').textContent })`);
        setTimeout(async () => {
          await js('window.__qa.pauseReadings()');
          out.paused = await js(`JSON.stringify({ quality: document.getElementById('quality').textContent, resumeButton: !!document.querySelector('#quality button'), phase: window.__qa.phase() })`);
          const img = await win.webContents.capturePage();
          fs.writeFileSync(path.join(QA_DIR, 'live-paused.png'), img.toPNG());
        }, 1500);
      }
      if (/Ready card/.test(title)) {
        out.card = await js(`JSON.stringify({ headline: document.getElementById('cardHeadline').textContent, note: document.getElementById('cardNote').textContent, error: document.getElementById('errorBanner').textContent, cameraOff: !document.getElementById('preview').srcObject })`);
        const img = await win.webContents.capturePage();
        fs.writeFileSync(path.join(QA_DIR, 'live-card.png'), img.toPNG());
        finish('ready card');
      }
      if (title === 'Green Room' && out.checkin) {
        out.backToStart = await js(`document.getElementById('errorBanner').textContent`);
        finish('returned to start');
      }
    });
    setTimeout(() => finish('timeout'), 100000);
    return;
  }
  setTimeout(() => {
    fs.writeFileSync(path.join(QA_DIR, 'console.log'), log.concat('[qa] timed out').join('\n') + '\n');
    app.exit(1);
  }, 120000);
}

app.whenReady().then(() => {
  lockDownPermissions();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
