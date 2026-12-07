import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Writable } from 'node:stream';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { TransitionKind } from '../edit/timeline.ts';
import { drawTitle, titleBounds, type Picture, type TitleCtx, type TitleItem } from '../edit/titles.ts';
import type { TrackColumns } from '../sync/timeline.ts';
import { isUpsideDown } from '../sync/orientation.ts';
import { drawFrame, type Ctx } from './draw.ts';
import { DEFAULT_UPDATE_HZ, clipGeometry, overlayFrame, registerFonts } from './export.ts';
import type { Template } from './template.ts';
import { framingFilter, pictureChain, type Size, type VideoSettings } from './video-settings.ts';
import { blurFilters, type BlurItem } from '../edit/blur.ts';
import { insetBox, insetFrame, traceInset, type InsetItem } from '../edit/insets.ts';
import { captionAt, captionBand, drawCaption, type Caption, type CaptionCtx, type CaptionStyle } from '../edit/captions.ts';

const AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
const SAME_SOUND = 'aresample=48000,aformat=channel_layouts=stereo';

/** A stretch of one clip, and how to show it. */
export interface Source {
  clip: string;
  /** On the track's clock. Null for a clip that hasn't been synced, which gets no dials. */
  clipStart: number | null;
  from: number;
  to: number;
  manualRotation: number;
  autoRotate: boolean;
  /** The piece's framing from the Edit tab, and where this stretch sits in the piece, for a slow zoom. */
  framing?: { start: { zoom: number; x: number; y: number }; end?: { zoom: number; x: number; y: number } };
  framingOffset?: number;
  framingLength?: number;
  /** ffmpeg audio filters for this stretch's sound, such as its volume line and fades, from the Edit tab. */
  sound?: string | null;
  /** ffmpeg video filters fading this stretch's picture, dials and all, from or to black. Titles stay on top. */
  fade?: string | null;
}

export interface VideoJob extends Source {
  track: TrackColumns | null;
  template: Template;
  settings: VideoSettings;
  size: Size;
  fps: string;
  encoderArgs: string[];
  outPath: string;
  mapToken?: string;
  /** Videos in a window over the picture during this stretch: where each starts in it, from where in its file, and for how long. */
  insets?: { item: InsetItem; offset: number; from: number; length: number }[];
  /** Blurs showing during this stretch, with their start in its own time. */
  blurs?: BlurItem[];
  /** Titles showing during this stretch: where each starts in it, how far into the title that is, and for how long. */
  titles?: { item: TitleItem; offset: number; into: number; length: number }[];
  /** Subtitles showing during this stretch, with their start in its own time, and how they look. */
  captions?: Caption[];
  captionStyle?: CaptionStyle;
  /**
   * Makes this a transition: \`previous\` is the end of the piece going out, the same length as this
   * stretch, which is the start of the piece coming in.
   */
  transition?: { kind: TransitionKind; previous: Source };
}

const CAPTION_HZ = 10;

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
  return execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', clip], { windowsHide: true }).toString().trim() !== '';
}

/** A frame stream ffmpeg reads from us, and how to draw each frame of it. */
interface Feed {
  width: number;
  height: number;
  frames: number;
  draw(ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>, i: number): void;
}

/**
 * Renders one stretch of one clip, or a transition between two, with dials and titles drawn on,
 * into a finished file.
 */
