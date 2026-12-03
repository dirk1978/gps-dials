/**
 * Titles over the edited video. One drawing function serves the Edit tab's preview and the
 * export, so a title looks the same in both. Everything is sized from the frame, so a title
 * suits any resolution or crop.
 */

export type TitlePlace = 'lower-left' | 'lower-centre' | 'centre' | 'top-left' | 'top-centre' | 'top-right' | 'bottom-right';
export type TitleShape = 'none' | 'panel' | 'bar' | 'pill' | 'underline' | 'frame';
export type TitleMotion = 'none' | 'fade' | 'slide-up' | 'slide-left' | 'slide-right' | 'wipe' | 'pop' | 'typewriter';

export interface TitleStyle {
  /** What the style is called in the template list. */
  name: string;
  place: TitlePlace;
  shape: TitleShape;
  font: string;
  bold: boolean;
  italic: boolean;
  uppercase: boolean;
  /** Extra space between letters, as a share of the text size. */
  spacing: number;
  /** Text height as a share of the frame's height. */
  size: number;
  textColor: string;
  subColor: string;
  accent: string;
  panel: string;
  panelOpacity: number;
  shadow: boolean;
  /** A picture as a data URL, such as a logo, shown beside the text. Empty for none. */
  logo: string;
  motionIn: TitleMotion;
  motionOut: TitleMotion;
  /** Seconds each motion takes. */
  motionTime: number;
}

export interface TitleItem {
  id: string;
  /** Where it appears on the timeline, and for how long. */
  start: number;
  length: number;
  text: string;
  /** A smaller second line. Empty for none. */
  subtitle: string;
  style: TitleStyle;
}

/** Anything that can be drawn as a picture, in the browser or in the export. */
export type Picture = CanvasImageSource & { width: number; height: number };

