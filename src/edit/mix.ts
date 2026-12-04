import { DUCK_RAMP_S, endFade, joinSpans, musicLength, type MusicItem, type Span, type VolumePoint } from './timeline.ts';

const num = (n: number) => String(Number(n.toFixed(4)));

/**
 * An ffmpeg expression for a piece's volume line, for a stretch that starts `start` seconds into
 * the clip: straight lines between the points, level before the first and after the last.
 */
export function volumeExpression(points: VolumePoint[], start: number): string {
  const c = `(t+${num(start)})`;
  let expr = num(points.at(-1)!.gain);
  for (let i = points.length - 1; i >= 1; i--) {
    const [a, b] = [points[i - 1], points[i]];
    const span = b.at - a.at;
    const line = span < 1e-6 ? num(b.gain) : `${num(a.gain)}+(${num(b.gain - a.gain)})*(${c}-${num(a.at)})/${num(span)}`;
    expr = `if(lt(${c},${num(b.at)}),${line},${expr})`;
  }
  return `if(lt(${c},${num(points[0].at)}),${num(points[0].gain)},${expr})`;
}

/** The sound of one stretch of a piece: its volume line and any fades, or null when it plays as filmed. */
export function pieceSoundFilter(points: VolumePoint[] | undefined, start: number, length: number, fadeIn = 0, fadeOut = 0): string | null {
  const parts: string[] = [];
  if (points?.length) parts.push(`volume='${volumeExpression(points, start)}':eval=frame`);
  if (fadeIn > 0) parts.push(`afade=t=in:st=0:d=${num(fadeIn)}`);
  if (fadeOut > 0) parts.push(`afade=t=out:st=${num(Math.max(0, length - fadeOut))}:d=${num(fadeOut)}`);
  return parts.length ? parts.join(',') : null;
}

/** A piece's picture fading up from black and down to it, or null for none. */
export function pieceFadeFilter(length: number, fadeIn = 0, fadeOut = 0): string | null {
  const parts: string[] = [];
  if (fadeIn > 0) parts.push(`fade=t=in:st=0:d=${num(fadeIn)}`);
  if (fadeOut > 0) parts.push(`fade=t=out:st=${num(Math.max(0, length - fadeOut))}:d=${num(fadeOut)}`);
  return parts.length ? parts.join(',') : null;
}

const AUDIO_OUT = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
const round = (value: number) => Number(value.toFixed(3));

export interface MixJob {
  /** The joined video. */
  input: string;
  /** Whether it has a sound track of its own (the clips' sound). */
  hasAudio: boolean;
  clipVolume: number;
  music: MusicItem[];
  /** Voiceovers, mixed like music. The music dips under them by `duck`. */
  voice?: MusicItem[];
  duck?: number;
  /** Stretches where people in the clips are talking, which the music also dips under. */
  speech?: Span[];
  /** The finished video's length. Music past it is cut off. */
  duration: number;
  output: string;
}

/** Only music that's heard before the video ends. */
export function audibleMusic(music: MusicItem[], videoDuration: number): MusicItem[] {
  return music.filter(m => m.start < videoDuration && musicLength(m) > 0);
}

/**
 * The music's volume through the video as an ffmpeg expression in `t`: full, dipping by `duck`
 * under each voiceover, with a short ramp either side so it eases rather than jumps.
 */
export function duckExpression(spans: Span[], duck: number): string | null {
  if (duck <= 0 || spans.length === 0) return null;
  const r = DUCK_RAMP_S;
  // Joined first, so no two ramps overlap and they can simply be added, which keeps a long
  // video's many stretches from nesting hundreds deep.
  const under = joinSpans(spans)
    .map(s => `min(clip((t-${round(s.start - r)})/${r},0,1),clip((${round(s.end + r)}-t)/${r},0,1))`)
    .join('+');
  return `1-${round(duck)}*(${under})`;
}

/**
 * The ffmpeg arguments that lay the music and voiceovers under the joined video. The picture is
 * copied as it is, so this takes seconds, not another encode.
 */
export function mixArgs(job: MixJob): string[] {
  const music = audibleMusic(job.music, job.duration);
  const voice = audibleMusic(job.voice ?? [], job.duration);
  const tracks = [...music, ...voice];
  const inputs = ['-i', job.input, ...tracks.flatMap(m => ['-i', m.path])];
  const chains: string[] = [];
  const labels: string[] = [];
  if (job.hasAudio && job.clipVolume > 0) {
    chains.push(`[0:a]volume=${round(job.clipVolume)},aresample=48000[clips]`);
    labels.push('[clips]');
  }
  const ducking = duckExpression([...voice.map(v => ({ start: v.start, end: v.start + musicLength(v) })), ...(job.speech ?? [])], job.duck ?? 0);
  tracks.forEach((m, i) => {
    const isVoice = i >= music.length;
    const length = musicLength(m);
    const steps = [
      `atrim=start=${round(m.from)}:end=${round(m.to)}`,
      'asetpts=PTS-STARTPTS',
      'aresample=48000',
      `volume=${round(m.volume)}`,
    ];
    if (m.fadeIn > 0) steps.push(`afade=t=in:st=0:d=${round(m.fadeIn)}`);
    // Music running past the end fades out with the video. Its own fade would never be heard.
    const ending = endFade(m, job.duration);
    if (ending > 0) steps.push(`afade=t=out:st=${round(job.duration - m.start - ending)}:d=${round(ending)}`);
    else if (m.fadeOut > 0) steps.push(`afade=t=out:st=${round(length - m.fadeOut)}:d=${round(m.fadeOut)}`);
    if (m.start > 0) steps.push(`adelay=${Math.round(m.start * 1000)}:all=1`);
    // Worked out on the video's own clock, after the delay has put the song in place.
    if (ducking && !isVoice) steps.push(`volume='${ducking}':eval=frame`);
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
