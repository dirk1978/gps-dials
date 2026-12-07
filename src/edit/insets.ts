/**
 * Picture in picture: a second video, such as a webcam, shown in a small window over the main
 * picture. Each one sits on its own track and edits like music: moved, and trimmed at either end.
 * It's cropped in on its own picture, so a wide webcam shot comes down to just a face, and its
 * sound plays along with the clips'.
 */

export type InsetShape = 'rectangle' | 'rounded' | 'circle';

export interface InsetItem {
  id: string;
  path: string;
  name: string;
  /** Length of the whole file, so trims can't run past it. */
  duration: number;
  /** Where it starts on the timeline, and the stretch of the file it plays. */
  start: number;
  from: number;
  to: number;
  /** Its own sound, 0 to 1. */
  volume: number;
  /** The middle of the window, as fractions of the frame. */
  x: number;
  y: number;
  /** How wide the window is, as a fraction of the frame's width. */
  size: number;
  shape: InsetShape;
  /** Width over height of the window. A circle is always 1. */
  aspect: number;
  /** How far it's cropped in on its own picture (1 shows as much as the window's shape allows), and where, 0 at the left or top. */
  zoom: number;
  cropX: number;
  cropY: number;
  /** A thin white line round the window. */
  border: boolean;
}

export const MIN_INSET_S = 0.2;
export const MIN_INSET_SIZE = 0.06;
export const MAX_INSET_ZOOM = 6;
export const INSET_SHAPES: { shape: InsetShape; label: string }[] = [
  { shape: 'rounded', label: 'Rounded' },
  { shape: 'circle', label: 'Circle' },
  { shape: 'rectangle', label: 'Square corners' },
];
export const INSET_ASPECTS: { aspect: number; label: string }[] = [
  { aspect: 1, label: 'Square' },
  { aspect: 4 / 3, label: '4:3' },
  { aspect: 16 / 9, label: '16:9' },
  { aspect: 3 / 4, label: 'Portrait 3:4' },
];

/** A webcam in the bottom right corner, cropped in to a head and shoulders. */
export const DEFAULT_LOOK: Pick<InsetItem, 'x' | 'y' | 'size' | 'shape' | 'aspect' | 'zoom' | 'cropX' | 'cropY' | 'border' | 'volume'> = {
  x: 0.86, y: 0.76, size: 0.22, shape: 'rounded', aspect: 1, zoom: 1.4, cropX: 0.5, cropY: 0.4, border: true, volume: 1,
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const insetLength = (i: InsetItem) => i.to - i.from;

export function tidyInset(i: InsetItem): InsetItem {
  const from = clamp(i.from, 0, Math.max(0, i.duration - MIN_INSET_S));
  const to = clamp(i.to, from + MIN_INSET_S, i.duration);
  const shape: InsetShape = INSET_SHAPES.some(s => s.shape === i.shape) ? i.shape : 'rounded';
  const size = clamp(i.size, MIN_INSET_SIZE, 1);
  return {
    ...i, from, to, start: Math.max(0, i.start), volume: clamp(i.volume, 0, 1),
    size, x: clamp(i.x, size / 2, 1 - size / 2), y: clamp(i.y, 0, 1), shape,
    aspect: shape === 'circle' ? 1 : clamp(finite(i.aspect) ? i.aspect : 1, 0.4, 2.5),
    zoom: clamp(finite(i.zoom) ? i.zoom : 1, 1, MAX_INSET_ZOOM), cropX: clamp(i.cropX, 0, 1), cropY: clamp(i.cropY, 0, 1), border: i.border === true,
  };
}

/** Where the window goes on a frame, in pixels, kept inside it. Sizes are even, as video needs. */
export function insetBox(i: InsetItem, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  let w = even(i.size * width);
  let h = even(w / i.aspect);
  if (h > height) {
    h = even(height);
    w = even(h * i.aspect);
  }
  const x = Math.round(clamp(i.x * width - w / 2, 0, width - w));
  const y = Math.round(clamp(i.y * height - h / 2, 0, height - h));
  return { x, y, w, h };
}

/** The part of its own picture the window shows, in that picture's pixels. */
export function insetCrop(i: InsetItem, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const widest = Math.min(width, height * i.aspect);
  const w = widest / i.zoom;
  const h = w / i.aspect;
  return { x: (width - w) * i.cropX, y: (height - h) * i.cropY, w, h };
}

/** How thick the border is, and how round the corners are, for a window this size in pixels. */
export function insetFrame(i: InsetItem, w: number, h: number): { border: number; radius: number } {
  const short = Math.min(w, h);
  return {
    border: i.border ? Math.max(2, Math.round(short * 0.025)) : 0,
    radius: i.shape === 'circle' ? short / 2 : i.shape === 'rounded' ? short * 0.14 : 0,
  };
}

/** A path of the window's shape, for drawing its mask and border. */
export function traceInset(ctx: { beginPath(): void; moveTo(x: number, y: number): void; arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void; closePath(): void; rect(x: number, y: number, w: number, h: number): void }, x: number, y: number, w: number, h: number, radius: number): void {
  ctx.beginPath();
  if (radius <= 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  const r = Math.min(radius, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The insets showing during a stretch of the timeline: where each starts in it, from where in its file, and for how long. */
export function insetsDuring(insets: InsetItem[], start: number, end: number): { item: InsetItem; offset: number; from: number; length: number }[] {
  return insets.flatMap(item => {
    const begin = Math.max(start, item.start);
    const finish = Math.min(end, item.start + insetLength(item));
    if (finish - begin < 1e-3) return [];
    return [{ item, offset: begin - start, from: item.from + (begin - item.start), length: finish - begin }];
  });
}

/** Accepts a saved inset, or nothing if it doesn't make sense. */
export function normaliseInset(raw: unknown, id: string): InsetItem | null {
  const i = raw as Partial<InsetItem> | null;
  if (!i || typeof i.path !== 'string' || !finite(i.duration) || i.duration <= 0) return null;
  const pick = (v: unknown, fallback: number) => (finite(v) ? v : fallback);
  return tidyInset({
    id: String(i.id || id), path: i.path, name: String(i.name ?? i.path.split(/[\\/]/).pop()), duration: i.duration,
    start: pick(i.start, 0), from: pick(i.from, 0), to: pick(i.to, i.duration), volume: pick(i.volume, DEFAULT_LOOK.volume),
    x: pick(i.x, DEFAULT_LOOK.x), y: pick(i.y, DEFAULT_LOOK.y), size: pick(i.size, DEFAULT_LOOK.size), shape: i.shape ?? DEFAULT_LOOK.shape,
    aspect: pick(i.aspect, DEFAULT_LOOK.aspect), zoom: pick(i.zoom, DEFAULT_LOOK.zoom), cropX: pick(i.cropX, DEFAULT_LOOK.cropX), cropY: pick(i.cropY, DEFAULT_LOOK.cropY),
    border: i.border !== false,
  });
}
