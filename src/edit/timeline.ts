/**
 * The Edit tab's timeline. Video pieces play one after another with no gaps, so trimming or
 * removing a piece closes the space it leaves. Music sits on its own track at a chosen time.
 * Every function here returns a new timeline and leaves the one it was given alone.
 */

import { DEFAULT_TITLE_S, MIN_TITLE_S, TITLE_TEMPLATES, normaliseStyle, type TitleItem, type TitleStyle } from './titles.ts';
import { DEFAULT_BLUR_S, DEFAULT_STRENGTH, MIN_BLUR_S, normaliseBlur, tidyBlur, type BlurItem } from './blur.ts';
import { normaliseCredit, type Credit } from './music-library.ts';
import { DEFAULT_LOOK, MIN_INSET_S, normaliseInset, tidyInset, type InsetItem } from './insets.ts';
import { DEFAULT_CAPTION_STYLE, MIN_CAPTION_S, speechSpans, tidyCaption, tidyCaptionStyle, type Caption, type CaptionStyle } from './captions.ts';

/** How one piece gives way to the next. The names are ffmpeg's, which draws them in the export. */
export type TransitionKind = 'fade' | 'fadeblack' | 'fadewhite' | 'wipeleft' | 'wiperight' | 'slideleft' | 'slideup' | 'circleopen';

export const TRANSITIONS: { kind: TransitionKind; label: string }[] = [
  { kind: 'fade', label: 'Crossfade' },
  { kind: 'fadeblack', label: 'Dip to black' },
  { kind: 'fadewhite', label: 'Dip to white' },
  { kind: 'wipeleft', label: 'Wipe left' },
  { kind: 'wiperight', label: 'Wipe right' },
  { kind: 'slideleft', label: 'Slide left' },
  { kind: 'slideup', label: 'Slide up' },
  { kind: 'circleopen', label: 'Circle' },
];

export interface Transition {
  kind: TransitionKind;
  /** Seconds the two pieces overlap. It's held shorter if the pieces either side are short. */
  duration: number;
}

/** How much of the frame a piece shows: 1 is all of it, 2 is half as wide, zoomed in. `x` and `y` place the view, 0 at the left or top. */
export interface View {
  zoom: number;
  x: number;
  y: number;
}

/** A piece's framing. With an end, it moves there across the piece: a slow zoom or pan. */
export interface Framing {
  start: View;
  end?: View;
}

export const WHOLE_FRAME: View = { zoom: 1, x: 0.5, y: 0.5 };
export const MAX_ZOOM = 4;

/** How loud a clip's own sound is at one moment in the clip: `at` in seconds of the clip, `gain` from 0 (silent) to 1 (as filmed). */
export interface VolumePoint {
  at: number;
  gain: number;
}

/** A stretch of one clip. The same clip can appear many times, cut into pieces. */
export interface Piece {
  id: string;
  path: string;
  /** Where the piece starts and ends in its clip, in seconds. */
  from: number;
  to: number;
  /** How the piece before gives way to this one. None is a straight cut. */
  transition?: Transition;
  /** Cropped in, and maybe moving. None shows the whole frame. */
  framing?: Framing;
  /** Seconds the picture and sound take to come up from black and silence, and to go back down at the end. */
  fadeIn?: number;
  fadeOut?: number;
  /** The clip's sound drawn up and down, in clip time so the points stay with the moments they belong to. None is as filmed. */
  volume?: VolumePoint[];
  /** False to leave the dials off this piece, for a chat or a cutaway. Otherwise a synced clip shows them. */
  dials?: boolean;
}

/**
 * How long a piece's own fades really last. An end with a transition doesn't fade, as the
 * transition already takes it in or out, and the two fades together fit in the piece.
 */
export function pieceFades(t: Timeline, index: number): { fadeIn: number; fadeOut: number } {
  const piece = t.pieces[index];
  if (!piece) return { fadeIn: 0, fadeOut: 0 };
  const length = pieceLength(piece);
  const fadeIn = transitionLength(t, index) > 0 ? 0 : clamp(piece.fadeIn ?? 0, 0, length);
  const fadeOut = transitionLength(t, index + 1) > 0 ? 0 : clamp(piece.fadeOut ?? 0, 0, length - fadeIn);
  return { fadeIn, fadeOut };
}

