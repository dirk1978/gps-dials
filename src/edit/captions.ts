/**
 * Subtitles made from what people say in the clips. Speech is found once per clip, in clip time,
 * then laid on the timeline wherever those moments are used, as subtitles you can correct. The
 * same moments tell the music when to dip.
 */

/** A line of speech in a clip, in seconds of the clip. */
export interface SpeechLine {
  from: number;
  to: number;
  text: string;
}

/** A subtitle on the timeline. */
export interface Caption {
  id: string;
  start: number;
  length: number;
  text: string;
}

/** How every subtitle looks, and where: the middle of the box, as fractions of the frame. */
export interface CaptionStyle {
  show: boolean;
  x: number;
  y: number;
  /** Letter height, as a fraction of the frame's height. */
  size: number;
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = { show: true, x: 0.5, y: 0.84, size: 0.045 };
export const MIN_CAPTION_S = 0.4;
/** The longest a line stays up for each word in it, plus a little, as whisper sometimes stretches a line to the end of its chunk. */
const SECONDS_PER_WORD = 0.55;
const EXTRA_SECONDS = 1.2;
/** Speech closer together than this counts as one stretch, so the music doesn't bob up and down between phrases. */
export const SPEECH_GAP_S = 1;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Phrases whisper is known to make up from noise, and sounds it writes in brackets rather than speech. */
const MADE_UP = [/thank(s| you) (so much )?for watching/i, /subtitles? (by|from)/i, /please subscribe/i, /^(you|bye\.?|\.+)$/i, /amara\.org/i];

/** Reads whisper's output: one JSON object a line, times in milliseconds. Keeps only real speech, each line held to a sensible length. */
export function parseWhisper(output: string): SpeechLine[] {
  const lines: SpeechLine[] = [];
  for (const raw of output.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let item: { start?: number; end?: number; text?: string };
    try {
      item = JSON.parse(raw);
    } catch {
      continue;
    }
    const text = String(item.text ?? '').replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text || !/[\p{L}\p{N}]/u.test(text) || MADE_UP.some(r => r.test(text))) continue;
    const from = Math.max(0, Number(item.start) / 1000);
    const to = Number(item.end) / 1000;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    const words = text.split(' ').length;
    // The same line twice in a row is whisper repeating itself.
    if (lines.at(-1)?.text === text) continue;
    lines.push({ from, to: Math.min(to, from + EXTRA_SECONDS + words * SECONDS_PER_WORD), text });
  }
  return lines;
}

/**
 * Lays each clip's speech on the timeline wherever that stretch of the clip is used. A line cut
 * by the end of a piece is kept only if enough of it is left to read.
 */
export function captionsFromSpeech(
  pieces: { path: string; from: number; to: number }[], starts: number[], speech: Map<string, SpeechLine[]>, newId: () => string,
): Caption[] {
  const out: Caption[] = [];
  pieces.forEach((p, i) => {
    for (const line of speech.get(p.path) ?? []) {
      const from = Math.max(line.from, p.from);
      const to = Math.min(line.to, p.to);
      if (to - from < MIN_CAPTION_S) continue;
      out.push({ id: newId(), start: starts[i] + from - p.from, length: to - from, text: line.text });
    }
  });
  return out.sort((a, b) => a.start - b.start);
}

/** The stretches of the timeline where someone is talking, joined across short pauses. */
export function speechSpans(captions: Caption[], gap = SPEECH_GAP_S): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  for (const c of [...captions].sort((a, b) => a.start - b.start)) {
    const last = spans.at(-1);
    if (last && c.start - last.end <= gap) last.end = Math.max(last.end, c.start + c.length);
    else spans.push({ start: c.start, end: c.start + c.length });
  }
  return spans;
}

export function captionAt(captions: Caption[], time: number): Caption | undefined {
  return captions.find(c => time >= c.start && time < c.start + c.length);
}

/** The subtitles during a stretch of the timeline, on its own clock. */
export function captionsDuring(captions: Caption[], start: number, end: number): Caption[] {
  return captions.filter(c => c.start < end - 1e-3 && c.start + c.length > start + 1e-3).map(c => ({ ...c, start: c.start - start }));
}

export function tidyCaption(c: Caption): Caption {
  return { ...c, start: Math.max(0, c.start), length: Math.max(MIN_CAPTION_S, c.length), text: String(c.text ?? '') };
}

export function tidyCaptionStyle(raw: unknown): CaptionStyle {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<CaptionStyle>;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  return {
    show: typeof s.show === 'boolean' ? s.show : DEFAULT_CAPTION_STYLE.show,
    x: finite(s.x) ? clamp(s.x, 0.1, 0.9) : DEFAULT_CAPTION_STYLE.x,
    y: finite(s.y) ? clamp(s.y, 0.05, 0.95) : DEFAULT_CAPTION_STYLE.y,
    size: finite(s.size) ? clamp(s.size, 0.02, 0.1) : DEFAULT_CAPTION_STYLE.size,
  };
}

// ---- Drawing, the same in the preview and the export ----

/** What drawing needs from a canvas, in the browser or in the export. */
export interface CaptionCtx {
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number): void;
  beginPath(): void;
  roundRect(x: number, y: number, w: number, h: number, r: number): void;
  fill(): void;
}

const MAX_LINES = 3;
const LINE_SPACING = 1.3;
const font = (px: number) => `600 ${px}px "Barlow Condensed", "Arial Narrow", Arial, sans-serif`;

/**
 * The part of the frame subtitles can cover: wide enough for most of the frame's width and three
 * lines deep, kept inside the frame. The export only draws this band.
 */
export function captionBand(width: number, height: number, style: CaptionStyle): { x: number; y: number; w: number; h: number } {
  const px = style.size * height;
  const w = Math.round(width * 0.86);
  const h = Math.round(px * LINE_SPACING * MAX_LINES + px * 0.8);
  const x = Math.round(clamp(style.x * width - w / 2, 0, width - w));
  const y = Math.round(clamp(style.y * height - h / 2, 0, height - h));
  return { x, y, w, h };
}

/** Splits the words into lines that fit the width, at most three. */
export function wrapCaption(ctx: CaptionCtx, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(MAX_LINES - 1, lines.length, lines.slice(MAX_LINES - 1).join(' '));
  return lines;
}

/** Draws a subtitle in white on a dark rounded box for each line, centred on the style's place. */
export function drawCaption(ctx: CaptionCtx, text: string, width: number, height: number, style: CaptionStyle): void {
  const band = captionBand(width, height, style);
  const px = style.size * height;
  ctx.font = font(px);
  const pad = px * 0.35;
  const lines = wrapCaption(ctx, text, band.w - pad * 2);
  const step = px * LINE_SPACING;
  const centreX = band.x + band.w / 2;
  const top = band.y + band.h / 2 - (lines.length * step) / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, k) => {
    const w = ctx.measureText(line).width + pad * 2;
    const y = top + k * step;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.beginPath();
    ctx.roundRect(centreX - w / 2, y, w, step, px * 0.18);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(line, centreX, y + step / 2);
  });
}
