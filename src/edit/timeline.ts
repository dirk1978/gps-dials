/**
 * The Edit tab's timeline. Video pieces play one after another with no gaps, so trimming or
 * removing a piece closes the space it leaves. Music sits on its own track at a chosen time.
 * Every function here returns a new timeline and leaves the one it was given alone.
 */

import { DEFAULT_TITLE_S, MIN_TITLE_S, TITLE_TEMPLATES, normaliseStyle, type TitleItem, type TitleStyle } from './titles.ts';

/** A stretch of one clip. The same clip can appear many times, cut into pieces. */
export interface Piece {
  id: string;
  path: string;
  /** Where the piece starts and ends in its clip, in seconds. */
  from: number;
  to: number;
}

export interface MusicItem {
  id: string;
  path: string;
  name: string;
  /** Length of the whole audio file, so trims can't run past it. */
  duration: number;
  /** Where it starts on the timeline. */
  start: number;
  /** The stretch of the file that's used. */
  from: number;
  to: number;
  /** 0 to 1. */
  volume: number;
  fadeIn: number;
  fadeOut: number;
}

export interface Timeline {
  pieces: Piece[];
  music: MusicItem[];
  /** Text over the picture, on its own track above it. */
  titles: TitleItem[];
  /** The clips' own sound, 0 to 1. */
  clipVolume: number;
}

export const EMPTY_TIMELINE: Timeline = { pieces: [], music: [], titles: [], clipVolume: 1 };
export const MIN_PIECE_S = 0.2;
export const DEFAULT_FADE_S = 2;

let counter = 0;
export function newId(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const pieceLength = (p: Piece) => p.to - p.from;
export const musicLength = (m: MusicItem) => m.to - m.from;

/** Where each piece starts on the timeline. */
export function pieceStarts(t: Timeline): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const p of t.pieces) {
    starts.push(at);
    at += pieceLength(p);
  }
  return starts;
}

export function videoLength(t: Timeline): number {
  return t.pieces.reduce((sum, p) => sum + pieceLength(p), 0);
}

/** The finished video runs as long as the pictures. Music past the end is cut off. */
export const duration = videoLength;

export interface Location {
  index: number;
  piece: Piece;
  /** Where the timeline time falls in the piece's clip. */
  clipTime: number;
  /** Where the piece starts on the timeline. */
  start: number;
}

/** The piece showing at a timeline time. The very end counts as the last piece's final moment. */
export function locate(t: Timeline, time: number): Location | null {
  if (t.pieces.length === 0) return null;
  const starts = pieceStarts(t);
  for (let i = 0; i < t.pieces.length; i++) {
    const end = starts[i] + pieceLength(t.pieces[i]);
    if (time < end || i === t.pieces.length - 1) {
      const piece = t.pieces[i];
      return { index: i, piece, start: starts[i], clipTime: clamp(piece.from + time - starts[i], piece.from, piece.to) };
    }
  }
  return null;
}

export function addPieces(t: Timeline, added: Omit<Piece, 'id'>[], at = t.pieces.length): Timeline {
  const pieces = [...t.pieces];
  pieces.splice(clamp(at, 0, pieces.length), 0, ...added.map(p => ({ ...p, id: newId('p') })));
  return { ...t, pieces };
}

/** Cuts the piece under the time in two. Too close to either end does nothing. */
export function splitAt(t: Timeline, time: number): Timeline {
  const at = locate(t, time);
  if (!at) return t;
  const { piece, clipTime, index } = at;
  if (clipTime - piece.from < MIN_PIECE_S || piece.to - clipTime < MIN_PIECE_S) return t;
  const pieces = [...t.pieces];
  pieces.splice(index, 1, { ...piece, to: clipTime }, { ...piece, id: newId('p'), from: clipTime });
  return { ...t, pieces };
}

export function removeItem(t: Timeline, id: string): Timeline {
  return { ...t, pieces: t.pieces.filter(p => p.id !== id), music: t.music.filter(m => m.id !== id), titles: t.titles.filter(m => m.id !== id) };
}

/** Moves a piece so it ends up at `to` in the list as it is after the piece is taken out. */
export function movePiece(t: Timeline, id: string, to: number): Timeline {
  const from = t.pieces.findIndex(p => p.id === id);
  if (from < 0) return t;
  const pieces = [...t.pieces];
  const [piece] = pieces.splice(from, 1);
  pieces.splice(clamp(to, 0, pieces.length), 0, piece);
  return { ...t, pieces };
}

/** Moves one edge of a piece to a new point in its clip, within the clip and keeping a minimum length. */
export function trimPiece(t: Timeline, id: string, edge: 'from' | 'to', clipTime: number, clipDuration: number): Timeline {
  return {
    ...t,
    pieces: t.pieces.map(p => {
      if (p.id !== id) return p;
      return edge === 'from'
        ? { ...p, from: clamp(clipTime, 0, p.to - MIN_PIECE_S) }
        : { ...p, to: clamp(clipTime, p.from + MIN_PIECE_S, clipDuration) };
    }),
  };
}

export function addMusic(t: Timeline, file: { path: string; name: string; duration: number }, start: number): Timeline {
  const item: MusicItem = {
    id: newId('m'), path: file.path, name: file.name, duration: file.duration, start: Math.max(0, start),
    from: 0, to: file.duration, volume: 0.8, fadeIn: DEFAULT_FADE_S, fadeOut: DEFAULT_FADE_S,
  };
  return { ...t, music: [...t.music, item] };
}