/** How far up from black, and from silence, a piece is at a point in its clip, from 0 to 1. */
export function fadeGain(piece: Piece, fades: { fadeIn: number; fadeOut: number }, clipTime: number): number {
  let gain = 1;
  if (fades.fadeIn > 0) gain *= clamp((clipTime - piece.from) / fades.fadeIn, 0, 1);
  if (fades.fadeOut > 0) gain *= clamp((piece.to - clipTime) / fades.fadeOut, 0, 1);
  return gain;
}

/** The volume at a point in the clip, straight lines between the points, and level before the first and after the last. */
export function volumeAt(points: VolumePoint[] | undefined, clipTime: number): number {
  if (!points?.length) return 1;
  if (clipTime <= points[0].at) return points[0].gain;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (clipTime <= b.at) return b.at - a.at < 1e-9 ? b.gain : a.gain + ((b.gain - a.gain) * (clipTime - a.at)) / (b.at - a.at);
  }
  return points.at(-1)!.gain;
}

const tidyPoints = (points: VolumePoint[]) => points
  .filter(p => Number.isFinite(p?.at) && Number.isFinite(p?.gain))
  .map(p => ({ at: Math.max(0, p.at), gain: clamp(p.gain, 0, 1) }))
  .sort((a, b) => a.at - b.at);

/** Sets a piece's fades. Zero or less is no fade. */
export function setPieceFades(t: Timeline, id: string, fades: { fadeIn?: number; fadeOut?: number }): Timeline {
  return {
    ...t,
    pieces: t.pieces.map(p => {
      if (p.id !== id) return p;
      const next: Piece = { ...p, ...fades };
      const length = pieceLength(next);
      for (const key of ['fadeIn', 'fadeOut'] as const) {
        const value = Number(next[key]);
        if (Number.isFinite(value) && value > 0) next[key] = clamp(value, 0, length);
        else delete next[key];
      }
      return next;
    }),
  };
}

/** Sets a piece's volume points, in order. None at all is the sound as filmed. */
/** Shows or hides the dials on one piece. */
export function setPieceDials(t: Timeline, id: string, show: boolean): Timeline {
  return {
    ...t,
    pieces: t.pieces.map(p => {
      if (p.id !== id) return p;
      const { dials: _old, ...rest } = p;
      return show ? rest : { ...rest, dials: false };
    }),
  };
}

export function setVolumePoints(t: Timeline, id: string, points: VolumePoint[]): Timeline {
  return {
    ...t,
    pieces: t.pieces.map(p => {
      if (p.id !== id) return p;
      const { volume: _old, ...rest } = p;
      const tidy = tidyPoints(points);
      return tidy.length ? { ...rest, volume: tidy } : rest;
    }),
  };
}

const tidyView = (v: Partial<View> | undefined): View => ({
  zoom: clamp(Number(v?.zoom) || 1, 1, MAX_ZOOM),
  x: clamp(Number.isFinite(v?.x) ? v!.x! : 0.5, 0, 1),
  y: clamp(Number.isFinite(v?.y) ? v!.y! : 0.5, 0, 1),
});

/** The view at a point in a piece's clip, part way from its start framing to its end one. */
export function viewAt(piece: Piece, clipTime: number): View {
  const framing = piece.framing;
  if (!framing) return WHOLE_FRAME;
  if (!framing.end) return framing.start;
  const p = clamp((clipTime - piece.from) / Math.max(1e-6, piece.to - piece.from), 0, 1);
  const mix = (a: number, b: number) => a + (b - a) * p;
  return { zoom: mix(framing.start.zoom, framing.end.zoom), x: mix(framing.start.x, framing.end.x), y: mix(framing.start.y, framing.end.y) };
}

