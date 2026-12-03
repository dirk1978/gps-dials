import { musicLength, type MusicItem } from './timeline.ts';

const AUDIO_OUT = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
const round = (value: number) => Number(value.toFixed(3));

export interface MixJob {
  /** The joined video. */
  input: string;
  /** Whether it has a sound track of its own (the clips' sound). */
  hasAudio: boolean;
  clipVolume: number;
  music: MusicItem[];
  /** The finished video's length. Music past it is cut off. */
  duration: number;
  output: string;
}

/** Only music that's heard before the video ends. */
export function audibleMusic(music: MusicItem[], videoDuration: number): MusicItem[] {
  return music.filter(m => m.start < videoDuration && musicLength(m) > 0);
}

/**
 * The ffmpeg arguments that lay the music under the joined video. The picture is copied as it is,
 * so this takes seconds, not another encode.
 */
export function mixArgs(job: MixJob): string[] {
  const music = audibleMusic(job.music, job.duration);
  const inputs = ['-i', job.input, ...music.flatMap(m => ['-i', m.path])];
  const chains: string[] = [];
  const labels: string[] = [];
  if (job.hasAudio && job.clipVolume > 0) {
    chains.push(`[0:a]volume=${round(job.clipVolume)},aresample=48000[clips]`);
    labels.push('[clips]');
  }
  music.forEach((m, i) => {
    const length = musicLength(m);
    const steps = [
      `atrim=start=${round(m.from)}:end=${round(m.to)}`,
      'asetpts=PTS-STARTPTS',
      'aresample=48000',
      `volume=${round(m.volume)}`,
    ];
    if (m.fadeIn > 0) steps.push(`afade=t=in:st=0:d=${round(m.fadeIn)}`);
    if (m.fadeOut > 0) steps.push(`afade=t=out:st=${round(length - m.fadeOut)}:d=${round(m.fadeOut)}`);
    if (m.start > 0) steps.push(`adelay=${Math.round(m.start * 1000)}:all=1`);
    chains.push(`[${i + 1}:a]${steps.join(',')}[m${i}]`);
    labels.push(`[m${i}]`);
  });

  const out = ['-t', String(round(job.duration)), '-movflags', '+faststart', job.output];
  if (labels.length === 0) return ['-v', 'error', '-y', '-i', job.input, '-map', '0:v', '-c:v', 'copy', '-an', ...out];
  // Not normalised, so adding a song doesn't make the clips' sound quieter.
  chains.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0:dropout_transition=0,`
    + `apad,atrim=end=${round(job.duration)}[aout]`);
  return ['-v', 'error', '-y', ...inputs, '-filter_complex', chains.join(';'), '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', ...AUDIO_OUT, ...out];
}