export function changeMusic(t: Timeline, id: string, change: Partial<Omit<MusicItem, 'id' | 'path' | 'duration'>>): Timeline {
  return { ...t, music: t.music.map(m => (m.id === id ? tidyMusic({ ...m, ...change }) : m)) };
}

/**
 * Trims music from either end. The start edge keeps the rest of the song where it was,
 * the way dragging the front of a block works in any editor.
 */
export function trimMusic(t: Timeline, id: string, edge: 'from' | 'to', timelineTime: number): Timeline {
  return {
    ...t,
    music: t.music.map(m => {
      if (m.id !== id) return m;
      if (edge === 'to') return tidyMusic({ ...m, to: m.from + timelineTime - m.start });
      const from = clamp(m.from + timelineTime - m.start, Math.max(0, m.from - m.start), m.to - MIN_PIECE_S);
      return tidyMusic({ ...m, from, start: m.start + from - m.from });
    }),
  };
}

function tidyMusic(m: MusicItem): MusicItem {
  const from = clamp(m.from, 0, Math.max(0, m.duration - MIN_PIECE_S));
  const to = clamp(m.to, from + MIN_PIECE_S, m.duration);
  const length = to - from;
  const fadeIn = clamp(m.fadeIn, 0, length);
  return { ...m, from, to, start: Math.max(0, m.start), volume: clamp(m.volume, 0, 1), fadeIn, fadeOut: clamp(m.fadeOut, 0, length - fadeIn) };
}

export function addTitle(t: Timeline, start: number, style: TitleStyle = TITLE_TEMPLATES[0], text = 'Your title'): Timeline {
  const item: TitleItem = { id: newId('t'), start: Math.max(0, start), length: DEFAULT_TITLE_S, text, subtitle: '', style: { ...style } };
  return { ...t, titles: [...t.titles, item] };
}

export function changeTitle(t: Timeline, id: string, change: Partial<Omit<TitleItem, 'id'>>): Timeline {
  return { ...t, titles: t.titles.map(m => (m.id === id ? tidyTitle({ ...m, ...change, style: { ...m.style, ...change.style } }) : m)) };
}

/** Moves one end of a title. Moving the start keeps the end where it was. */
export function trimTitle(t: Timeline, id: string, edge: 'from' | 'to', timelineTime: number): Timeline {
  return {
    ...t,
    titles: t.titles.map(m => {
      if (m.id !== id) return m;
      const end = m.start + m.length;
      if (edge === 'to') return tidyTitle({ ...m, length: timelineTime - m.start });
      const start = clamp(timelineTime, 0, end - MIN_TITLE_S);
      return tidyTitle({ ...m, start, length: end - start });
    }),
  };
}

function tidyTitle(m: TitleItem): TitleItem {
  return { ...m, start: Math.max(0, m.start), length: Math.max(MIN_TITLE_S, m.length) };
}

/** How loud a music item is at a timeline time, with its fades, or 0 if it isn't playing. */
export function musicGain(m: MusicItem, time: number): number {
  const into = time - m.start;
  const length = musicLength(m);
  if (into < 0 || into >= length) return 0;
  let gain = m.volume;
  if (m.fadeIn > 0 && into < m.fadeIn) gain *= into / m.fadeIn;
  if (m.fadeOut > 0 && length - into < m.fadeOut) gain *= (length - into) / m.fadeOut;
  return gain;
}

/** Accepts a saved timeline, dropping anything that doesn't make sense rather than refusing the project. */
export function normaliseTimeline(raw: unknown): Timeline {
  const t = raw as Partial<Timeline> | null | undefined;
  if (!t || typeof t !== 'object') return { ...EMPTY_TIMELINE };
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const pieces = (Array.isArray(t.pieces) ? t.pieces : [])
    .filter(p => p && typeof p.path === 'string' && finite(p.from) && finite(p.to) && p.to - p.from > 0)
    .map(p => ({ id: String(p.id || newId('p')), path: p.path, from: Math.max(0, p.from), to: p.to }));
  const music = (Array.isArray(t.music) ? t.music : [])
    .filter(m => m && typeof m.path === 'string' && finite(m.duration) && m.duration > 0)
    .map(m => tidyMusic({
      id: String(m.id || newId('m')), path: m.path, name: String(m.name ?? m.path.split(/[\\/]/).pop()), duration: m.duration,
      start: finite(m.start) ? m.start : 0, from: finite(m.from) ? m.from : 0, to: finite(m.to) ? m.to : m.duration,
      volume: finite(m.volume) ? m.volume : 0.8, fadeIn: finite(m.fadeIn) ? m.fadeIn : 0, fadeOut: finite(m.fadeOut) ? m.fadeOut : 0,
    }));
  const titles = (Array.isArray(t.titles) ? t.titles : [])
    .filter(m => m && finite(m.start) && finite(m.length))
    .map(m => tidyTitle({
      id: String(m.id || newId('t')), start: m.start, length: m.length, text: String(m.text ?? ''), subtitle: String(m.subtitle ?? ''), style: normaliseStyle(m.style),
    }));
  return { pieces, music, titles, clipVolume: finite(t.clipVolume) ? clamp(t.clipVolume, 0, 1) : 1 };
}
