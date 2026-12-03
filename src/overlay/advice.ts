import type { VideoCodec, VideoSettings } from './video-settings.ts';

/** What one clip is, as it looks on screen, and how much of it the video uses. */
export interface ClipFacts {
  seconds: number;
  width: number;
  height: number;
  fps: number;
  /** ffprobe's name for the format, such as h264 or hevc. */
  codec: string;
  kbps: number;
}

export interface Advice {
  settings: Pick<VideoSettings, 'resolution' | 'fps' | 'codec' | 'bitrate'>;
  /** How much of the video the advice is based on, from 0 to 1. */
  share: number;
  /** The words shown with the advice. */
  summary: string;
}

const RESOLUTIONS = [2160, 1440, 1080, 720] as const;
const RATES = [24, 25, 30, 50, 60] as const;
const BITRATES = [5, 10, 20, 40, 60, 100] as const;
/** H.265 needs about this much less data than H.264 for the same picture. */
const HEVC_SAVING = 1.4;
const NAMES: Record<number, string> = { 2160: '4K', 1440: '1440p', 1080: '1080p', 720: '720p' };

const nearest = <T extends number>(choices: readonly T[], value: number): T =>
  choices.reduce((best, c) => (Math.abs(c - value) < Math.abs(best - value) ? c : best));

/** The value covering the most seconds of the video. */
function mostUsed<T>(facts: ClipFacts[], key: (f: ClipFacts) => T): { value: T; seconds: number } {
  const seconds = new Map<T, number>();
  for (const f of facts) seconds.set(key(f), (seconds.get(key(f)) ?? 0) + f.seconds);
  const [value, most] = [...seconds].reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  return { value, seconds: most };
}

/**
 * Settings that suit most of the footage: its resolution, frame rate and format, at about the data
 * rate it was filmed at. Clips are weighted by how much of each the video uses.
 */
export function adviseExport(facts: ClipFacts[], codecs: VideoCodec[]): Advice | null {
  const used = facts.filter(f => f.seconds > 0 && f.width > 0 && f.height > 0);
  if (used.length === 0) return null;
  const total = used.reduce((sum, f) => sum + f.seconds, 0);
  const sized = used.map(f => ({ ...f, short: nearest(RESOLUTIONS, Math.min(f.width, f.height)), rate: nearest(RATES, f.fps) }));
  // Size and rate are decided together, as they describe one kind of footage.
  const group = mostUsed(sized, f => `${f.short}@${f.rate}`);
  const [short, rate] = group.value.split('@').map(Number);
  const matching = sized.filter(f => f.short === short && f.rate === rate);
  const filmedIn = mostUsed(matching, f => (f.codec === 'hevc' ? 'hevc' : 'h264')).value as VideoCodec;
  const codec: VideoCodec = codecs.includes(filmedIn) ? filmedIn : 'h264';
  const kbps = [...matching].sort((a, b) => a.kbps - b.kbps)[matching.length >> 1].kbps;
  // Footage filmed in H.265 needs more data to look as good in H.264.
  const mbps = (kbps / 1000) * (filmedIn === 'hevc' && codec === 'h264' ? HEVC_SAVING : 1);
  const bitrate = nearest(BITRATES, mbps);
  const share = group.seconds / total;
  const format = codec === 'hevc' ? 'H.265' : 'H.264';
  const most = share > 0.999 ? 'All of your video' : `${Math.round(share * 100)}% of your video`;
  const filmed = `${most} is ${NAMES[short]} at ${rate} fps, filmed in ${filmedIn === 'hevc' ? 'H.265' : 'H.264'} at about ${Math.round(kbps / 1000)} Mbps.`;
  const swapped = filmedIn !== codec ? ` This PC can't write H.265, so H.264 at a higher data rate keeps the quality.` : '';
  return {
    settings: { resolution: String(short) as VideoSettings['resolution'], fps: String(rate) as VideoSettings['fps'], codec, bitrate: String(bitrate) as VideoSettings['bitrate'] },
    share,
    summary: `${filmed} Suggested: ${NAMES[short]}, ${rate} fps, ${format} at ${bitrate} Mbps.${swapped}`,
  };
}
