import { execFile, execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { BrowserWindow, app, dialog, ipcMain, protocol, safeStorage, session, shell, utilityProcess } from 'electron';
import { COMBINED_EXTENSION, writeCombined } from '../activity/combined.ts';
import { toColumns } from '../activity/columns.ts';
import { activityKind, readActivity } from '../activity/index.ts';
import { djiNeo } from '../devices/dji-neo.ts';
import { clipClockTime } from '../sync/engine.ts';
import { displayRotation, isUpsideDown } from '../sync/orientation.ts';
import {
  altitudeProfiles, checkAgainstTerrain, combineSources, compareSources, summarise, terrainAscent, terrainSamples, type Choices, type Source,
} from '../compare/compare.ts';
import { TERRAIN_CREDIT, fetchTerrain } from '../compare/terrain.ts';
import type { Template } from '../overlay/template.ts';
import { emptyFolder, folderSize, removeSyncNotes } from './cache.ts';
import { clipStrip, waveform } from './strips.ts';
import { deleteTitleStyle, readTitleStyles, saveTitleStyle } from './title-styles.ts';
import type { TitleStyle } from '../edit/titles.ts';
import { scanFolder, tracksNear } from './folder.ts';
import { deleteLayout, importLayout, listLayouts, loadLayout, loadWorkingCopy, saveLayout, saveWorkingCopy } from './layouts.ts';
import { bestVideoEncoder } from '../overlay/encoders.ts';
import type { VideoCodec, VideoSettings } from '../overlay/video-settings.ts';
import type { ClipFacts } from '../overlay/advice.ts';
import { cancelOverlays, exportVideo, planVideo, renderBatch, type OverlayBatch, type VideoBatch, type VideoItem } from './overlay-queue.ts';
import { PROJECT_EXTENSION, addRecent, missingFiles, parseProject } from './project.ts';
import { ensureProxy } from './proxy.ts';
import { registerRecording } from './recording.ts';
import { downloadTrack, previewHost, searchLibrary, servePreview, setUserAgent } from './music-library.ts';
import type { LibrarySearch } from '../edit/music-library.ts';
import { MODELS, downloadModel, listen, models, resultsDir, speechSupported, type SpeechProgress } from './speech.ts';

const MEDIA_SCHEME = 'gpsdials-media';
const TILE_HOST = 'tile.openstreetmap.org';
const TERRAIN_SPACING_M = 200;
const PROJECT_URL = 'https://github.com/dirk1978/gps-dials';

// Everything spawned from here, including the worker processes, finds these through the environment.
process.env.GPS_DIALS_FONT_DIR = join(__dirname, 'fonts');
if (app.isPackaged) process.env.PATH = `${join(process.resourcesPath, 'bin')}${delimiter}${process.env.PATH}`;

protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { stream: true, supportFetchAPI: true, standard: true, secure: true } }]);

let window: BrowserWindow;
const proxies = new Map<string, string>();
const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus'];
const MEDIA_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
};
/** Whether the open project has changes that aren't saved. */
let dirty = false;

/** Ends the auto-sync in progress, leaving whatever was synced before it. */
let stopSync: (() => void) | null = null;

const UNSAVED_CHOICES = ['save', 'discard', 'cancel'] as const;
const UNSAVED_PROMPT = {
  type: 'question' as const,
  message: 'Save changes to this project?',
  detail: 'Your sync, corrections and layout will be lost if you don\'t save them.',
  buttons: ['Save', 'Don\'t save', 'Cancel'],
  defaultId: 0,
  cancelId: 2,
};

async function serveProxy(request: Request): Promise<Response> {
  const host = new URL(request.url).hostname;
  // A preview from the music library, streamed from where the track lives.
  const preview = await servePreview(host, request).catch(() => new Response('Not available', { status: 502 }));
  if (preview) return preview;
  const path = proxies.get(host);
  if (!path) return new Response('Not found', { status: 404 });
  const size = statSync(path).size;
  const range = request.headers.get('range')?.match(/bytes=(\d+)-(\d*)/);
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  const headers = new Headers({
    'Content-Type': MEDIA_TYPES[extname(path).toLowerCase()] ?? 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
  });
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream;
  return new Response(body, { status: range ? 206 : 200, headers });
}