/** Sets a piece's framing, or clears it with null. A framing showing the whole frame and not moving is no framing at all. */
export function setFraming(t: Timeline, id: string, framing: Framing | null): Timeline {
  return {
    ...t,
    pieces: t.pieces.map(p => {
      if (p.id !== id) return p;
      const { framing: _old, ...rest } = p;
      if (!framing) return rest;
      const start = tidyView(framing.start);
      const end = framing.end ? tidyView(framing.end) : undefined;
      const still = (v: View) => v.zoom === 1;
      return still(start) && (!end || still(end)) ? rest : { ...rest, framing: end ? { start, end } : { start } };
    }),
  };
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
  /** For music found in the app's library: who made it and its licence, for the video's credits. */
  credit?: Credit;
  /** Music that carries on after the last clip, over black, until it ends. Otherwise it fades out with the pictures. */
  runOn?: boolean;
}

/** Music collected for the video, waiting to go on the music track: files added and free music downloaded. */
export interface BinTrack {
  path: string;
  name: string;
  duration: number;
  credit?: Credit;
}

export interface Timeline {
  pieces: Piece[];
  music: MusicItem[];
  /** Voiceovers, recorded or added, on their own track. They edit like music. */
  voice: MusicItem[];
  /** How far the music dips while a voiceover plays, from 0 (not at all) to 1 (silent). */
  duck: number;
  /** Text over the picture, on its own track above it. */
  titles: TitleItem[];
  /** The clips' own sound, 0 to 1. */
  clipVolume: number;
  /** Blurred boxes over the picture, on their own track. */
  blurs: BlurItem[];
  /** Subtitles, found from the clips' speech and corrected by hand, on their own track. */
  captions: Caption[];
  captionStyle: CaptionStyle;
  /** Whether the music also dips while someone in the clips is talking, going by the subtitles. */
  duckSpeech: boolean;
  /** The music bin, newest last. */
  bin: BinTrack[];
  /** Picture in picture: other videos, such as a webcam, in a window over the clips, on their own track. */
  insets: InsetItem[];
}

export const EMPTY_TIMELINE: Timeline = { pieces: [], music: [], voice: [], duck: 0.7, titles: [], clipVolume: 1, blurs: [], captions: [], captionStyle: DEFAULT_CAPTION_STYLE, duckSpeech: false, bin: [], insets: [] };
export const MIN_PIECE_S = 0.2;
export const DEFAULT_FADE_S = 2;
export const DEFAULT_TRANSITION_S = 1;
/** Seconds the music takes to dip before a voiceover and come back after it. */
export const DUCK_RAMP_S = 0.4;
/** A transition can take up to this share of either piece, so the ones at each end of a piece never meet. */
const TRANSITION_SHARE = 0.5;