export interface TitleCtx {
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  lineWidth: number;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  roundRect(x: number, y: number, w: number, h: number, r: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  drawImage(image: Picture, x: number, y: number, w: number, h: number): void;
}

export const DEFAULT_TITLE_S = 4;
export const MIN_TITLE_S = 0.5;
const MARGIN = 0.05;
const SUB_SCALE = 0.55;
const PAD = 0.45;
const SLIDE = 0.06;
const POP_FROM = 0.85;

const base: TitleStyle = {
  name: '', place: 'lower-left', shape: 'panel', font: 'Barlow Condensed', bold: true, italic: false, uppercase: false, spacing: 0,
  size: 0.065, textColor: '#ffffff', subColor: '#c9cfda', accent: '#ff9a3d', panel: '#0d111b', panelOpacity: 0.75, shadow: true,
  logo: '', motionIn: 'slide-left', motionOut: 'fade', motionTime: 0.5,
};

/** Built-in starting points, all original to this project. Your own are saved beside them. */
export const TITLE_TEMPLATES: TitleStyle[] = [
  { ...base, name: 'Lower third', shape: 'bar' },
  { ...base, name: 'Big centre', place: 'centre', shape: 'none', size: 0.14, uppercase: true, italic: true, motionIn: 'pop', motionOut: 'fade' },
  { ...base, name: 'Chapter', place: 'centre', shape: 'underline', size: 0.09, uppercase: true, spacing: 0.08, motionIn: 'wipe', motionOut: 'wipe' },
  { ...base, name: 'Corner tag', place: 'top-left', shape: 'pill', size: 0.045, panel: '#ff9a3d', textColor: '#0d111b', subColor: '#0d111b', panelOpacity: 1, shadow: false, motionIn: 'slide-right', motionOut: 'slide-right' },
  { ...base, name: 'Cinematic', place: 'lower-centre', shape: 'none', bold: false, size: 0.055, uppercase: true, spacing: 0.3, motionIn: 'fade', motionOut: 'fade', motionTime: 1 },
  { ...base, name: 'Location', place: 'bottom-right', shape: 'frame', size: 0.05, motionIn: 'slide-up', motionOut: 'slide-up' },
  { ...base, name: 'Typewriter', place: 'lower-left', shape: 'panel', font: 'Consolas', bold: false, size: 0.05, motionIn: 'typewriter', motionOut: 'fade', motionTime: 1.2 },
  { ...base, name: 'End card', place: 'centre', shape: 'panel', size: 0.08, panelOpacity: 0.85, motionIn: 'fade', motionOut: 'fade', motionTime: 0.8 },
];

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const ease = (p: number) => 1 - (1 - p) ** 3;

interface Laid {
  /** The title at rest, in frame pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  textSize: number;
  subSize: number;
  pad: number;
  logo: { w: number; h: number } | null;
  lines: string[];
  sub: string;
  textX: number;
}

function fontFor(style: TitleStyle, size: number, sub = false): string {
  const weight = style.bold && !sub ? 700 : 600;
  return `${style.italic ? 'italic ' : ''}${weight} ${Math.max(1, Math.round(size))}px "${style.font}", "Barlow Condensed", Arial, sans-serif`;
}

const shown = (style: TitleStyle, text: string) => (style.uppercase ? text.toUpperCase() : text);

/** Text measured with the style's letter spacing, which canvases don't all support. */
function spacedWidth(ctx: TitleCtx, text: string, size: number, spacing: number): number {
  return ctx.measureText(text).width + Math.max(0, text.length - 1) * size * spacing;
}

function spacedText(ctx: TitleCtx, text: string, x: number, y: number, size: number, spacing: number): void {
  if (spacing <= 0) {
    ctx.fillText(text, x, y);
    return;
  }
  let at = x;
  for (const letter of text) {
    ctx.fillText(letter, at, y);
    at += ctx.measureText(letter).width + size * spacing;
  }
}

function layout(ctx: TitleCtx, item: TitleItem, width: number, height: number, logo: Picture | null): Laid {
  const { style } = item;
  const textSize = style.size * height;
  const subSize = textSize * SUB_SCALE;
  const pad = style.shape === 'none' || style.shape === 'underline' ? 0 : textSize * PAD;
  const lines = shown(style, item.text || ' ').split('\n');
  const sub = shown(style, item.subtitle);
  ctx.font = fontFor(style, textSize);
  const textW = Math.max(...lines.map(l => spacedWidth(ctx, l, textSize, style.spacing)));
  ctx.font = fontFor(style, subSize, true);
  const subW = sub ? spacedWidth(ctx, sub, subSize, style.spacing) : 0;
  const textH = lines.length * textSize * 1.1 + (sub ? subSize * 1.35 : 0);
  const logoSize = logo ? { h: textH, w: (textH * logo.width) / Math.max(1, logo.height) } : null;
  const accent = style.shape === 'bar' ? textSize * 0.14 : 0;
  const gap = logoSize ? textSize * 0.4 : 0;
  const w = Math.min(width * (1 - MARGIN * 2), pad * 2 + accent + (logoSize ? logoSize.w + gap : 0) + Math.max(textW, subW));
  const h = pad * 2 + textH + (style.shape === 'underline' ? textSize * 0.35 : 0);
  const left = width * MARGIN;
  const right = width - width * MARGIN - w;
  const centre = (width - w) / 2;
  const top = height * MARGIN;
  const bottom = height - height * MARGIN * 1.6 - h;
  const [x, y] = {
    'lower-left': [left, bottom],
    'lower-centre': [centre, bottom],
    centre: [centre, (height - h) / 2],
    'top-left': [left, top],
    'top-centre': [centre, top],
    'top-right': [right, top],
    'bottom-right': [right, bottom],
  }[style.place];
  return { x, y, w, h, textSize, subSize, pad, logo: logoSize, lines, sub, textX: x + pad + accent + (logoSize ? logoSize.w + gap : 0) };
}

/** How far through each motion the title is: 0 hidden, 1 fully in. */
function phase(item: TitleItem, into: number): { inP: number; outP: number } {
  const time = Math.min(item.style.motionTime, item.length / 2);
  const inP = item.style.motionIn === 'none' || time <= 0 ? 1 : clamp(into / time, 0, 1);
  const outP = item.style.motionOut === 'none' || time <= 0 ? 1 : clamp((item.length - into) / time, 0, 1);
  return { inP, outP };
}

/**
 * Where a title can reach on screen as it moves, in frame pixels, so the export only draws
 * that part of the frame. Rounded out to whole even pixels, as video needs.
 */
export function titleBounds(ctx: TitleCtx, item: TitleItem, width: number, height: number, logo: Picture | null = null): { x: number; y: number; w: number; h: number } {
  const l = layout(ctx, item, width, height, logo);
  const moves = [item.style.motionIn, item.style.motionOut].some(m => m.startsWith('slide'));
  const reach = moves ? SLIDE * Math.max(width, height) : 0;
  // Room for the shadow, and for italic letters leaning past their measured width.
  const shadow = l.textSize * 0.5;
  const x0 = Math.max(0, Math.floor((l.x - reach - shadow) / 2) * 2);
  const y0 = Math.max(0, Math.floor((l.y - reach - shadow) / 2) * 2);
  const x1 = Math.min(width, Math.ceil((l.x + l.w + reach + shadow) / 2) * 2);
  const y1 = Math.min(height, Math.ceil((l.y + l.h + reach + shadow) / 2) * 2);
  return { x: x0, y: y0, w: Math.max(2, x1 - x0), h: Math.max(2, y1 - y0) };
}

/** Draws a title `into` seconds after it appears, on a frame of this size. */
export function drawTitle(ctx: TitleCtx, item: TitleItem, width: number, height: number, into: number, logo: Picture | null = null): void {
  if (into < 0 || into > item.length) return;
  const { style } = item;
  const l = layout(ctx, item, width, height, logo);
  const { inP, outP } = phase(item, into);
  const entering = inP < 1;
  const motion = entering ? style.motionIn : style.motionOut;
  const p = ease(entering ? inP : outP);
  const reach = SLIDE * Math.max(width, height);

  ctx.save();
  let alpha = 1;
  let reveal = 1;
  let letters = Infinity;
  if (motion === 'fade') alpha = p;
  else if (motion === 'slide-up') { alpha = p; ctx.translate(0, (1 - p) * reach); }
  else if (motion === 'slide-left') { alpha = p; ctx.translate(-(1 - p) * reach, 0); }
  else if (motion === 'slide-right') { alpha = p; ctx.translate((1 - p) * reach, 0); }
  else if (motion === 'wipe') reveal = p;
  else if (motion === 'pop') {
    alpha = p;
    const s = POP_FROM + (1 - POP_FROM) * p;
    ctx.translate(l.x + l.w / 2, l.y + l.h / 2);
    ctx.scale(s, s);
    ctx.translate(-(l.x + l.w / 2), -(l.y + l.h / 2));
  } else if (motion === 'typewriter') {
    if (entering) letters = Math.floor(p * (l.lines.join('').length + l.sub.length));
    else alpha = p;
  }
  if (alpha <= 0) {
    ctx.restore();
    return;
  }
  ctx.globalAlpha = alpha;
  if (reveal < 1) {
    ctx.beginPath();
    ctx.rect(l.x - l.textSize, l.y - l.textSize, (l.w + l.textSize * 2) * reveal, l.h + l.textSize * 2);
    ctx.clip();
  }

  // The panel or decoration behind the text.
  ctx.fillStyle = style.panel;
  const panelAlpha = alpha * style.panelOpacity;
  if (style.shape === 'panel' || style.shape === 'bar' || style.shape === 'pill' || style.shape === 'frame') {
    ctx.globalAlpha = panelAlpha;
    ctx.beginPath();
    ctx.roundRect(l.x, l.y, l.w, l.h, style.shape === 'pill' ? l.h / 2 : l.textSize * 0.12);
    ctx.fill();
    ctx.globalAlpha = alpha;
  }
  ctx.fillStyle = style.accent;
  if (style.shape === 'bar') ctx.fillRect(l.x, l.y, l.textSize * 0.14, l.h);
  if (style.shape === 'frame') {
    ctx.strokeStyle = style.accent;
    ctx.lineWidth = Math.max(1, l.textSize * 0.06);
    ctx.beginPath();
    ctx.roundRect(l.x, l.y, l.w, l.h, l.textSize * 0.12);
    ctx.stroke();
  }
  if (style.shape === 'underline') ctx.fillRect(l.x + l.w * 0.2, l.y + l.h - l.textSize * 0.12, l.w * 0.6, l.textSize * 0.08);

  if (logo && l.logo) ctx.drawImage(logo, l.x + l.pad, l.y + l.pad, l.logo.w, l.logo.h);

  if (style.shadow) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = l.textSize * 0.15;
    ctx.shadowOffsetY = l.textSize * 0.04;
  }
  const centred = style.place === 'centre' || style.place === 'lower-centre' || style.place === 'top-centre';
  const room = l.w - (l.textX - l.x) - l.pad;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  let left = letters;
  const write = (text: string, size: number, color: string, y: number, sub: boolean) => {
    const part = text.slice(0, Math.max(0, left));
    left -= text.length;
    if (!part) return;
    ctx.font = fontFor(style, size, sub);
    ctx.fillStyle = color;
    const full = spacedWidth(ctx, text, size, style.spacing);
    const x = centred ? l.textX + (room - full) / 2 : l.textX;
    spacedText(ctx, part, x, y, size, style.spacing);
  };
  let y = l.y + l.pad + l.textSize * 0.55;
  for (const line of l.lines) {
    write(line, l.textSize, style.textColor, y, false);
    y += l.textSize * 1.1;
  }
  if (l.sub) write(l.sub, l.subSize, style.subColor, y - l.textSize * 0.1 + l.subSize * 0.55, true);
  ctx.restore();
}

/** The titles that show during one piece, with where each starts in it and how far into the title that is. */
export function titlesDuring(titles: TitleItem[], start: number, end: number): { item: TitleItem; offset: number; into: number; length: number }[] {
  return titles.flatMap(item => {
    const from = Math.max(start, item.start);
    const to = Math.min(end, item.start + item.length);
    return to - from > 1e-3 ? [{ item, offset: from - start, into: from - item.start, length: to - from }] : [];
  });
}

/** Accepts a saved style, filling anything missing from the defaults. */
export function normaliseStyle(raw: unknown): TitleStyle {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<TitleStyle>;
  const out: TitleStyle = { ...base };
  for (const key of Object.keys(base) as (keyof TitleStyle)[]) {
    if (typeof s[key] === typeof base[key]) (out as unknown as Record<string, unknown>)[key] = s[key];
  }
  return out;
}