function probe(clip: string): { duration: number; fps: number } {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate:format=duration', '-of', 'json', clip], { windowsHide: true }).toString();
  const info = JSON.parse(out);
  const [num, den] = info.streams[0].r_frame_rate.split('/').map(Number);
  return { duration: Number(info.format.duration), fps: num / (den || 1) };
}

const sidecarPath = (clip: string) => `${clip}.gpsdials.json`;

/** The track recorded along with a clip: subtitles beside it under the same name, or GPS inside it. */
function ownTrackFor(clip: string): string | null {
  const stem = clip.slice(0, -extname(clip).length);
  return [`${stem}.SRT`, `${stem}.srt`].find(path => existsSync(path)) ?? null;
}
const tokenPath = () => join(app.getPath('userData'), 'mapbox-token.bin');

function readMapToken(): string {
  if (!existsSync(tokenPath()) || !safeStorage.isEncryptionAvailable()) return '';
  return safeStorage.decryptString(readFileSync(tokenPath()));
}

function saveMapToken(token: string): void {
  if (!token) {
    rmSync(tokenPath(), { force: true });
    return;
  }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This PC can\'t store the token securely, so it wasn\'t saved.');
  writeFileSync(tokenPath(), safeStorage.encryptString(token));
}

function registerIpc(): void {
  ipcMain.handle('get-map-token', readMapToken);
  ipcMain.handle('set-map-token', (_event, token: string) => saveMapToken(token.trim()));

  // Each kind of file opens where the last one of that kind was picked, so picking several in turn doesn't mean finding the folder each time.
  const pickFiles = async (kind: 'clip' | 'track' | 'audio', many: boolean) => {
    const filters = kind === 'clip'
      ? [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'avi', 'insv'] }]
      : kind === 'audio'
        ? [{ name: 'Music', extensions: AUDIO_EXTENSIONS }]
        : [{ name: 'Track', extensions: ['fit', 'gpx', 'srt'] }];
    const last = readFolders()[kind];
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      properties: many ? ['openFile', 'multiSelections'] : ['openFile'], filters,
      ...(last && existsSync(last) ? { defaultPath: last } : {}),
    });
    if (canceled || filePaths.length === 0) return [];
    rememberFolder(kind, dirname(filePaths[0]));
    return filePaths;
  };
  ipcMain.handle('pick-file', async (_event, kind: 'clip' | 'track' | 'audio') => (await pickFiles(kind, false))[0] ?? null);
  ipcMain.handle('pick-files', (_event, kind: 'clip' | 'track' | 'audio') => pickFiles(kind, true));

  // Music for the Edit tab, played straight from the file. Only sound files are served this way.
  ipcMain.handle('load-audio', (_event, path: string) => {
    if (!AUDIO_EXTENSIONS.includes(extname(path).slice(1).toLowerCase())) throw new Error('That isn\'t a music file GPS Dials can use.');
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], { windowsHide: true }).toString();
    const duration = Number(out);
    if (!(duration > 0)) throw new Error('That music file has no sound GPS Dials can read.');
    const id = `a${proxies.size}`;
    proxies.set(id, path);
    return { path, name: basename(path, extname(path)), duration, url: `${MEDIA_SCHEME}://${id}/audio${extname(path).toLowerCase()}` };
  });

  // What the clips list needs to know of a video added by hand, without making its preview yet.
  ipcMain.handle('clip-info', (_event, path: string) => {
    const { duration } = probe(path);
    if (!(duration > 0)) throw new Error(`${basename(path)} has no video GPS Dials can read.`);
    return { path, name: basename(path), duration, clockTime: clipClockTime(path) };
  });

  ipcMain.handle('load-track', (_event, path: string) => {
    const points = readActivity(path);
    if (points.length < 2) throw new Error('That file has no usable GPS track.');
    return { path, name: basename(path), columns: toColumns(points), kind: activityKind(path) };
  });

  ipcMain.handle('load-clip', async (event, clip: string) => {
    const { duration, fps } = probe(clip);
    const started = Date.now();
    const proxy = await ensureProxy(clip, join(app.getPath('userData'), 'proxies'), duration, fraction => {
      event.sender.send('proxy-progress', fraction, clip);
    });
    const id = `p${proxies.size}`;
    proxies.set(id, proxy.path);
    const saved = existsSync(sidecarPath(clip)) ? JSON.parse(readFileSync(sidecarPath(clip), 'utf8')) : null;
    return {
      path: clip,
      name: basename(clip),
      url: `${MEDIA_SCHEME}://${id}/clip.mp4`,
      duration,
      fps,
      ownTrack: ownTrackFor(clip),
      fileRotation: displayRotation(clip),
      upsideDown: await isUpsideDown(clip),
      clockTime: clipClockTime(clip),
      proxyMethod: proxy.method,
      proxySeconds: (Date.now() - started) / 1000,
      saved,
    };
  });

  const readSources = (items: { path: string; name: string }[]): Source[] => items.map(i => ({ name: i.name, points: readActivity(i.path) }));

  ipcMain.handle('compare-sources', (_event, items: { path: string; name: string }[]) => {
    const sources = readSources(items);
    const pairs = sources.slice(1).map(s => compareSources(sources[0], s));
    const lags = [0, ...pairs.map(p => p.clockOffset)];
    return { summaries: sources.map(summarise), pairs, profile: altitudeProfiles(sources, lags) };
  });

  // Sends coordinates to an outside service, so this only ever runs from its own button.
  ipcMain.handle('check-terrain', async (_event, items: { path: string; name: string }[]) => {
    const sources = readSources(items);
    const lags = [0, ...sources.slice(1).map(s => compareSources(sources[0], s).clockOffset)];
    const terrain = await fetchTerrain(terrainSamples(sources[0], TERRAIN_SPACING_M));
    return {
      credit: TERRAIN_CREDIT,
      points: terrain.length,
      terrainAscent: terrainAscent(terrain),
      checks: sources.map((s, i) => checkAgainstTerrain(s, terrain, lags[i])),
      profile: terrain.map(p => ({ t: p.t, elevation: p.elevation })),
    };
  });

  ipcMain.handle('combine-sources', (_event, items: { path: string; name: string }[], choices: Choices, name: string) => {
    const sources = readSources(items);
    const lags = [0, ...sources.slice(1).map(s => compareSources(sources[0], s).clockOffset)];
    const points = combineSources(sources, lags, choices);
    const dir = join(app.getPath('userData'), 'combined');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${sources[0].points[0].t}-${name.replace(/[^\p{L}\p{N} _-]/gu, '')}${COMBINED_EXTENSION}`);
    writeCombined(path, points);
    return { path, points: points.length, start: points[0].t, end: points.at(-1)!.t };
  });

  const layoutsDir = () => join(app.getPath('userData'), 'layouts');
  ipcMain.handle('list-layouts', () => listLayouts(layoutsDir()));
  ipcMain.handle('load-layout', (_event, name: string) => loadLayout(layoutsDir(), name));
  ipcMain.handle('save-layout', (_event, name: string, template: Template) => saveLayout(layoutsDir(), name, template));
  ipcMain.handle('delete-layout', (_event, name: string) => deleteLayout(layoutsDir(), name));
  ipcMain.handle('load-working-copy', () => loadWorkingCopy(layoutsDir()));
  ipcMain.handle('save-working-copy', (_event, template: Template) => saveWorkingCopy(layoutsDir(), template));
  ipcMain.handle('import-layout', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: [{ name: 'GPS Dials layout', extensions: ['json'] }],
    });
    return canceled ? null : importLayout(filePaths[0]);
  });
  ipcMain.handle('import-layout-path', (_event, path: string) => importLayout(path));
  ipcMain.handle('export-layout', async (_event, template: Template) => {
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: `${template.name}.layout.json`,
      filters: [{ name: 'gps-dials layout', extensions: ['json'] }],
    });
    if (canceled || !filePath) return null;
    writeFileSync(filePath, JSON.stringify(template, null, 2));
    return filePath;
  });

  ipcMain.handle('export-overlays', (event, batch: OverlayBatch) => (
    renderBatch(join(__dirname, 'overlay-worker.cjs'), { ...batch, mapToken: readMapToken() }, progress => event.sender.send('overlay-progress', progress))
  ));
  ipcMain.handle('cancel-overlays', () => cancelOverlays());

  ipcMain.handle('video-codecs', () => (['h264', 'hevc', 'av1'] as VideoCodec[]).flatMap(codec => {
    const encoder = bestVideoEncoder(codec);
    return encoder ? [{ codec, label: `${{ h264: 'H.264', hevc: 'H.265 (HEVC)', av1: 'AV1' }[codec]} on ${encoder.name}` }] : [];
  }));
  ipcMain.handle('video-plan', (_event, item: VideoItem, settings: VideoSettings) => planVideo(item, settings));
  // What each clip is, for the export's advice. Each clip is only read once.
  const facts = new Map<string, Omit<ClipFacts, 'seconds'>>();
  ipcMain.handle('clip-facts', (_event, clip: string) => {
    if (!facts.has(clip)) {
      const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,bit_rate:stream_side_data=rotation:format=bit_rate', '-of', 'json', clip], { windowsHide: true }).toString();
      const info = JSON.parse(out);
      const stream = info.streams[0];
      const [top, bottom] = String(stream.r_frame_rate).split('/').map(Number);
      const sideways = Number(stream.side_data_list?.find((d: { rotation?: number }) => d.rotation != null)?.rotation ?? 0) % 180 !== 0;
      facts.set(clip, {
        width: sideways ? stream.height : stream.width,
        height: sideways ? stream.width : stream.height,
        fps: top / (bottom || 1),
        codec: stream.codec_name,
        kbps: (Number(stream.bit_rate) || Number(info.format.bit_rate) || 0) / 1000,
      });
    }
    return facts.get(clip);
  });
  ipcMain.handle('pick-video-save', async (_event, name: string) => {
    const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: name, filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
    return canceled || !filePath ? null : filePath;
  });
  ipcMain.handle('export-video', (event, batch: VideoBatch) => (
    exportVideo(join(__dirname, 'overlay-worker.cjs'), { ...batch, mapToken: readMapToken() }, progress => event.sender.send('overlay-progress', progress))
  ));

  const previewsDir = () => join(app.getPath('userData'), 'proxies');
  const mapsDir = () => process.env.GPS_DIALS_TILE_CACHE!;
  // What the clips say counts with the previews: both are made from the clips and made again when needed.
  const speechDir = () => resultsDir(app.getPath('userData'));
  ipcMain.handle('cache-sizes', () => ({ previews: folderSize(previewsDir()) + folderSize(speechDir()), maps: folderSize(mapsDir()) }));
  ipcMain.handle('clear-cache', async (_event, what: { previews: boolean; maps: boolean; clips: string[] }) => {
    const previews = what.previews ? emptyFolder(previewsDir()) : { freed: 0, left: 0 };
    if (what.previews) {
      const speech = emptyFolder(speechDir());
      previews.freed += speech.freed;
      previews.left += speech.left;
    }
    const maps = what.maps ? emptyFolder(mapsDir()) : { freed: 0, left: 0 };
    if (what.previews) proxies.clear();
    // Maps shown on the Sync tab are held by the browser side, not in the folder.
    if (what.maps) await session.defaultSession.clearCache();
    return { freed: previews.freed + maps.freed, left: previews.left + maps.left, notes: removeSyncNotes(what.clips) };
  });

  // A voiceover is kept in a voiceovers folder beside the clips it was recorded over, as AAC so any editor can open it.
  ipcMain.handle('save-recording', async (_event, audio: ArrayBuffer, near: string | null) => {
    const now = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
    const dirs = [near ? join(dirname(near), 'voiceovers') : null, join(app.getPath('userData'), 'voiceovers')].filter((d): d is string => d != null);
    for (const dir of dirs) {
      try {
        mkdirSync(dir, { recursive: true });
        const raw = join(dir, `Voiceover ${stamp}.webm`);
        const out = join(dir, `Voiceover ${stamp}.m4a`);
        writeFileSync(raw, Buffer.from(audio));
        try {
          await promisify(execFile)('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-c:a', 'aac', '-b:a', '192k', out], { windowsHide: true });
        } finally {
          rmSync(raw, { force: true });
        }
        return out;
      } catch (error) {
        if (dir === dirs.at(-1)) throw error;
      }
    }
    throw new Error('Nowhere to save the voiceover.');
  });

  // Frames along each clip and the shape of each sound, for the Edit tab's timeline.
  ipcMain.handle('clip-strip', async (_event, clip: string, rotation: number) => {
    const { duration } = probe(clip);
    const proxy = await ensureProxy(clip, join(app.getPath('userData'), 'proxies'), duration, () => {});
    return clipStrip(proxy.path, duration, rotation, join(app.getPath('userData'), 'strips'));
  });
  ipcMain.handle('waveform', (_event, path: string) => waveform(path));

  // Speech in the clips, for subtitles and for dipping the music while people talk.
  let stopSpeech: AbortController | null = null;
  ipcMain.handle('speech-models', async () => ({ supported: await speechSupported(), models: models(app.getPath('userData')) }));
  ipcMain.handle('find-speech', async (event, clips: string[], options: { model: string; language: string }) => {
    const model = MODELS.find(m => m.id === options.model) ?? MODELS[1];
    const language = /^(auto|[a-z]{2})$/.test(options.language) ? options.language : 'en';
    const root = app.getPath('userData');
    stopSpeech?.abort();
    const stop = new AbortController();
    stopSpeech = stop;
    const report = (progress: SpeechProgress) => event.sender.send('speech-progress', progress);
    try {
      if (!models(root).find(m => m.id === model.id)?.have) await downloadModel(root, model, fraction => report({ stage: 'download', fraction }), stop.signal);
      const found: Record<string, { from: number; to: number; text: string }[]> = {};
      for (const [k, clip] of clips.entries()) {
        found[clip] = await listen(root, clip, probe(clip).duration, model, language, fraction => report({ stage: 'listen', clip: k, count: clips.length, fraction }), stop.signal);
      }
      return found;
    } finally {
      if (stopSpeech === stop) stopSpeech = null;
    }
  });
  ipcMain.handle('cancel-speech', () => stopSpeech?.abort());

  // Free music to browse, from Openverse.
  setUserAgent(`gps-dials/${app.getVersion()} (+${PROJECT_URL})`);
  ipcMain.handle('library-search', (_event, search: LibrarySearch) => searchLibrary(search));
  ipcMain.handle('library-preview', (_event, id: string) => {
    const host = previewHost(id);
    return host ? `${MEDIA_SCHEME}://${host}/preview` : null;
  });
  // Kept in a music folder beside the clips, like voiceovers, so the project and its music stay together.
  ipcMain.handle('library-download', (_event, id: string, near: string | null) => (
    downloadTrack(id, [near ? join(dirname(near), 'music') : null, join(app.getPath('userData'), 'music')].filter((d): d is string => d != null))
  ));
  ipcMain.handle('save-credits', (_event, video: string, text: string) => {
    if (!/\.mp4$/i.test(video) || !existsSync(video)) return null;
    const path = `${video.slice(0, -4)} credits.txt`;
    writeFileSync(path, text);
    return path;
  });

  const titleStylesFile = () => join(app.getPath('userData'), 'title-styles.json');
  ipcMain.handle('title-styles', () => readTitleStyles(titleStylesFile()));
  ipcMain.handle('save-title-style', (_event, style: TitleStyle) => saveTitleStyle(titleStylesFile(), style));
  ipcMain.handle('delete-title-style', (_event, name: string) => deleteTitleStyle(titleStylesFile(), name));

  ipcMain.handle('pick-folder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    return canceled ? null : filePaths[0];
  });

  ipcMain.handle('scan-folder', (_event, dir: string) => scanFolder(dir));
  ipcMain.handle('tracks-near', (_event, clip: string, clockTime: number) => tracksNear(clip, clockTime));

  ipcMain.handle('auto-sync', (event, job: { clip?: string; clips?: string[]; upsideDown?: boolean; trackPath: string }) => new Promise((resolve, reject) => {
    const worker = utilityProcess.fork(join(__dirname, 'sync-worker.cjs'), [], { serviceName: 'gps-dials sync' });
    worker.on('message', message => {
      if (message.progress) event.sender.send('sync-progress', message.done, message.total);
      else if (message.ok) resolve(message.result);
      else reject(new Error(message.error));
    });
    worker.once('exit', code => {
      stopSync = null;
      if (code !== 0) reject(new Error(`Sync stopped unexpectedly (${code}).`));
    });
    stopSync = () => {
      resolve(null);
      worker.kill();
    };
    worker.postMessage(job);
  }));
  ipcMain.handle('cancel-sync', () => stopSync?.());

  // A clip with nothing to read simply goes without, so this never rejects.
  ipcMain.handle('read-sensors', (_event, clip: string) => new Promise(resolve => {
    const worker = utilityProcess.fork(join(__dirname, 'sync-worker.cjs'), [], { serviceName: 'gps-dials sensors' });
    worker.on('message', message => resolve(message.ok ? message.result : null));
    worker.once('exit', () => resolve(null));
    worker.postMessage({ sensors: clip });
  }));

  ipcMain.handle('project-pick-save', async (_event, name: string) => {
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      defaultPath: `${name}.${PROJECT_EXTENSION}`,
      filters: [{ name: 'GPS Dials project', extensions: [PROJECT_EXTENSION] }],
    });
    return canceled ? null : filePath ?? null;
  });

  ipcMain.handle('project-pick-open', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: [{ name: 'GPS Dials project', extensions: [PROJECT_EXTENSION] }],
    });
    return canceled ? null : filePaths[0];
  });

  ipcMain.handle('project-write', (_event, path: string, project: unknown) => {
    // Written alongside first, so a crash partway can't damage the saved project.
    const partial = `${path}.saving`;
    writeFileSync(partial, JSON.stringify(project));
    renameSync(partial, path);
    rememberProject(path);
  });

  ipcMain.handle('project-read', (_event, path: string) => {
    const project = parseProject(JSON.parse(readFileSync(path, 'utf8')));
    rememberProject(path);
    return { project, missing: missingFiles(project, existsSync) };
  });

  ipcMain.handle('project-recent', () => readRecent().filter(path => existsSync(path)));

  ipcMain.handle('confirm-discard', async () => {
    const { response } = await dialog.showMessageBox(window, UNSAVED_PROMPT);
    return UNSAVED_CHOICES[response];
  });

  ipcMain.handle('set-dirty', (_event, value: boolean) => {
    dirty = value;
  });

  ipcMain.handle('close-window', () => {
    dirty = false;
    window.close();
  });
}

