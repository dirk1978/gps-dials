/**
 * Blur boxes: hide a face, a number plate or a house number for a stretch of the video. Each one
 * sits on its own track like a title. It can stay put, or follow something as it moves, with a
 * position set at each moment you drag it to, and straight lines between them.
 */

/** Where the middle of the box is, `at` seconds after the blur starts, as fractions of the frame. */
export interface BlurPoint {
  at: number;
  x: number;
  y: number;
}

export type BlurShape = 'oval' | 'box';

export interface BlurItem {
  id: string;
  /** Where it starts on the timeline, and for how long. */
  start: number;
  length: number;
  /** Size, as fractions of the frame's width and height. */
  w: number;
  h: number;
  shape: BlurShape;
  /** How strong, as a fraction of the frame's width: the blur's radius. */
  strength: number;
  /** At least one, in time order. */
  points: BlurPoint[];
}

export const DEFAULT_BLUR_S = 4;
export const MIN_BLUR_S = 0.2;
export const MIN_BLUR_SIZE = 0.02;
export const DEFAULT_STRENGTH = 0.012;
export const MIN_STRENGTH = 0.003;
export const MAX_STRENGTH = 0.04;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function tidyBlur(b: BlurItem): BlurItem {
  const length = Math.max(MIN_BLUR_S, b.length);
  const w = clamp(b.w, MIN_BLUR_SIZE, 1);
  const h = clamp(b.h, MIN_BLUR_SIZE, 1);
  const points = (b.points.length ? b.points : [{ at: 0, x: 0.5, y: 0.5 }])
    .map(p => ({ at: clamp(p.at, 0, length), x: clamp(p.x, w / 2, 1 - w / 2), y: clamp(p.y, h / 2, 1 - h / 2) }))
    .sort((a, b2) => a.at - b2.at);
  return { ...b, start: Math.max(0, b.start), length, w, h, shape: b.shape === 'box' ? 'box' : 'oval', strength: clamp(b.strength, MIN_STRENGTH, MAX_STRENGTH), points };
}

/** Where the middle of the box is, `into` seconds after it starts. */
export function blurAt(b: BlurItem, into: number): { x: number; y: number } {
  const p = b.points;
  if (into <= p[0].at) return { x: p[0].x, y: p[0].y };
  for (let i = 1; i < p.length; i++) {
    if (into <= p[i].at) {
      const span = p[i].at - p[i - 1].at;
      const k = span < 1e-9 ? 1 : (into - p[i - 1].at) / span;
      return { x: p[i - 1].x + (p[i].x - p[i - 1].x) * k, y: p[i - 1].y + (p[i].y - p[i - 1].y) * k };
    }
  }
  return { x: p.at(-1)!.x, y: p.at(-1)!.y };
}

/**
 * Moves the box to a place. Following, it gets a position at this moment, or the one already
 * within a frame or so is moved. Otherwise the whole path moves with it, so a still blur stays still.
 */
export function placeBlur(b: BlurItem, into: number, x: number, y: number, follow: boolean, near = 0.05): BlurItem {
  if (!follow) {
    if (b.points.length === 1) return tidyBlur({ ...b, points: [{ at: b.points[0].at, x, y }] });
    const now = blurAt(b, into);
    return tidyBlur({ ...b, points: b.points.map(p => ({ ...p, x: p.x + x - now.x, y: p.y + y - now.y })) });
  }
  const at = clamp(into, 0, b.length);
  const others = b.points.filter(p => Math.abs(p.at - at) > near);
  return tidyBlur({ ...b, points: [...others, { at, x, y }] });
}

export function normaliseBlur(raw: unknown, id: string): BlurItem | null {
  const b = raw as Partial<BlurItem> | null;
  if (!b || !finite(b.start) || !finite(b.length)) return null;
  const points = (Array.isArray(b.points) ? b.points : []).filter(p => p && finite(p.at) && finite(p.x) && finite(p.y));
  return tidyBlur({
    id: String(b.id || id), start: b.start, length: b.length,
    w: finite(b.w) ? b.w : 0.12, h: finite(b.h) ? b.h : 0.2, shape: b.shape === 'box' ? 'box' : 'oval',
    strength: finite(b.strength) ? b.strength : DEFAULT_STRENGTH, points,
  });
}

const num = (n: number) => String(Number(n.toFixed(4)));
const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));

/** A piecewise straight line through (time, value) points as an ffmpeg expression in `t`, level before the first and after the last. */
export function lineExpression(points: { at: number; value: number }[], c = 't'): string {
  let expr = num(points.at(-1)!.value);
  for (let i = points.length - 1; i >= 1; i--) {
    const [a, b] = [points[i - 1], points[i]];
    const span = b.at - a.at;
    const line = span < 1e-6 ? num(b.value) : `${num(a.value)}+(${num(b.value - a.value)})*(${c}-${num(a.at)})/${num(span)}`;
    expr = `if(lt(${c},${num(b.at)}),${line},${expr})`;
  }
  return `if(lt(${c},${num(points[0].at)}),${num(points[0].value)},${expr})`;
}

/**
 * ffmpeg filters that blur each box over a picture of `width` by `height`, from `input` to `output`.
 * Each blur's `start` is in the stretch's own time, so it may be below zero for one already showing.
 */
export function blurFilters(blurs: BlurItem[], width: number, height: number, input: string, output: string): string[] {
  if (blurs.length === 0) return [`${input}null${output}`];
  const chains: string[] = [];
  let shown = input;
  blurs.forEach((b, k) => {
    const w = Math.min(even(b.w * width), width - (width % 2));
    const h = Math.min(even(b.h * height), height - (height % 2));
    // The top left corner over time, kept inside the frame.
    const corner = (axis: 'x' | 'y', size: number, frame: number) => {
      const line = lineExpression(b.points.map(p => ({ at: b.start + p.at, value: p[axis] * frame - size / 2 })));
      return `clip(${line},0,${frame - size})`;
    };
    const [x, y] = [corner('x', w, width), corner('y', h, height)];
    const radius = Math.max(1, Math.min(Math.round(b.strength * width), Math.floor(Math.min(w, h) / 2) - 1));
    const chroma = Math.max(1, Math.min(radius, Math.floor(Math.min(w, h) / 4) - 1));
    const oval = b.shape === 'oval'
      ? `,format=yuva420p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(pow((X-W/2)/(W/2),2)+pow((Y-H/2)/(H/2),2),1),255,0)'`
      : '';
    const next = k === blurs.length - 1 ? output : `[blurred${k}]`;
    chains.push(`${shown}split[blurbase${k}][blursrc${k}]`);
    chains.push(`[blursrc${k}]crop=${w}:${h}:'${x}':'${y}',boxblur=lr=${radius}:lp=2:cr=${chroma}:cp=2${oval}[blurbox${k}]`);
    chains.push(`[blurbase${k}][blurbox${k}]overlay=x='${x}':y='${y}':enable='between(t,${num(b.start)},${num(b.start + b.length)})'${next}`);
    shown = next;
  });
  return chains;
}

/** The blurs showing during a stretch of the timeline, with their times made the stretch's own. */
export function blursDuring(blurs: BlurItem[], start: number, end: number): BlurItem[] {
  return blurs.filter(b => b.start < end - 1e-3 && b.start + b.length > start + 1e-3).map(b => ({ ...b, start: b.start - start }));
}