export async function renderVideo(job: VideoJob, onProgress: (fraction: number) => void = () => {}, signal?: AbortSignal): Promise<{ missingTiles: number }> {
  const { size, fps, settings } = job;
  const duration = job.to - job.from;
  const rate = framesPerSecond(fps);
  // The piece coming in first, then the one going out, if this is a transition.
  const sources: Source[] = job.transition ? [job, job.transition.previous] : [job];

  const inputs: string[] = [];
  const feeds: Feed[] = [];
  let missingTiles = 0;
  for (const source of sources) inputs.push('-hwaccel', 'auto', '-ss', String(source.from), '-t', String(duration), '-i', source.clip);
  let next = sources.length;
  /** Adds a frame stream as the next input, and returns its input number. */
  const addFeed = (feed: Feed, rateArg: string, offset = 0): number => {
    const fd = feeds.length === 0 ? '-' : `pipe:${2 + feeds.length}`;
    if (offset > 0) inputs.push('-itsoffset', String(offset));
    inputs.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${feed.width}x${feed.height}`, '-framerate', rateArg, '-i', fd);
    feeds.push(feed);
    return next++;
  };

  const chains: string[] = [];
  for (const [s, source] of sources.entries()) {
    const rotation = (source.manualRotation + (source.autoRotate && await isUpsideDown(source.clip) ? 180 : 0)) % 360;
    let dials: number | null = null;
    if (settings.dials && job.track != null && source.clipStart != null) {
      const prepared = await overlayFrame({ clip: source.clip, clipStart: source.clipStart, track: job.track, template: job.template, mapToken: job.mapToken }, size.width, size.height, clipGeometry(source.clip).duration);
      missingTiles += prepared.missing;
      const start = source.clipStart + source.from;
      dials = addFeed({
        width: size.width, height: size.height, frames: Math.ceil(duration * DEFAULT_UPDATE_HZ),
        draw: (ctx, i) => drawFrame(ctx as unknown as Ctx, prepared.frame, start + i / DEFAULT_UPDATE_HZ),
      }, String(DEFAULT_UPDATE_HZ));
    }
    const framing = framingFilter(size, source.framing, source.framingOffset ?? 0, source.framingLength ?? duration);
    chains.push(pictureChain(s, dials, s === 0 ? 'incoming' : 'outgoing', size, fps, rotation, settings.cropX, settings.cropY, framing));
  }
  let shown = '[incoming]';
  if (job.fade && !job.transition) {
    chains.push(`[incoming]${job.fade}[faded]`);
    shown = '[faded]';
  }
  if (job.transition) {
    chains.push(`[outgoing][incoming]xfade=transition=${job.transition.kind}:duration=${duration}:offset=0,format=yuv420p[mixed]`);
    shown = '[mixed]';
  }

  // Picture in picture goes over the picture and dials. Each window's video is cropped to its
  // shape, cut round by a mask for round corners or a circle, and given a border if asked for.
  const insetSound: { input: number; volume: number; offset: number }[] = [];
  for (const [k, part] of (job.insets ?? []).entries()) {
    const look = part.item;
    const box = insetBox(look, size.width, size.height);
    const input = next++;
    inputs.push('-ss', String(part.from), '-t', String(part.length), '-i', look.path);
    const z = look.zoom.toFixed(4);
    const a = look.aspect.toFixed(4);
    const cropW = `trunc(min(iw,ih*${a})/${z}/2)*2`;
    const cropH = `trunc(min(iw,ih*${a})/${z}/${a}/2)*2`;
    const frame = insetFrame(look, box.w, box.h);
    const until = (part.offset + part.length).toFixed(3);
    const when = `enable='between(t,${part.offset.toFixed(3)},${until})'`;
    chains.push(`[${input}:v]crop=w='${cropW}':h='${cropH}':x='(iw-ow)*${look.cropX.toFixed(4)}':y='(ih-oh)*${look.cropY.toFixed(4)}',scale=${box.w}:${box.h},setsar=1,fps=${fps},setpts=PTS-STARTPTS+${part.offset.toFixed(3)}/TB,format=yuva420p[inset${k}]`);
    let windowed = `[inset${k}]`;
    if (frame.radius > 0) {
      const mask = addFeed({
        width: box.w, height: box.h, frames: 1,
        draw: ctx => {
          ctx.fillStyle = '#000';
          ctx.fillRect(0, 0, box.w, box.h);
          ctx.fillStyle = '#fff';
          traceInset(ctx, 0, 0, box.w, box.h, frame.radius);
          ctx.fill();
        },
      }, fps);
      chains.push(`[${mask}:v]format=gray,loop=loop=-1:size=1:start=0,setpts=N/(${fps})/TB[mask${k}]`);
      chains.push(`[inset${k}][mask${k}]alphamerge[shaped${k}]`);
      windowed = `[shaped${k}]`;
    }
    chains.push(`${shown}${windowed}overlay=${box.x}:${box.y}:eof_action=pass:${when}[inseted${k}]`);
    shown = `[inseted${k}]`;
    if (frame.border > 0) {
      const ring = addFeed({
        width: box.w, height: box.h, frames: 1,
        draw: ctx => {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = frame.border;
          const half = frame.border / 2;
          traceInset(ctx, half, half, box.w - frame.border, box.h - frame.border, Math.max(0, frame.radius - half));
          ctx.stroke();
        },
      }, fps);
      chains.push(`${shown}[${ring}:v]overlay=${box.x}:${box.y}:eof_action=repeat:${when}[ringed${k}]`);
      shown = `[ringed${k}]`;
    }
    if (look.volume > 0 && hasAudio(look.path)) insetSound.push({ input, volume: look.volume, offset: part.offset });
  }

  // Blurs go over the picture and dials, and under the titles.
  if (job.blurs?.length) {
    chains.push(...blurFilters(job.blurs, size.width, size.height, shown, '[blurred]'));
    shown = '[blurred]';
  }

  // Each title is drawn only over the part of the frame it moves through, at the full frame rate, so its motion is smooth.
  if (job.titles?.length || job.captions?.length) registerFonts();
  const measure = createCanvas(16, 16).getContext('2d') as unknown as TitleCtx;
  for (const [k, part] of (job.titles ?? []).entries()) {
    const logo = await picture(part.item.style.logo);
    const box = titleBounds(measure, part.item, size.width, size.height, logo);
    const input = addFeed({
      width: box.w, height: box.h, frames: Math.ceil(part.length * rate),
      draw: (ctx, i) => {
        ctx.save();
        ctx.translate(-box.x, -box.y);
        drawTitle(ctx as unknown as TitleCtx, part.item, size.width, size.height, part.into + i / rate, logo);
        ctx.restore();
      },
    }, fps, part.offset);
    const titled = `[titled${k}]`;
    chains.push(`${shown}[${input}:v]overlay=${box.x}:${box.y}:eof_action=pass${titled}`);
    shown = titled;
  }
  // Subtitles go on top of everything. One stream for all of them, covering only their band, ten
  // times a second, which is plenty for words that change every second or two.
  if (job.captions?.length && job.captionStyle) {
    const style = job.captionStyle;
    const band = captionBand(size.width, size.height, style);
    const captions = job.captions;
    const input = addFeed({
      width: band.w, height: band.h, frames: Math.ceil(duration * CAPTION_HZ),
      draw: (ctx, i) => {
        const caption = captionAt(captions, i / CAPTION_HZ);
        if (!caption) return;
        ctx.save();
        ctx.translate(-band.x, -band.y);
        drawCaption(ctx as unknown as CaptionCtx, caption.text, size.width, size.height, style);
        ctx.restore();
      },
    }, String(CAPTION_HZ));
    chains.push(`${shown}[${input}:v]overlay=${band.x}:${band.y}:eof_action=pass[captioned]`);
    shown = '[captioned]';
  }
  chains.push(`${shown}null[out]`);

  // Joined clips must all match, so a silent clip still needs a sound track.
  const audio: string[] = [];
  if (settings.audio) {
    const silent = sources.map(source => {
      if (hasAudio(source.clip)) return null;
      inputs.push('-f', 'lavfi', '-t', String(duration), '-i', 'anullsrc=r=48000:cl=stereo');
      return next++;
    });
    const label = (s: number) => (silent[s] != null ? `[${silent[s]}:a]` : `[${s}:a:0]`);
    const shaped = (s: number) => (sources[s].sound ? `,${sources[s].sound}` : '');
    // The clips' own sound, then any picture in picture's sound mixed in where it plays.
    const main = insetSound.length ? '[amain]' : '[aout]';
    if (job.transition) {
      chains.push(`${label(1)}${SAME_SOUND}${shaped(1)}[a0];${label(0)}${SAME_SOUND}${shaped(0)}[a1];[a0][a1]acrossfade=d=${duration}${main}`);
    } else if (job.sound || insetSound.length) {
      chains.push(`${label(0)}${SAME_SOUND}${job.sound ? `,${job.sound}` : ''}${main}`);
    }
    if (insetSound.length) {
      const delayed = insetSound.map((s, k) => {
        const ms = Math.round(s.offset * 1000);
        chains.push(`[${s.input}:a:0]${SAME_SOUND},volume=${s.volume.toFixed(3)}${ms > 0 ? `,adelay=${ms}:all=1` : ''}[ia${k}]`);
        return `[ia${k}]`;
      });
      chains.push(`[amain]${delayed.join('')}amix=inputs=${delayed.length + 1}:duration=first:normalize=0[aout]`);
    }
    if (job.transition || job.sound || insetSound.length) audio.push('-map', '[aout]', ...AUDIO_ARGS);
    else audio.push('-map', silent[0] != null ? `${silent[0]}:a` : '0:a:0', ...AUDIO_ARGS);
  } else {
    audio.push('-an');
  }

  mkdirSync(dirname(job.outPath), { recursive: true });
  const partial = `${job.outPath}.part.mp4`;
  const ffmpeg = spawn('ffmpeg', [
    '-v', 'error', '-y', '-nostats', '-progress', 'pipe:1', ...inputs,
    '-filter_complex', chains.join(';'),
    '-map', '[out]', ...audio, ...job.encoderArgs, '-t', String(duration), '-movflags', '+faststart', partial,
  ], { windowsHide: true, stdio: [feeds.length ? 'pipe' : 'ignore', 'pipe', 'pipe', ...feeds.slice(1).map(() => 'pipe' as const)] });
  const pipes = feeds.map((_, k) => (k === 0 ? ffmpeg.stdin! : ffmpeg.stdio[2 + k] as Writable));
  // ffmpeg stops reading once it has enough, which isn't an error here.
  for (const pipe of pipes) pipe.on('error', () => {});
  let errors = '';
  ffmpeg.stderr!.on('data', d => { errors += d; });
  ffmpeg.stdout!.on('data', chunk => {
    const made = /out_time_us=(\d+)/.exec(String(chunk));
    if (made) onProgress(Math.min(1, Number(made[1]) / 1e6 / duration));
  });
  const finished = new Promise<number>((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', code => resolve(code ?? 1));
  });
  const cancel = () => ffmpeg.kill();
  signal?.addEventListener('abort', cancel);

  /** Feeds frames to one of ffmpeg's inputs as fast as it takes them. Every input is fed at once, as ffmpeg reads them side by side. */
  const run = async (pipe: Writable, feed: Feed) => {
    const canvas = createCanvas(feed.width, feed.height);
    const ctx = canvas.getContext('2d');
    for (let i = 0; i < feed.frames && ffmpeg.exitCode == null; i++) {
      if (signal?.aborted) throw new Error('Cancelled');
      ctx.clearRect(0, 0, feed.width, feed.height);
      feed.draw(ctx, i);
      const pixels = ctx.getImageData(0, 0, feed.width, feed.height).data;
      if (!pipe.write(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))) {
        await Promise.race([once(pipe, 'drain'), finished]);
      }
    }
    pipe.end();
  };

  try {
    await Promise.all(feeds.map((feed, k) => run(pipes[k], feed)));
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
  return { missingTiles };
}
