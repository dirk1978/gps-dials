import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import { mixArgs } from '../edit/mix.ts';
import type { MusicItem } from '../edit/timeline.ts';
import type { VideoJob } from '../overlay/composite.ts';
import { bestVideoEncoder, encoderArgs } from '../overlay/encoders.ts';
import { clipGeometry } from '../overlay/export.ts';
import { FORMAT_EXTENSIONS, type OverlayFormat } from '../overlay/formats.ts';
import type { Template } from '../overlay/template.ts';
import { outputFps, outputKbps, outputSize, withinClips, type VideoSettings } from '../overlay/video-settings.ts';

/** Enough to use the CPU well without starving the rest of the machine. */
const PARALLEL = 3;
/** Decoding and encoding 4K at once is heavy, even on a GPU. */
const VIDEO_PARALLEL = 2;

export interface OverlayRequest {
  clip: string;
  clipStart: number;
  extraRotation: number;
}

export interface OverlayBatch {
  items: OverlayRequest[];
  trackPath: string;
  format: OverlayFormat;
  template: Template;
  mapToken?: string;
  /** Defaults to an `overlays` folder beside the first clip. */
  outDir?: string;
}

export interface BatchProgress {
  clip: string;
  state: 'running' | 'done' | 'failed';
  fraction: number;
  error?: string;
  /** Set for the steps after every part is made: joining them, then mixing in the music. */
  step?: { name: string; index: number; of: number };
}

export function overlayPath(clip: string, format: OverlayFormat, outDir?: string): string {
  const base = basename(clip, extname(clip));
  return join(outDir ?? join(dirname(clip), 'overlays'), `${base}_overlay${FORMAT_EXTENSIONS[format]}`);
}

let running: UtilityProcess[] = [];
let cancelled = false;
let stepping: ChildProcess | null = null;
let missingTiles = 0;

export function cancelOverlays(): void {
  cancelled = true;
  for (const worker of running) worker.postMessage('cancel');
  stepping?.kill();
}

function renderOne(workerPath: string, clip: string, job: object, report: (p: BatchProgress) => void): Promise<void> {
  return new Promise(resolve => {
    const worker = utilityProcess.fork(workerPath, [], { serviceName: 'gps-dials overlay' });
    running.push(worker);
    let settled = false;
    const finish = (state: 'done' | 'failed', error?: string) => {
      if (settled) return;
      settled = true;
      running = running.filter(w => w !== worker);
      report({ clip, state, fraction: state === 'done' ? 1 : 0, error });
      resolve();
    };
    worker.on('message', message => {
      if (message.progress != null) report({ clip, state: 'running', fraction: message.progress });
      else if (message.done) {
        missingTiles += message.missingTiles ?? 0;
        finish('done');
      }
      else if (message.failed) finish('failed', message.failed);
    });
    worker.once('exit', () => finish('failed', 'Stopped unexpectedly'));
    worker.postMessage(job);
  });
}

export async function renderBatch(workerPath: string, batch: OverlayBatch, report: (p: BatchProgress) => void): Promise<{ done: number; failed: number; cancelled: boolean; outDir: string; missingTiles: number }> {
  cancelled = false;
  missingTiles = 0;
  const queue = [...batch.items];
  let done = 0;
  let failed = 0;
  const count = (p: BatchProgress) => {
    if (p.state === 'done') done++;
    if (p.state === 'failed' && !cancelled) failed++;
    report(p);
  };
  const lane = async () => {
    while (queue.length > 0 && !cancelled) {
      const item = queue.shift()!;
      await renderOne(workerPath, item.clip, {
        clip: item.clip,
        clipStart: item.clipStart,
        extraRotation: item.extraRotation,
        trackPath: batch.trackPath,
        format: batch.format,
        template: batch.template,
        mapToken: batch.mapToken ?? '',
        outPath: overlayPath(item.clip, batch.format, batch.outDir),
      }, count);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, lane));
  return { done, failed, cancelled, missingTiles, outDir: dirname(overlayPath(batch.items[0].clip, batch.format, batch.outDir)) };
}

