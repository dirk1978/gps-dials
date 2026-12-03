import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Writable } from 'node:stream';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { drawTitle, titleBounds, type Picture, type TitleCtx, type TitleItem } from '../edit/titles.ts';
import type { TrackColumns } from '../sync/timeline.ts';
import { isUpsideDown } from '../sync/orientation.ts';
import { drawFrame, type Ctx } from './draw.ts';
import { DEFAULT_UPDATE_HZ, clipGeometry, overlayFrame, registerFonts } from './export.ts';
import type { Template } from './template.ts';
import { videoFilter, type Size, type VideoSettings } from './video-settings.ts';

const AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];

export interface VideoJob {
  clip: string;
  /** On the track's clock. Null for a clip that hasn't been synced, which gets no dials. */
  clipStart: number | null;
  from: number;
  to: number;
  manualRotation: number;
  autoRotate: boolean;
  track: TrackColumns | null;
  template: Template;
  settings: VideoSettings;
  size: Size;
  fps: string;
  encoderArgs: string[];
  outPath: string;
  mapToken?: string;
  /** Titles showing during this stretch: where each starts in it, how far into the title that is, and for how long. */
  titles?: { item: TitleItem; offset: number; into: number; length: number }[];
}

const framesPerSecond = (fps: string) => {
  const [top, bottom] = fps.split('/').map(Number);
  return top / (bottom || 1);
};

async function picture(dataUrl: string): Promise<Picture | null> {
  if (!dataUrl) return null;
  try {
    return await loadImage(Buffer.from(dataUrl.split(',')[1] ?? '', 'base64')) as unknown as Picture;
  } catch {
    return null;
  }
}

function hasAudio(clip: string): boolean {
  return execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', clip]).toString().trim() !== '';
}