const recentPath = () => join(app.getPath('userData'), 'recent-projects.json');

function readRecent(): string[] {
  try {
    return JSON.parse(readFileSync(recentPath(), 'utf8'));
  } catch {
    return [];
  }
}

const foldersPath = () => join(app.getPath('userData'), 'last-folders.json');

/** The folder each kind of file was last picked from. */
function readFolders(): Record<string, string> {
  try {
    const saved = JSON.parse(readFileSync(foldersPath(), 'utf8'));
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

function rememberFolder(kind: string, folder: string): void {
  try {
    writeFileSync(foldersPath(), JSON.stringify({ ...readFolders(), [kind]: folder }));
  } catch {
    // Only a convenience: the next pick starts in the usual place.
  }
}

function rememberProject(path: string): void {
  writeFileSync(recentPath(), JSON.stringify(addRecent(readRecent(), path)));
}

app.whenReady().then(async () => {
  process.env.GPS_DIALS_TILE_CACHE = join(app.getPath('userData'), 'map-tiles');
  process.env.GPS_DIALS_VERSION = app.getVersion();
  protocol.handle(MEDIA_SCHEME, serveProxy);

  // OpenStreetMap's tile policy asks apps to identify themselves.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`https://${TILE_HOST}/*`] }, (details, callback) => {
    details.requestHeaders['Referer'] = PROJECT_URL;
    details.requestHeaders['User-Agent'] = `gps-dials/${app.getVersion()} (+${PROJECT_URL})`;
    callback({ requestHeaders: details.requestHeaders });
  });

  registerIpc();
  registerRecording(() => window);
  window = new BrowserWindow({
    width: 1500,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#14171a',
    title: 'gps-dials',
    autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  window.on('close', event => {
    if (!dirty) return;
    event.preventDefault();
    void dialog.showMessageBox(window, UNSAVED_PROMPT).then(({ response }) => {
      const choice = UNSAVED_CHOICES[response];
      if (choice === 'save') window.webContents.send('save-then-close');
      if (choice === 'discard') {
        dirty = false;
        window.close();
      }
    });
  });

  // Links open in the person's own browser, and only ever to the sites the app links to.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://www.mapbox.com/') || url.startsWith('https://account.mapbox.com/')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  await window.loadFile(join(__dirname, 'index.html'));
});

app.on('window-all-closed', () => app.quit());