export interface VideoItem {
  /** Titles over this stretch, from the Edit tab. */
  titles?: VideoJob['titles'];
  blurs?: VideoJob['blurs'];
  /** Picture in picture over this stretch, from the Edit tab. */
  insets?: VideoJob['insets'];
  captions?: VideoJob['captions'];
  captionStyle?: VideoJob['captionStyle'];
  /** Makes this stretch a transition from the end of another piece. */
  transition?: VideoJob['transition'];
  clip: string;
  clipStart: number | null;
  from: number;
  to: number;
  manualRotation: number;
  autoRotate: boolean;
  /** Black, with no clip: the end of an edit where music plays on after the last clip. */
  black?: boolean;
}

export interface VideoBatch {
  items: VideoItem[];
  trackPath: string | null;
  template: Template;
  settings: VideoSettings;
  /** The finished file, or the folder for one file per clip. */
  outPath: string;
  mapToken?: string;
  /** From the Edit tab: music laid under the joined video, and how loud the clips' own sound is. */
  music?: MusicItem[];
  voice?: MusicItem[];
  duck?: number;
  /** Where people in the clips talk, for the music to dip under. */
  speech?: { start: number; end: number }[];
  clipVolume?: number;
}

function sourceKbps(clip: string): number {
  const bits = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=bit_rate', '-of', 'csv=p=0', clip], { windowsHide: true }).toString();
  return Number(bits) / 1000 || 20000;
}

/** What an export will produce. The first clip sets the size and rate, as joined clips must match. */
export function planVideo(item: VideoItem, settings: VideoSettings) {
  const encoder = bestVideoEncoder(settings.codec);
  if (!encoder) throw new Error('This PC can\'t write that video format. Choose another.');
  const source = clipGeometry(item.clip, item.manualRotation);
  const size = outputSize(source, settings);
  const kbps = outputKbps(sourceKbps(item.clip), source, size, settings);
  return { ...size, fps: outputFps(source.fps, settings), kbps, encoder: encoder.name, encoderArgs: encoderArgs(encoder, kbps) };
}

/** Joining and mixing copy gigabytes at 4K, so they run without holding up the window. */
const ffmpeg = (args: string[]) => promisify(execFile)('ffmpeg', args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });

/**
 * ffmpeg for a step that takes a while, telling how far through `length` seconds of video it is.
 * Cancelling stops it.
 */
function ffmpegWithProgress(args: string[], length: number, progress: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-progress', 'pipe:1', '-nostats', ...args], { windowsHide: true });
    stepping = child;
    let errors = '';
    let pending = '';
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.stdout.on('data', chunk => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        // out_time_us, or out_time_ms in older builds, which also counts microseconds.
        const match = /^out_time_[mu]s=(\d+)/.exec(line.trim());
        if (match && length > 0) progress(Math.min(1, Number(match[1]) / 1e6 / length));
      }
    });
    child.on('error', reject);
    child.on('close', code => {
      if (stepping === child) stepping = null;
      if (code === 0) resolve();
      else reject(new Error(cancelled ? 'Cancelled' : errors.trim() || `ffmpeg stopped with code ${code}`));
    });
  });
}

async function joinParts(parts: string[], outPath: string, length: number, progress: (fraction: number) => void): Promise<void> {
  const list = `${outPath}.parts.txt`;
  writeFileSync(list, parts.map(p => `file '${p.replaceAll("'", "'\\''")}'`).join('\n'));
  try {
    await ffmpegWithProgress(['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', outPath], length, progress);
  } finally {
    rmSync(list, { force: true });
  }
}