let counter = 0;
export function newId(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const pieceLength = (p: Piece) => p.to - p.from;
export const musicLength = (m: MusicItem) => m.to - m.from;

/** How long the transition into piece `index` really lasts, after holding it inside both pieces. */
export function transitionLength(t: Timeline, index: number): number {
  const piece = t.pieces[index];
  if (index <= 0 || !piece?.transition) return 0;
  const room = Math.min(pieceLength(t.pieces[index - 1]), pieceLength(piece)) * TRANSITION_SHARE;
  return clamp(piece.transition.duration, 0, room);
}

/** Where each piece starts on the timeline. A transition overlaps it with the end of the piece before. */
export function pieceStarts(t: Timeline): number[] {
  const starts: number[] = [];
  let at = 0;
  t.pieces.forEach((p, i) => {
    at -= transitionLength(t, i);
    starts.push(at);
    at += pieceLength(p);
  });
  return starts;
}

export function videoLength(t: Timeline): number {
  return t.pieces.reduce((sum, p, i) => sum + pieceLength(p) - transitionLength(t, i), 0);
}

/**
 * How long the finished video runs: as long as the pictures, or on over black until music that's
 * been asked to keep playing has finished.
 */
export function duration(t: Timeline): number {
  const pictures = videoLength(t);
  if (t.pieces.length === 0) return pictures;
  return Math.max(pictures, ...t.music.filter(m => m.runOn).map(m => m.start + musicLength(m)));
}

export interface Location {
  index: number;
  piece: Piece;
  /** Where the timeline time falls in the piece's clip. */
  clipTime: number;
  /** Where the piece starts on the timeline. */
  start: number;
}

/**
 * The piece showing at a timeline time. During a transition that's the piece coming in.
 * The very end counts as the last piece's final moment.
 */
export function locate(t: Timeline, time: number): Location | null {
  if (t.pieces.length === 0) return null;
  const starts = pieceStarts(t);
  let i = 0;
  while (i + 1 < t.pieces.length && time >= starts[i + 1]) i++;
  const piece = t.pieces[i];
  return { index: i, piece, start: starts[i], clipTime: clamp(piece.from + time - starts[i], piece.from, piece.to) };
}

/** During a transition: the piece going out, the one coming in, and how far through it is, from 0 to 1. */
export function blendAt(t: Timeline, time: number): { from: Location; to: Location; kind: TransitionKind; progress: number } | null {
  const to = locate(t, time);
  if (!to || to.index === 0) return null;
  const length = transitionLength(t, to.index);
  if (length <= 0 || time >= to.start + length) return null;
  const before = t.pieces[to.index - 1];
  const starts = pieceStarts(t);
  const from: Location = { index: to.index - 1, piece: before, start: starts[to.index - 1], clipTime: clamp(before.from + time - starts[to.index - 1], before.from, before.to) };
  return { from, to, kind: to.piece.transition!.kind, progress: clamp((time - to.start) / length, 0, 1) };
}

/** Sets or clears the transition into a piece. */
export function setTransition(t: Timeline, id: string, transition: Transition | null): Timeline {
  return {
    ...t,
    pieces: t.pieces.map(p => {
      if (p.id !== id) return p;
      const { transition: _old, ...rest } = p;
      return transition ? { ...rest, transition: { kind: transition.kind, duration: Math.max(0, transition.duration) } } : rest;
    }),
  };
}

/** One part of the finished video: a stretch of one piece, or a transition between two. */
export type Section =
  | { kind: 'piece'; index: number; from: number; to: number; start: number }
  | { kind: 'transition'; index: number; transition: TransitionKind; length: number; start: number };

/**
 * The finished video in the order it's made: each piece without the ends it shares with a
 * transition, and each transition, which draws on the pieces either side of it.
 */
export function sections(t: Timeline): Section[] {
  const starts = pieceStarts(t);
  const out: Section[] = [];
  t.pieces.forEach((p, i) => {
    const into = transitionLength(t, i);
    const outOf = transitionLength(t, i + 1);
    if (into > 0) out.push({ kind: 'transition', index: i, transition: p.transition!.kind, length: into, start: starts[i] });
    if (pieceLength(p) - into - outOf > 1e-3) out.push({ kind: 'piece', index: i, from: p.from + into, to: p.to - outOf, start: starts[i] + into });
  });
  return out;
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
  // The new second half starts with a straight cut, as the cut is new.
  const { transition: _kept, fadeIn: _in, ...after } = piece;
  const { fadeOut: _out, ...before } = piece;
  pieces.splice(index, 1, { ...before, to: clipTime }, { ...after, id: newId('p'), from: clipTime });
  return { ...t, pieces };
}

export function removeItem(t: Timeline, id: string): Timeline {
  return { ...t, pieces: t.pieces.filter(p => p.id !== id), music: t.music.filter(m => m.id !== id), voice: t.voice.filter(m => m.id !== id), titles: t.titles.filter(m => m.id !== id), blurs: (t.blurs ?? []).filter(b => b.id !== id), captions: (t.captions ?? []).filter(c => c.id !== id), insets: (t.insets ?? []).filter(i => i.id !== id) };
}

/**
 * Keeps everything lined up with the footage after the pieces change: inserted, removed, moved,
 * trimmed or given a transition. `after` is the changed timeline; its music, voiceovers, titles,
 * blurs and subtitles each move with the moment in the clip they start at, as laid out in `before`.
 * Whatever starts in footage that's gone moves to where it was; blurs and subtitles there, which
 * belong to that footage, go with it. Anything after the last clip moves with the end.
 */
export function follow(before: Timeline, after: Timeline): Timeline {
  if (before.pieces.length === 0 || after.pieces.length === 0) return after;
  const newStarts = pieceStarts(after);
  const oldEnd = videoLength(before);
  const newEnd = videoLength(after);
  const kept = new Map(after.pieces.map((p, i) => [p.id, i]));
  const existed = new Set(before.pieces.map(p => p.id));
  const place = (time: number): { time: number; gone: boolean } => {
    if (time >= oldEnd - 1e-6) return { time: time + newEnd - oldEnd, gone: false };
    const at = locate(before, time)!;
    const { piece, clipTime, index } = at;
    const into = (p: Piece) => clipTime >= p.from - 1e-6 && clipTime < p.to + 1e-6;
    const i = kept.get(piece.id);
    if (i != null && into(after.pieces[i])) return { time: newStarts[i] + clipTime - after.pieces[i].from, gone: false };
    // Cut off its piece by a split: it's in the new piece made from the rest.
    const split = after.pieces.findIndex(p => !existed.has(p.id) && p.path === piece.path && into(p));
    if (split >= 0) return { time: newStarts[split] + clipTime - after.pieces[split].from, gone: false };
    // Trimmed off its piece: to the end of the piece that was trimmed.
    if (i != null) return { time: newStarts[i] + (clipTime < after.pieces[i].from ? 0 : pieceLength(after.pieces[i])), gone: true };
    // Its piece was removed: to where the next piece left now starts.
    const next = before.pieces.slice(index + 1).find(p => kept.has(p.id));
    return { time: next ? newStarts[kept.get(next.id)!] : newEnd, gone: true };
  };
  const moved = <T extends { start: number }>(items: T[]) => items.map(item => ({ ...item, start: Math.max(0, place(item.start).time) }));
  const footage = <T extends { start: number }>(items: T[]) => items.flatMap(item => {
    const to = place(item.start);
    return to.gone ? [] : [{ ...item, start: Math.max(0, to.time) }];
  });
  return { ...after, music: moved(after.music), voice: moved(after.voice), titles: moved(after.titles), blurs: footage(after.blurs ?? []), captions: footage(after.captions ?? []), insets: moved(after.insets ?? []) };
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

export function addMusic(t: Timeline, file: { path: string; name: string; duration: number; credit?: Credit }, start: number): Timeline {
  const item: MusicItem = {
    id: newId('m'), path: file.path, name: file.name, duration: file.duration, start: Math.max(0, start),
    from: 0, to: file.duration, volume: 0.8, fadeIn: DEFAULT_FADE_S, fadeOut: DEFAULT_FADE_S,
    ...(file.credit ? { credit: file.credit } : {}),
  };
  return { ...t, music: [...t.music, item] };
}

/** Puts music in the bin. A file already there is kept where it is, gaining a credit if it had none. */
export function addToBin(t: Timeline, tracks: BinTrack[]): Timeline {
  const bin = [...(t.bin ?? [])];
  for (const track of tracks) {
    const at = bin.findIndex(b => b.path === track.path);
    const kept: BinTrack = { path: track.path, name: track.name, duration: track.duration, ...(track.credit ? { credit: track.credit } : {}) };
    if (at < 0) bin.push(kept);
    else if (!bin[at].credit && track.credit) bin[at] = { ...bin[at], credit: track.credit };
  }
  return { ...t, bin };
}

/** Takes music out of the bin. Anything of it already on the music track stays. */
export function removeFromBin(t: Timeline, path: string): Timeline {
  return { ...t, bin: (t.bin ?? []).filter(b => b.path !== path) };
}

/** Music and voiceovers edit the same way, so these find the item on whichever track it's on. */
function onAudio(t: Timeline, id: string, change: (m: MusicItem) => MusicItem): Timeline {
  const apply = (items: MusicItem[]) => items.map(m => (m.id === id ? change(m) : m));
  return { ...t, music: apply(t.music), voice: apply(t.voice) };
}

export function changeMusic(t: Timeline, id: string, change: Partial<Omit<MusicItem, 'id' | 'path' | 'duration'>>): Timeline {
  return onAudio(t, id, m => tidyMusic({ ...m, ...change }));
}

/** A voiceover at full volume, with no fades, so the first word isn't lost. */
export function addVoice(t: Timeline, file: { path: string; name: string; duration: number }, start: number): Timeline {
  const item: MusicItem = {
    id: newId('v'), path: file.path, name: file.name, duration: file.duration, start: Math.max(0, start),
    from: 0, to: file.duration, volume: 1, fadeIn: 0, fadeOut: 0,
  };
  return { ...t, voice: [...t.voice, item] };
}

/** How much of the music's volume is left at a time, as it dips under any voiceover playing then. */
export function duckGain(t: Timeline, time: number): number {
  if (t.duck <= 0) return 1;
  let under = 0;
  for (const s of duckSpans(t)) {
    const rampIn = clamp((time - (s.start - DUCK_RAMP_S)) / DUCK_RAMP_S, 0, 1);
    const rampOut = clamp((s.end + DUCK_RAMP_S - time) / DUCK_RAMP_S, 0, 1);
    under = Math.max(under, Math.min(rampIn, rampOut));
  }
  return 1 - t.duck * under;
}

export type Span = { start: number; end: number };

/** Joins stretches that overlap or nearly touch, so ramps between them never meet. Sorted, none overlapping. */
export function joinSpans(spans: Span[], gap = DUCK_RAMP_S * 2): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && s.start - last.end <= gap) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** Where the music dips: under each voiceover and, if asked, while people in the clips talk. */
export function duckSpans(t: Timeline): Span[] {
  const voice = t.voice.map(v => ({ start: v.start, end: v.start + musicLength(v) }));
  return joinSpans([...voice, ...(t.duckSpeech ? speechSpans(t.captions ?? []) : [])]);
}

/** The credits for the music heard in the finished video, each once. */
export function musicCredits(t: Timeline): Credit[] {
  const end = duration(t);
  return t.music.filter(m => m.credit && m.start < end).map(m => m.credit!);
}

/** Replaces every subtitle, as finding speech again does. */
export function setCaptions(t: Timeline, captions: Caption[]): Timeline {
  return { ...t, captions: captions.map(tidyCaption) };
}

/** A blank subtitle to type into, a couple of seconds long. */
export function addCaption(t: Timeline, start: number, text = ''): Timeline {
  return { ...t, captions: [...(t.captions ?? []), tidyCaption({ id: newId('c'), start, length: 2.5, text })] };
}

export function changeCaption(t: Timeline, id: string, change: Partial<Omit<Caption, 'id'>>): Timeline {
  return { ...t, captions: (t.captions ?? []).map(c => (c.id === id ? tidyCaption({ ...c, ...change }) : c)) };
}

/** Moves one end of a subtitle. Moving the start keeps the end where it was. */
export function trimCaption(t: Timeline, id: string, edge: 'from' | 'to', timelineTime: number): Timeline {
  return {
    ...t,
    captions: (t.captions ?? []).map(c => {
      if (c.id !== id) return c;
      const end = c.start + c.length;
      if (edge === 'to') return tidyCaption({ ...c, length: timelineTime - c.start });
      const start = clamp(timelineTime, 0, end - MIN_CAPTION_S);
      return tidyCaption({ ...c, start, length: end - start });
    }),
  };
}

export function setCaptionStyle(t: Timeline, change: Partial<CaptionStyle>): Timeline {
  return { ...t, captionStyle: tidyCaptionStyle({ ...(t.captionStyle ?? DEFAULT_CAPTION_STYLE), ...change }) };
}

/**
 * Trims music from either end. The start edge keeps the rest of the song where it was,
 * the way dragging the front of a block works in any editor.
 */
export function trimMusic(t: Timeline, id: string, edge: 'from' | 'to', timelineTime: number): Timeline {
  return onAudio(t, id, m => {
    if (edge === 'to') return tidyMusic({ ...m, to: m.from + timelineTime - m.start });
    const from = clamp(m.from + timelineTime - m.start, Math.max(0, m.from - m.start), m.to - MIN_PIECE_S);
    return tidyMusic({ ...m, from, start: m.start + from - m.from });
  });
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

/** Puts a copy of a title at `start`, with its own id, words, timing and look. */
export function pasteTitle(t: Timeline, copy: TitleItem, start: number): Timeline {
  const item: TitleItem = { ...copy, id: newId('t'), start: Math.max(0, start), style: { ...copy.style } };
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

/** A blur in the middle of the frame, about the size of a face close up. */
export function addBlur(t: Timeline, start: number): Timeline {
  const item = tidyBlur({ id: newId('b'), start, length: DEFAULT_BLUR_S, w: 0.14, h: 0.24, shape: 'oval', strength: DEFAULT_STRENGTH, points: [{ at: 0, x: 0.5, y: 0.45 }] });
  return { ...t, blurs: [...(t.blurs ?? []), item] };
}

export function changeBlur(t: Timeline, id: string, change: Partial<Omit<BlurItem, 'id'>>): Timeline {
  return { ...t, blurs: (t.blurs ?? []).map(b => (b.id === id ? tidyBlur({ ...b, ...change }) : b)) };
}

/** Moves one end of a blur. Moving the start keeps its end, and keeps each position at the same moment of the video. */
export function trimBlur(t: Timeline, id: string, edge: 'from' | 'to', timelineTime: number): Timeline {
  return {
    ...t,
    blurs: (t.blurs ?? []).map(b => {
      if (b.id !== id) return b;
      const end = b.start + b.length;
      if (edge === 'to') return tidyBlur({ ...b, length: timelineTime - b.start });
      const start = clamp(timelineTime, 0, end - MIN_BLUR_S);
      const shift = start - b.start;
      return tidyBlur({ ...b, start, length: end - start, points: b.points.map(p => ({ ...p, at: p.at - shift })) });
    }),
  };
}

function tidyTitle(m: TitleItem): TitleItem {
  return { ...m, start: Math.max(0, m.start), length: Math.max(MIN_TITLE_S, m.length) };
}

/** How loud a music item is at a timeline time, with its fades, or 0 if it isn't playing. */
export function musicGain(m: MusicItem, time: number, videoEnd = Infinity): number {
  const into = time - m.start;
  const length = musicLength(m);
  if (into < 0 || into >= length) return 0;
  let gain = m.volume;
  if (m.fadeIn > 0 && into < m.fadeIn) gain *= into / m.fadeIn;
  if (m.fadeOut > 0 && length - into < m.fadeOut) gain *= (length - into) / m.fadeOut;
  const ending = endFade(m, videoEnd);
  if (ending > 0 && time > videoEnd - ending) gain *= Math.max(0, (videoEnd - time) / ending);
  return gain;
}

/**
 * Music still playing when the video ends fades out with it, rather than stopping mid-note.
 * Returns how long that fade lasts, or 0 for music that ends in time anyway.
 */
export function endFade(m: MusicItem, videoEnd: number): number {
  if (!Number.isFinite(videoEnd) || m.start + musicLength(m) <= videoEnd + 1e-3) return 0;
  return Math.max(0, Math.min(Math.max(m.fadeOut, DEFAULT_FADE_S), videoEnd - m.start));
}

/** Puts a video in a window over the clips, from `start`, with the look given or a webcam in the corner. */
export function addInset(t: Timeline, file: { path: string; name: string; duration: number }, start: number, look: Partial<InsetItem> = {}): Timeline {
  const item = tidyInset({ ...DEFAULT_LOOK, ...look, id: newId('i'), path: file.path, name: file.name, duration: file.duration, start: Math.max(0, start), from: 0, to: file.duration });
  return { ...t, insets: [...(t.insets ?? []), item] };
}

export function changeInset(t: Timeline, id: string, change: Partial<Omit<InsetItem, 'id' | 'path' | 'duration'>>): Timeline {
  return { ...t, insets: (t.insets ?? []).map(i => (i.id === id ? tidyInset({ ...i, ...change }) : i)) };
}

/** Trims an inset from either end, as music trims: the start edge keeps the rest where it was. */
export function trimInset(t: Timeline, id: string, edge: 'from' | 'to', timelineTime: number): Timeline {
  return {
    ...t,
    insets: (t.insets ?? []).map(i => {
      if (i.id !== id) return i;
      if (edge === 'to') return tidyInset({ ...i, to: i.from + timelineTime - i.start });
      const from = clamp(i.from + timelineTime - i.start, Math.max(0, i.from - i.start), i.to - MIN_INSET_S);
      return tidyInset({ ...i, from, start: i.start + from - i.from });
    }),
  };
}

/** Accepts a saved timeline, dropping anything that doesn't make sense rather than refusing the project. */
export function normaliseTimeline(raw: unknown): Timeline {
  const t = raw as Partial<Timeline> | null | undefined;
  if (!t || typeof t !== 'object') return { ...EMPTY_TIMELINE };
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const pieces = (Array.isArray(t.pieces) ? t.pieces : [])
    .filter(p => p && typeof p.path === 'string' && finite(p.from) && finite(p.to) && p.to - p.from > 0)
    .map(p => {
      const piece: Piece = { id: String(p.id || newId('p')), path: p.path, from: Math.max(0, p.from), to: p.to };
      const known = TRANSITIONS.some(x => x.kind === p.transition?.kind);
      const withTransition = known && finite(p.transition?.duration) ? { ...piece, transition: { kind: p.transition!.kind, duration: Math.max(0, p.transition!.duration) } } : piece;
      const framed: Piece = p.framing?.start ? { ...withTransition, framing: p.framing.end ? { start: tidyView(p.framing.start), end: tidyView(p.framing.end) } : { start: tidyView(p.framing.start) } } : withTransition;
      if (finite(p.fadeIn) && p.fadeIn > 0) framed.fadeIn = p.fadeIn;
      if (finite(p.fadeOut) && p.fadeOut > 0) framed.fadeOut = p.fadeOut;
      const points = Array.isArray(p.volume) ? tidyPoints(p.volume) : [];
      if (points.length) framed.volume = points;
      if (p.dials === false) framed.dials = false;
      return framed;
    });
  const audio = (items: unknown, prefix: string, volume: number) => (Array.isArray(items) ? items as Partial<MusicItem>[] : [])
    .filter(m => m && typeof m.path === 'string' && finite(m.duration) && m.duration > 0)
    .map(m => tidyMusic({
      id: String(m.id || newId(prefix)), path: m.path!, name: String(m.name ?? m.path!.split(/[\\/]/).pop()), duration: m.duration!,
      start: finite(m.start) ? m.start : 0, from: finite(m.from) ? m.from : 0, to: finite(m.to) ? m.to : m.duration!,
      volume: finite(m.volume) ? m.volume : volume, fadeIn: finite(m.fadeIn) ? m.fadeIn : 0, fadeOut: finite(m.fadeOut) ? m.fadeOut : 0,
      ...(normaliseCredit(m.credit) ? { credit: normaliseCredit(m.credit) } : {}),
      ...(m.runOn === true ? { runOn: true } : {}),
    }));
  const music = audio(t.music, 'm', 0.8);
  const voice = audio(t.voice, 'v', 1);
  const titles = (Array.isArray(t.titles) ? t.titles : [])
    .filter(m => m && finite(m.start) && finite(m.length))
    .map(m => tidyTitle({
      id: String(m.id || newId('t')), start: m.start, length: m.length, text: String(m.text ?? ''), subtitle: String(m.subtitle ?? ''), style: normaliseStyle(m.style),
    }));
  const blurs = (Array.isArray(t.blurs) ? t.blurs : []).flatMap(b => normaliseBlur(b, newId('b')) ?? []);
  const captions = (Array.isArray(t.captions) ? t.captions : [])
    .filter(c => c && finite(c.start) && finite(c.length))
    .map(c => tidyCaption({ id: String(c.id || newId('c')), start: c.start, length: c.length, text: String(c.text ?? '') }));
  return {
    pieces, music, voice, duck: finite(t.duck) ? clamp(t.duck, 0, 1) : EMPTY_TIMELINE.duck, titles, clipVolume: finite(t.clipVolume) ? clamp(t.clipVolume, 0, 1) : 1, blurs,
    captions, captionStyle: tidyCaptionStyle(t.captionStyle), duckSpeech: t.duckSpeech === true,
    bin: (Array.isArray(t.bin) ? t.bin as Partial<BinTrack>[] : [])
      .filter(b => b && typeof b.path === 'string' && finite(b.duration) && b.duration > 0)
      .map(b => ({
        path: b.path!, name: String(b.name ?? b.path!.split(/[\\/]/).pop()), duration: b.duration!,
        ...(normaliseCredit(b.credit) ? { credit: normaliseCredit(b.credit) } : {}),
      })),
    insets: (Array.isArray(t.insets) ? t.insets : []).flatMap(i => normaliseInset(i, newId('i')) ?? []),
  };
}
