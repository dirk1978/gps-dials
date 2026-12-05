import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const run = promisify(execFile);
const THUMB_HEIGHT = 60;
const SECONDS_PER_FRAME = 1.5;
const MIN_FRAMES = 6;
const MAX_FRAMES = 120;
const AT_ONCE = 4;
const PEAKS = 2000;
/** Long clips get more detail, so a short stretch of one still shows each word. */
const PEAKS_PER_SECOND = 25;
const MAX_PEAKS = 60000;
const WAVE_RATE = 4000;
const TURNS: Record<number, string> = { 90: 'transpose=1,', 180: 'hflip,vflip,', 270: 'transpose=2,' };

export interface Strip {
  /** A row of frames across the whole clip, as a JPEG data URL. */
  url: string;
  frames: number;
  /** Width over height of one frame. */
  aspect: number;
}

export function stripFrames(duration: number): number {
  return Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, Math.round(duration / SECONDS_PER_FRAME)));
}

/**
 * Small frames spread evenly through a clip, side by side in one picture, for the timeline.
 * Taken from the clip's preview copy, which is quick to seek, and kept so it's only made once.
 */
export async function clipStrip(preview: string, duration: number, rotation: number, dir: string): Promise<Strip> {
  const turn = ((rotation % 360) + 360) % 360;
  const key = createHash('sha1').update(`${preview}|${duration}|${turn}`).digest('hex').slice(0, 16);
  const file = join(dir, `${key}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Strip;
  const frames = stripFrames(duration);
  const shots: (Buffer | null)[] = new Array(frames).fill(null);
  let next = 0;
  const lane = async () => {
    while (next < frames) {
      const k = next++;
      const at = ((k + 0.5) * duration) / frames;
      try {
        const { stdout } = await run('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', preview, '-frames:v', '1', '-vf', `${TURNS[turn] ?? ''}scale=-2:${THUMB_HEIGHT}`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-'], { windowsHide: true, encoding: 'buffer', maxBuffer: 1 << 22 });
        shots[k] = stdout;
      } catch {
        // A frame that can't be read stays blank.
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
  const first = shots.find(s => s != null);
  if (!first) throw new Error('No frames could be read from that clip.');
  const sample = await loadImage(first);
  const width = sample.width;
  const canvas = createCanvas(width * frames, THUMB_HEIGHT);
  const ctx = canvas.getContext('2d');
  for (const [k, shot] of shots.entries()) {
    if (shot) ctx.drawImage(await loadImage(shot), k * width, 0, width, THUMB_HEIGHT);
  }
  const strip: Strip = { url: `data:image/jpeg;base64,${canvas.toBuffer('image/jpeg', 75).toString('base64')}`, frames, aspect: width / THUMB_HEIGHT };
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(strip));
  return strip;
}

/** How loud a sound file is across its length, from 0 to 1, for drawing its waveform. */
export function peaks(samples: Int16Array, count = PEAKS): number[] {
  if (samples.length === 0) return [];
  const out = new Array<number>(Math.min(count, samples.length)).fill(0);
  const per = samples.length / out.length;
  for (let i = 0; i < samples.length; i++) {
    const bucket = Math.min(out.length - 1, Math.floor(i / per));
    const level = Math.abs(samples[i]) / 32768;
    if (level > out[bucket]) out[bucket] = level;
  }
  return out;
}

const waves = new Map<string, number[]>();

export async function waveform(path: string): Promise<number[]> {
  const known = waves.get(path);
  if (known) return known;
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', String(WAVE_RATE), '-f', 's16le', '-'], { windowsHide: true, encoding: 'buffer', maxBuffer: 1 << 28 });
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 2));
  const result = peaks(samples, Math.min(MAX_PEAKS, Math.max(PEAKS, Math.round((samples.length / WAVE_RATE) * PEAKS_PER_SECOND))));
  waves.set(path, result);
  return result;
}