/** One finished video from every clip's kept stretch, or one for each. */
export async function exportVideo(workerPath: string, asked: VideoBatch, report: (p: BatchProgress) => void): Promise<{ done: number; failed: number; cancelled: boolean; missingTiles: number; outPath: string }> {
  // Black is made as a silent clip of its own, so it goes through the same steps as the rest and joins
  // on cleanly. It only means anything in a joined video.
  const partsDir = `${asked.outPath}.parts`;
  const blackItems = asked.settings.join ? asked.items.filter(i => i.black) : [];
  if (blackItems.length) mkdirSync(partsDir, { recursive: true });
  const blacks = new Map<VideoItem, string>();
  for (const [n, item] of blackItems.entries()) {
    const path = join(partsDir, `black${n}.mp4`);
    await ffmpeg(['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30', '-t', String(item.to - item.from), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path]);
    blacks.set(item, path);
  }
  const items = asked.items.flatMap(i => (i.black ? (blacks.has(i) ? [{ ...i, clip: blacks.get(i)! }] : []) : [i]));
  // A piece past the end of its clip would leave the sound running on after the picture.
  const batch = { ...asked, items: withinClips(items, clip => clipGeometry(clip).duration) };
  if (batch.items.length === 0) throw new Error('Nothing to export: every piece is past the end of its clip.');
  cancelled = false;
  missingTiles = 0;
  const plan = planVideo(batch.items[0], batch.settings);
  const mixing = batch.settings.join && batch.music != null && (batch.music.length > 0 || (batch.voice?.length ?? 0) > 0 || (batch.clipVolume ?? 1) < 1);
  const joined = batch.settings.join && (batch.items.length > 1 || mixing);
  const pathFor = (item: VideoItem, i: number) => {
    if (joined) return join(partsDir, `${String(i).padStart(4, '0')}.mp4`);
    if (batch.settings.join) return batch.outPath;
    return join(batch.outPath, `${basename(item.clip, extname(item.clip))}_export.mp4`);
  };
  const parts = batch.items.map(pathFor);
  const queue = batch.items.map((item, i) => ({ item, outPath: parts[i], key: `${item.clip}#${i}` }));
  let done = 0;
  let failed = 0;
  const count = (p: BatchProgress) => {
    if (p.state === 'done') done++;
    if (p.state === 'failed' && !cancelled) failed++;
    report(p);
  };
  const lane = async () => {
    while (queue.length > 0 && !cancelled) {
      const { item, outPath, key } = queue.shift()!;
      await renderOne(workerPath, key, {
        ...item,
        video: true,
        trackPath: batch.trackPath,
        template: batch.template,
        settings: batch.settings,
        size: { width: plan.width, height: plan.height },
        fps: plan.fps,
        encoderArgs: plan.encoderArgs,
        outPath,
        mapToken: batch.mapToken ?? '',
      }, count);
    }
  };
  mkdirSync(joined ? partsDir : dirname(parts[0]), { recursive: true });
  try {
    await Promise.all(Array.from({ length: VIDEO_PARALLEL }, lane));
    if (joined && !cancelled && failed === 0) {
      // Copying gigabytes at 4K takes minutes with nothing else to show, so each step says how far it is.
      const length = batch.items.reduce((sum, i) => sum + i.to - i.from, 0);
      const of = mixing ? 2 : 1;
      const step = (name: string, index: number) => (fraction: number) => report({ clip: '', state: 'running', fraction, step: { name, index, of } });
      if (!mixing) {
        try {
          await joinParts(parts, batch.outPath, length, step('Joining the parts', 1));
        } catch (error) {
          rmSync(batch.outPath, { force: true });
          if (!cancelled) throw error;
        }
      } else {
        // Joined first without the music, then the music is mixed in while the picture is copied as it is.
        const silent = join(partsDir, 'joined.mp4');
        const partial = `${batch.outPath}.part.mp4`;
        try {
          await joinParts(parts, silent, length, step('Joining the parts', 1));
          await ffmpegWithProgress(mixArgs({
            input: silent,
            hasAudio: batch.settings.audio,
            clipVolume: batch.clipVolume ?? 1,
            music: batch.music!,
            voice: batch.voice ?? [],
            duck: batch.duck ?? 0,
            speech: batch.speech ?? [],
            duration: length,
            output: partial,
          }), length, step('Adding the music', 2));
          renameSync(partial, batch.outPath);
        } catch (error) {
          if (!cancelled) throw error;
        } finally {
          rmSync(partial, { force: true });
        }
      }
    }
  } finally {
    if (joined || blacks.size) rmSync(partsDir, { recursive: true, force: true });
  }
  return { done, failed, cancelled, missingTiles, outPath: batch.outPath };
}
