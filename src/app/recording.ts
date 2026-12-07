/**
 * The screen recorder's side in the main process: what can be recorded, the files a recording is
 * written into as it goes, and the little Stop button that floats over everything while recording
 * but is kept out of the recording itself.
 */
import { execFile } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { BrowserWindow, app, desktopCapturer, ipcMain, screen, session } from 'electron';

const run = promisify(execFile);

/** What the next screen capture records, chosen in the recorder before it starts. */
let chosen: { id: string; name: string; sound: boolean } | null = null;
/** The names of the screens and windows last listed, as the capture needs one with the id. */
const names = new Map<string, string>();
const files = new Map<number, { fd: number; path: string; final: string }>();
let nextFile = 1;
let controls: BrowserWindow | null = null;

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (now = new Date()) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;

/** A Recordings folder beside the clips being edited, or in Videos if there are none. */
function recordingsDir(near: string | null): string {
  const dirs = [near ? join(dirname(near), 'Recordings') : null, join(app.getPath('videos'), 'GPS Dials')].filter((d): d is string => d != null);
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      // Not allowed there: try the next place.
    }
  }
  throw new Error('Nowhere to save the recording.');
}

/** The Stop button and timer, a small window on top of everything that screen captures leave out. */
function showControls(main: BrowserWindow): void {
  controls?.destroy();
  const { workArea } = screen.getPrimaryDisplay();
  const width = 210;
  const height = 46;
  controls = new BrowserWindow({
    width, height, x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + 12,
    frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: true, show: false, transparent: false,
    backgroundColor: '#1d2230', title: 'Recording',
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // Kept out of screen captures, so recording the whole screen doesn't record the button.
  controls.setContentProtection(true);
  controls.setAlwaysOnTop(true, 'screen-saver');
  const page = `<!doctype html><meta charset="utf-8"><title>Recording</title><style>
    html,body{margin:0;height:100%;background:#1d2230;color:#fff;font:600 14px system-ui,sans-serif;-webkit-app-region:drag;user-select:none}
    body{display:flex;align-items:center;gap:10px;padding:0 10px;box-sizing:border-box;border:1px solid #c0303f;border-radius:6px}
    .dot{width:10px;height:10px;border-radius:50%;background:#ff4d5e;animation:p 1.2s infinite}@keyframes p{50%{opacity:.3}}
    #t{font-variant-numeric:tabular-nums;flex:1}
    button{-webkit-app-region:no-drag;background:#c0303f;color:#fff;border:0;border-radius:4px;padding:6px 12px;font:600 13px system-ui,sans-serif;cursor:pointer}
  </style><span class="dot"></span><span id="t">0:00</span><button id="s" title="Stop recording">&#9632; Stop</button>
  <script>const t0=Date.now();setInterval(()=>{const s=Math.floor((Date.now()-t0)/1000);document.getElementById('t').textContent=(s>=3600?Math.floor(s/3600)+':'+String(Math.floor(s/60)%60).padStart(2,'0'):Math.floor(s/60))+':'+String(s%60).padStart(2,'0')},250);
  document.getElementById('s').onclick=()=>window.close();</script>`;
  controls.once('ready-to-show', () => controls?.showInactive());
  // Closing it, with its button, stops the recording.
  controls.on('closed', () => {
    controls = null;
    if (!main.isDestroyed()) main.webContents.send('recorder-stop');
  });
  void controls.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
}

export function registerRecording(mainWindow: () => BrowserWindow): void {
  // A screen capture asked for by the page records what was chosen in the recorder, with the
  // computer's own sound if asked, which Windows can give.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    if (!chosen) {
      callback({});
      return;
    }
    // Straight from what was listed, as listing every window again holds up the start by seconds.
    const video = { id: chosen.id, name: chosen.name };
    callback(chosen.sound && process.platform === 'win32' ? { video, audio: 'loopback' } : { video });
  });

  ipcMain.handle('screen-sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
    const own = new Set(BrowserWindow.getAllWindows().map(w => w.getMediaSourceId()));
    for (const source of sources) names.set(source.id, source.name);
    return sources
      .filter(s => !own.has(s.id) && s.name !== 'Recording')
      .map(s => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen:'), thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() }));
  });
  ipcMain.handle('choose-capture', (_event, id: string, sound: boolean) => {
    chosen = { id, name: names.get(id) ?? '', sound };
    return process.platform === 'win32';
  });

  // Each recording is written to disk as it's made, so an hour of it never sits in memory.
  ipcMain.handle('recording-open', (_event, kind: 'Screen' | 'Webcam', extension: 'webm' | 'mp4', near: string | null, at: string | null) => {
    const dir = recordingsDir(near);
    const name = `${kind} ${at ?? stamp()}`;
    const path = join(dir, `${name}.recording.${extension}`);
    const id = nextFile++;
    files.set(id, { fd: openSync(path, 'w'), path, final: join(dir, `${name}.mp4`) });
    return id;
  });
  ipcMain.handle('recording-write', (_event, id: number, chunk: ArrayBuffer) => {
    const file = files.get(id);
    if (file) writeSync(file.fd, Buffer.from(chunk));
  });
  // Finished, the recording is copied into an ordinary MP4 that any player or editor can seek in.
  ipcMain.handle('recording-close', async (_event, id: number, keep: boolean) => {
    const file = files.get(id);
    if (!file) return null;
    files.delete(id);
    closeSync(file.fd);
    if (!keep || statSync(file.path).size === 0) {
      rmSync(file.path, { force: true });
      return null;
    }
    try {
      await run('ffmpeg', ['-v', 'error', '-y', '-fflags', '+genpts', '-i', file.path, '-map', '0', '-c', 'copy', '-movflags', '+faststart', file.final], { windowsHide: true });
      rmSync(file.path, { force: true });
      return file.final;
    } catch {
      // Opus or VP8 that won't go in an MP4 as it is: made into H.264 and AAC instead.
      await run('ffmpeg', ['-v', 'error', '-y', '-i', file.path, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', file.final], { windowsHide: true });
      rmSync(file.path, { force: true });
      return file.final;
    }
  });

  ipcMain.handle('recording-started', () => {
    const main = mainWindow();
    showControls(main);
    main.minimize();
  });
  ipcMain.handle('recording-stopped', () => {
    chosen = null;
    if (controls) {
      controls.removeAllListeners('closed');
      controls.destroy();
      controls = null;
    }
    const main = mainWindow();
    if (main.isMinimized()) main.restore();
    main.focus();
  });
}