/** Renders one stretch of one clip, with its dials drawn on, into a finished file. */
export async function renderVideo(job: VideoJob, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<{ missingTiles: number }> {
  const { clip, from, to, size, fps, settings } = job;
  const duration = to - from;
  const rotation = (job.manualRotation + (job.autoRotate && await isUpsideDown(clip) ? 180 : 0)) % 360;
  const withDials = settings.dials && job.track != null && job.clipStart != null;
  const prepared = withDials
    ? await overlayFrame({ clip, clipStart: job.clipStart!, track: job.track!, template: job.template, mapToken: job.mapToken }, size.width, size.height, clipGeometry(clip).duration)
    : null;

  // Each title is drawn only over the part of the frame it moves through, at the full frame rate, so its motion is smooth.
  const rate = framesPerSecond(fps);
  if (job.titles?.length) registerFonts();
  const measure = createCanvas(16, 16).getContext('2d') as unknown as TitleCtx;
  const titles = await Promise.all((job.titles ?? []).map(async part => {
    const logo = await picture(part.item.style.logo);
    return { ...part, logo, box: titleBounds(measure, part.item, size.width, size.height, logo) };
  }));

  const inputs = ['-hwaccel', 'auto', '-ss', String(from), '-t', String(duration), '-i', clip];
  let next = 1;
  if (prepared) {
    inputs.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${size.width}x${size.height}`, '-framerate', String(DEFAULT_UPDATE_HZ), '-i', '-');
    next++;
  }
  const titleInputs = titles.map((t, k) => {
    inputs.push('-itsoffset', String(t.offset), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${t.box.w}x${t.box.h}`, '-framerate', fps, '-i', `pipe:${3 + k}`);
    return next++;
  });
  // Joined clips must all match, so a silent clip still needs a sound track.
  const sound = settings.audio && hasAudio(clip);
  const silent = settings.audio && !sound;
  if (silent) inputs.push('-f', 'lavfi', '-t', String(duration), '-i', 'anullsrc=r=48000:cl=stereo');
  const audio = sound ? ['-map', '0:a:0', ...AUDIO_ARGS] : silent ? ['-map', `${next}:a`, ...AUDIO_ARGS] : ['-an'];
  let filter = videoFilter(size, fps, rotation, settings.cropX, settings.cropY, prepared != null);
  if (titles.length) {
    filter = filter.replace(/\[out\]$/, '[titled0]');
    titles.forEach((t, k) => {
      const into = `[titled${k}]`;
      const out = k === titles.length - 1 ? '[out]' : `[titled${k + 1}]`;
      filter += `;${into}[${titleInputs[k]}:v]overlay=${t.box.x}:${t.box.y}:eof_action=pass${out}`;
    });
  }

  mkdirSync(dirname(job.outPath), { recursive: true });
  const partial = `${job.outPath}.part.mp4`;
  const ffmpeg = spawn('ffmpeg', [
    '-v', 'error', '-y', '-nostats', '-progress', 'pipe:1', ...inputs,
    '-filter_complex', filter,
    '-map', '[out]', ...audio, ...job.encoderArgs, '-t', String(duration), '-movflags', '+faststart', partial,
  ], { stdio: [prepared ? 'pipe' : 'ignore', 'pipe', 'pipe', ...titles.map(() => 'pipe' as const)] });
  const titlePipes = titles.map((_, k) => ffmpeg.stdio[3 + k] as Writable);
  for (const pipe of titlePipes) pipe.on('error', () => {});
  let errors = '';
  ffmpeg.stderr!.on('data', d => { errors += d; });
  ffmpeg.stdout!.on('data', chunk => {
    const made = /out_time_us=(\d+)/.exec(String(chunk));
    if (made) onProgress(Math.min(1, Number(made[1]) / 1e6 / duration));
  });
  // ffmpeg stops reading once it has enough, which isn't an error here.
  ffmpeg.stdin?.on('error', () => {});
  const finished = new Promise<number>((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', code => resolve(code ?? 1));
  });
  const cancel = () => ffmpeg.kill();
  signal?.addEventListener('abort', cancel);

  /** Feeds frames to one of ffmpeg's inputs as fast as it takes them. Every input is fed at once, as ffmpeg reads them side by side. */
  const feed = async (pipe: Writable, frames: number, width: number, height: number, draw: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>, i: number) => void) => {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    for (let i = 0; i < frames && ffmpeg.exitCode == null; i++) {
      if (signal?.aborted) throw new Error('Cancelled');
      ctx.clearRect(0, 0, width, height);
      draw(ctx, i);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      if (!pipe.write(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))) {
        await Promise.race([once(pipe, 'drain'), finished]);
      }
    }
    pipe.end();
  };

  try {
    await Promise.all([
      prepared ? feed(ffmpeg.stdin!, Math.ceil(duration * DEFAULT_UPDATE_HZ), size.width, size.height, (ctx, i) => {
        drawFrame(ctx as unknown as Ctx, prepared.frame, job.clipStart! + from + i / DEFAULT_UPDATE_HZ);
      }) : null,
      ...titles.map((t, k) => feed(titlePipes[k], Math.ceil(t.length * rate), t.box.w, t.box.h, (ctx, i) => {
        ctx.save();
        ctx.translate(-t.box.x, -t.box.y);
        drawTitle(ctx as unknown as TitleCtx, t.item, size.width, size.height, t.into + i / rate, t.logo);
        ctx.restore();
      })),
    ]);
    const code = await finished;
    if (signal?.aborted) throw new Error('Cancelled');
    if (code !== 0) throw new Error(errors.trim() || `ffmpeg exited with ${code}`);
    try {
      renameSync(partial, job.outPath);
    } catch (error) {
      const failure = (error as NodeJS.ErrnoException).code;
      if (failure === 'EBUSY' || failure === 'EPERM') throw new Error(`${basename(job.outPath)} is open in another program. Close it there and export again.`);
      throw error;
    }
  } catch (error) {
    ffmpeg.kill();
    await finished.catch(() => {});
    rmSync(partial, { force: true });
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  return { missingTiles: prepared?.missing ?? 0 };
}
