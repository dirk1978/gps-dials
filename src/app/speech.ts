/**
 * Finding speech in clips, with the whisper filter built into ffmpeg. The model it needs is
 * downloaded once, on request, and checked against a known fingerprint before it's used. What
 * each clip says is kept, so asking again, or after an edit, is instant.
 */

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseWhisper, type SpeechLine } from '../edit/captions.ts';

export interface SpeechModel {
  id: 'tiny' | 'base' | 'small';
  label: string;
  file: string;
  mb: number;
  sha256: string;
}

export const MODELS: SpeechModel[] = [
  { id: 'tiny', label: 'Quick', file: 'ggml-tiny.bin', mb: 74, sha256: 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21' },
  { id: 'base', label: 'Good', file: 'ggml-base.bin', mb: 141, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' },
  { id: 'small', label: 'Best', file: 'ggml-small.bin', mb: 465, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' },
];
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
const MODELS_DIR = 'speech-models';
const RESULTS_DIR = 'speech';
/** Seconds of sound whisper hears at once. Longer is faster, and these are short remarks anyway. */
const QUEUE_S = 30;

export type SpeechProgress = { stage: 'download'; fraction: number } | { stage: 'listen'; clip: number; count: number; fraction: number };

let supported: Promise<boolean> | null = null;

/** Whether this ffmpeg can find speech. The Mac build's can't. */
export function speechSupported(): Promise<boolean> {
  supported ??= new Promise(resolve => {
    execFile('ffmpeg', ['-hide_banner', '-h', 'filter=whisper'], { windowsHide: true }, (error, stdout) => resolve(!error && /whisper AVOptions/i.test(stdout)));
  });
  return supported;
}

export function modelPath(root: string, model: SpeechModel): string {
  return join(root, MODELS_DIR, model.file);
}

export function models(root: string): (SpeechModel & { have: boolean })[] {
  return MODELS.map(m => ({ ...m, have: existsSync(modelPath(root, m)) }));
}

/** Downloads a model, checks it is exactly the file expected, and only then puts it in place. */
export async function downloadModel(root: string, model: SpeechModel, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<void> {
  const dir = join(root, MODELS_DIR);
  mkdirSync(dir, { recursive: true });
  const part = join(dir, `${model.file}.part`);
  const response = await fetch(MODEL_URL + model.file, { signal });
  if (!response.ok || !response.body) throw new Error(`The speech model couldn't be downloaded (${response.status}).`);
  const total = Number(response.headers.get('content-length')) || model.mb * 1_048_576;
  const hash = createHash('sha256');
  let got = 0;
  const body = Readable.fromWeb(response.body as never);
  body.on('data', (chunk: Buffer) => {
    hash.update(chunk);
    got += chunk.length;
    onProgress(Math.min(1, got / total));
  });
  try {
    await pipeline(body, createWriteStream(part), { signal });
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
  if (hash.digest('hex') !== model.sha256) {
    rmSync(part, { force: true });
    throw new Error('The speech model that downloaded isn\'t the one expected, so it wasn\'t kept. Try again later.');
  }
  renameSync(part, modelPath(root, model));
}

function resultKey(clip: string, model: SpeechModel, language: string): string {
  const { size, mtimeMs } = statSync(clip);
  return createHash('sha1').update(`${clip}|${size}|${mtimeMs}|${model.id}|${language}`).digest('hex').slice(0, 20);
}

/** What one clip says, in the clip's own time. Kept, so the same clip is only listened to once. */
export async function listen(
  root: string, clip: string, duration: number, model: SpeechModel, language: string, onProgress: (fraction: number) => void, signal: AbortSignal,
): Promise<SpeechLine[]> {
  mkdirSync(join(root, RESULTS_DIR), { recursive: true });
  const key = resultKey(clip, model, language);
  const done = join(root, RESULTS_DIR, `${key}.json`);
  if (existsSync(done)) return parseWhisper(readFileSync(done, 'utf8'));
  // Relative to the app's folder, so a drive letter's colon never has to be escaped in the filter.
  const partial = `${RESULTS_DIR}/${key}.part.json`;
  rmSync(join(root, partial), { force: true });
  const filter = [
    'aresample=16000',
    `whisper=model=${MODELS_DIR}/${model.file}:language=${language}:queue=${QUEUE_S}:destination=${partial}:format=json`,
  ].join(',');
  await new Promise<void>((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', clip, '-vn', '-af', filter, '-f', 'null', '-'], { windowsHide: true, cwd: root, signal });
    let errors = '';
    ffmpeg.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-2000); });
    ffmpeg.stdout.on('data', (chunk: Buffer) => {
      const at = /out_time_us=(\d+)/.exec(chunk.toString());
      if (at && duration > 0) onProgress(Math.min(1, Number(at[1]) / 1e6 / duration));
    });
    ffmpeg.on('error', reject);
    ffmpeg.on('close', code => (code === 0 ? resolve() : reject(new Error(signal.aborted ? 'Stopped.' : `Speech couldn't be found in ${clip}: ${errors.trim().split('\n').at(-1) ?? code}`))));
  }).catch(error => {
    rmSync(join(root, partial), { force: true });
    throw error;
  });
  // A clip with no speech at all may leave no file. Kept as empty, so it isn't listened to again.
  if (!existsSync(join(root, partial))) writeFileSync(join(root, partial), '');
  renameSync(join(root, partial), done);
  return parseWhisper(readFileSync(done, 'utf8'));
}

export const resultsDir = (root: string) => join(root, RESULTS_DIR);
