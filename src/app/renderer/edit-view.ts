import {
  DEFAULT_TRANSITION_S, EMPTY_TIMELINE, TRANSITIONS, addMusic, addPieces, addTitle, addVoice, pasteTitle, addBlur, changeBlur, trimBlur, pieceFades, fadeGain, volumeAt, setPieceFades, setPieceDials, setVolumePoints, type VolumePoint, duckGain, blendAt, changeMusic, changeTitle, duration, locate, movePiece, musicGain, musicLength,
  MAX_ZOOM, WHOLE_FRAME, videoLength, pieceLength, pieceStarts, removeItem, setFraming, setTransition, splitAt, transitionLength, trimMusic, trimPiece, trimTitle, viewAt,
  type Framing, type View, addCaption, changeCaption, trimCaption, setCaptions, setCaptionStyle, newId,
  type MusicItem, type Piece, type Timeline, type TransitionKind, addToBin, removeFromBin, follow, type BinTrack,
  addInset, changeInset, trimInset,
} from '../../edit/timeline.ts';
import { INSET_ASPECTS, INSET_SHAPES, MAX_INSET_ZOOM, insetBox, insetCrop, insetFrame, insetLength, type InsetItem } from '../../edit/insets.ts';
import { blurAt, placeBlur, type BlurItem } from '../../edit/blur.ts';
import { creditFor, creditLine, licenceLabel, type Credit, type LibraryKind, type LibraryLength, type LibrarySearch, type LibrarySource, type LibrarySpeed, type LibraryVocals, type LibraryTrack } from '../../edit/music-library.ts';
import { DEFAULT_CAPTION_STYLE, captionAt, captionBand, captionsFromSpeech, drawCaption, type Caption, type CaptionCtx, type SpeechLine } from '../../edit/captions.ts';
import { TITLE_TEMPLATES, drawTitle, type Picture, type TitleCtx, type TitleItem, type TitleStyle } from '../../edit/titles.ts';
import { FONTS } from '../../overlay/template.ts';

export interface BinClip {
  path: string;
  name: string;
  duration: number;
  clockTime: number;
}

/** What the player needs to show a clip: its preview copy and which way up it goes. */
export interface PreviewClip {
  url: string;
  fps: number;
  duration: number;
  rotation: number;
}

export interface AudioFile {
  path: string;
  name: string;
  duration: number;
  url: string;
}

export interface EditHost {
  clips(): BinClip[];
  preview(path: string): Promise<PreviewClip>;
  loadAudio(path: string): Promise<AudioFile>;
  /** Music files to add, several at once if wanted. */
  pickAudio(): Promise<string[]>;
  pathForFile(file: File): string;
  onProxyProgress(listener: (fraction: number, clip: string) => void): void;
  edited(): void;
  status(text: string): void;
  clock(seconds: number, tenths?: boolean): string;
  /** Saves a recorded voiceover, kept near the clip given, and returns where it went. */
  saveRecording(audio: ArrayBuffer, near: string | null): Promise<string>;
  /** Frames along a whole clip, side by side in one picture, for its pieces on the timeline. */
  strip(path: string, rotation: number): Promise<{ url: string; frames: number; aspect: number }>;
  /** How loud a sound file is across its length, from 0 to 1. */
  waveform(path: string): Promise<number[]>;
  /** Draws a synced clip's dials at a moment in it. Returns false for a clip that isn't synced. */
  drawDials(ctx: CanvasRenderingContext2D, width: number, height: number, clip: string, clipTime: number): boolean;
  titleStyles(): Promise<TitleStyle[]>;
  saveTitleStyle(style: TitleStyle): Promise<TitleStyle[]>;
  deleteTitleStyle(name: string): Promise<TitleStyle[]>;
  /** Whether speech can be found here, and the models for it, downloaded or not. */
  speechModels(): Promise<{ supported: boolean; models: { id: string; label: string; mb: number; have: boolean }[] }>;
  /** What each clip says, in its own time. Downloads the model first if it's needed. */
  findSpeech(clips: string[], options: { model: string; language: string }): Promise<Record<string, SpeechLine[]>>;
  cancelSpeech(): Promise<void>;
  /** Free music from Openverse: a page of tracks for a search. */
  librarySearch(search: LibrarySearch): Promise<{ tracks: LibraryTrack[]; pages: number; count: number }>;
  /** Where a found track can be played from, as a preview. */
  libraryPreview(id: string): Promise<string | null>;
  /** Downloads a found track, kept beside the clip given, and returns where it went. */
  libraryDownload(id: string, near: string | null): Promise<string>;
  onSpeechProgress(listener: (progress: { stage: 'download'; fraction: number } | { stage: 'listen'; clip: number; count: number; fraction: number }) => void): void;
  /** Video files to add to the clips, such as a screen or webcam recording from somewhere else. */
  pickVideos(): Promise<string[]>;
  /** Puts video files in the list of clips, and returns them as listed. */
  addVideos(paths: string[]): Promise<BinClip[]>;
  /** Opens the screen recorder. It calls back with the files it made once you stop. */
  recordScreen(done: (made: { screen: string; webcam: string | null }) => void): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const CLIP_TYPE = 'application/x-gpsdials-clip';
const MUSIC_TYPE = 'application/x-gpsdials-music';
const AUDIO_FILE = /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i;
const DRAG_START_PX = 4;
/** Pixels of dragging along the ruler that double or halve the zoom. */
const ZOOM_DRAG_PX = 120;
/** Height of the clip sound waveform along the bottom of each piece. */
const CLIP_WAVE_PX = 36;
/** How close, in pixels, a click must be to a volume point to grab it rather than add one. */
const POINT_GRAB_PX = 7;
const DOUBLE_CLICK_MS = 450;
/** Widest a single waveform canvas is drawn, and the most pixels a whole waveform gets, however far in you zoom. */
const WAVE_TILE_PX = 4000;
const WAVE_MAX_PX = 160000;
const EDGE_PX = 8;
const MIN_PPS = 0.5;
const MAX_PPS = 400;
/** Music further out of step with the picture than this is put back in step. */
const MUSIC_DRIFT_S = 0.15;
/** How far a playing clip's picture can drift from the playback clock before it's moved to catch up. */
const VIDEO_DRIFT_S = 0.25;
const HISTORY_LIMIT = 200;
const TICK_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];

/** How far through a dip to black or white the old piece is gone, as ffmpeg's export draws it. */
const DIP_OUT = 0.2;

const nameOf = (path: string) => path.split(/[\\/]/).pop()!;
const smoothstep = (low: number, high: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - low) / (high - low)));
  return t * t * (3 - 2 * t);
};
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Each clip keeps one colour wherever its pieces end up. */
function hue(path: string): number {
  let h = 0;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

type Drag =
  | { kind: 'piece-move'; id: string; startX: number; moved: boolean; base: Timeline }
  | { kind: 'piece-trim'; id: string; edge: 'from' | 'to'; startX: number; base: Timeline; original: number }
  | { kind: 'music-move'; id: string; startX: number; moved: boolean; base: Timeline; original: number }
  | { kind: 'music-trim'; id: string; edge: 'from' | 'to'; base: Timeline }
  | { kind: 'title-move'; id: string; startX: number; moved: boolean; base: Timeline; original: number }
  | { kind: 'title-trim'; id: string; edge: 'from' | 'to'; base: Timeline }
  | { kind: 'seek' }
  | { kind: 'blur-move'; id: string; startX: number; moved: boolean; base: Timeline; original: number }
  | { kind: 'blur-trim'; id: string; edge: 'from' | 'to'; base: Timeline }
  | { kind: 'caption-move'; id: string; startX: number; moved: boolean; base: Timeline; original: number }
  | { kind: 'caption-trim'; id: string; edge: 'from' | 'to'; base: Timeline }
  | { kind: 'inset-move'; id: string; startX: number; moved: boolean; base: Timeline; original: number }
  | { kind: 'inset-trim'; id: string; edge: 'from' | 'to'; base: Timeline }
  | { kind: 'fade'; id: string; which: 'in' | 'out'; base: Timeline }
  | { kind: 'volume'; id: string; index: number; base: Timeline }
  | { kind: 'zoom'; startX: number; startPps: number; anchor: number; moved: boolean };

export function createEditView(host: EditHost) {
  let timeline: Timeline = { ...EMPTY_TIMELINE };
  let past: Timeline[] = [];
  let future: Timeline[] = [];
  let selected: string | null = null;
  let time = 0;
  let playing = false;
  let visible = false;
  /** Pixels per second on the timeline. */
  let pps = 10;
  let fitted = false;
  let drag: Drag | null = null;
  let dropIndex: number | null = null;

  const videoHint = $('edit-video-hint');
  const musicHint = $('edit-music-hint');
  const titleHint = $('edit-title-hint');
  const voiceHint = $('edit-voice-hint');
  const blurHint = $('edit-blur-hint');
  const captionHint = $('edit-caption-hint');
  const insetHint = $('edit-inset-hint');
  let recorder: MediaRecorder | null = null;
  /** Your own title templates, saved for every project. */
  let myStyles: TitleStyle[] = [];
  /** The look the next title starts with: the last one chosen. */
  let lastStyle: TitleStyle = TITLE_TEMPLATES[0];
  const logos = new Map<string, HTMLImageElement>();
  const strips = new Map<string, { url: string; frames: number; aspect: number } | null>();
  const waves = new Map<string, number[] | null>();
  /** Waveforms already drawn, and the redraw of the timeline each was last used in, so one is never put in two places. */
  const drawnWaves = new Map<string, { row: HTMLElement; used: number }>();
  let redraws = 0;

  /** Asks for a clip's frames once its preview is ready, and shows them when they arrive. */
  function wantStrip(path: string): void {
    const preview = previews.get(path);
    if (!preview || strips.has(path)) return;
    strips.set(path, null);
    host.strip(path, preview.rotation).then(strip => {
      strips.set(path, strip);
      render();
    }, () => {});
  }

  function wantWave(path: string): void {
    if (waves.has(path)) return;
    waves.set(path, null);
    host.waveform(path).then(wave => {
      waves.set(path, wave);
      render();
    }, () => {});
  }
  const players = [$<HTMLVideoElement>('edit-video-a'), $<HTMLVideoElement>('edit-video-b')];
  let active = 0;
  const layers = players.map(p => p.parentElement as HTMLElement);
  /** The piece the active player is showing while playing. */
  let playingIndex = -1;
  const previews = new Map<string, PreviewClip>();
  const preparing = new Map<string, Promise<PreviewClip | null>>();
  let queue: Promise<unknown> = Promise.resolve();
  const sounds = new Map<string, HTMLAudioElement>();
  const audioUrls = new Map<string, string>();

  // ---- History ----

  function commit(next: Timeline, base = timeline): void {
    past = [...past.slice(-HISTORY_LIMIT + 1), base];
    future = [];
    timeline = next;
    changed();
  }

  function changed(): void {
    // The pieces may have moved under the player, so it starts again from where it is.
    if (playing) pause();
    time = clamp(time, 0, duration(timeline));
    const known = (id: string) => timeline.pieces.some(p => p.id === id) || timeline.music.some(m => m.id === id) || timeline.voice.some(m => m.id === id) || timeline.titles.some(m => m.id === id) || timeline.blurs.some(b => b.id === id) || timeline.captions.some(c => c.id === id) || timeline.insets.some(i => i.id === id);
    if (selected && !known(selected.replace(/^cut:/, ''))) selected = null;
    host.edited();
    prepareAll();
    syncSounds();
    renderBin();
    render();
    void showFrame();
  }

  function undo(): void {
    const previous = past.pop();
    if (!previous) return;
    future.push(timeline);
    timeline = previous;
    changed();
  }

  function redo(): void {
    const next = future.pop();
    if (!next) return;
    past.push(timeline);
    timeline = next;
    changed();
  }

  // ---- Previews ----

  /** Builds previews one at a time, so adding a whole day doesn't start dozens of encodes at once. */
  function prepare(path: string): Promise<PreviewClip | null> {
    const known = previews.get(path);
    if (known) return Promise.resolve(known);
    const running = preparing.get(path);
    if (running) return running;
    const job = queue.then(() => host.preview(path)).then(p => {
      previews.set(path, p);
      return p;
    }, error => {
      host.status(`Couldn't prepare ${nameOf(path)}: ${(error as Error).message ?? error}`);
      return null;
    }).finally(() => {
      preparing.delete(path);
      renderPreparing();
      render();
    });
    queue = job;
    preparing.set(path, job);
    renderPreparing();
    return job;
  }

  function prepareAll(): void {
    for (const p of timeline.pieces) void prepare(p.path);
    for (const i of timeline.insets ?? []) void prepare(i.path);
  }

  function renderPreparing(): void {
    const waiting = new Set(timeline.pieces.map(p => p.path).filter(path => !previews.has(path)));
    $('edit-preparing').hidden = waiting.size === 0;
    $('edit-preparing').textContent = waiting.size ? `Preparing previews for ${waiting.size} clip${waiting.size === 1 ? '' : 's'}. You can keep editing.` : '';
  }

  host.onProxyProgress((fraction, path) => {
    if (!visible || !preparing.has(path)) return;
    $('edit-preparing').textContent = `Preparing a preview of ${nameOf(path)} (${(fraction * 100).toFixed(0)}%). You can keep editing.`;
  });

  // ---- Player ----

  function orient(player: HTMLVideoElement, rotation: number): void {
    const stage = $('edit-stage');
    const sideways = rotation % 180 !== 0;
    player.style.width = sideways ? `${stage.clientHeight}px` : '';
    player.style.height = sideways ? `${stage.clientWidth}px` : '';
    player.dataset.rotation = String(rotation);
    place(player, WHOLE_FRAME);
  }

  /** Zooms and moves a player's picture to a piece's view, as the export will crop it. */
  function place(player: HTMLVideoElement, view: View): void {
    const rotation = Number(player.dataset.rotation ?? 0);
    const sideways = rotation % 180 !== 0;
    const scale = Math.min(player.clientWidth / (player.videoWidth || 16), player.clientHeight / (player.videoHeight || 9));
    const wide = (player.videoWidth || 16) * scale;
    const tall = (player.videoHeight || 9) * scale;
    const [w, h] = sideways ? [tall, wide] : [wide, tall];
    const dx = (0.5 - view.x) * (view.zoom - 1) * w;
    const dy = (0.5 - view.y) * (view.zoom - 1) * h;
    player.style.transform = `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(${view.zoom}) rotate(${rotation}deg)`;
    // Only the part the export keeps shows, rather than the zoomed picture spilling into the black bars.
    if (view.zoom <= 1) {
      player.style.clipPath = '';
      return;
    }
    const x0 = view.x * (1 - 1 / view.zoom);
    const y0 = view.y * (1 - 1 / view.zoom);
    const [x1, y1] = [x0 + 1 / view.zoom, y0 + 1 / view.zoom];
    // The window is in the picture as you see it, so it's turned back into the video's own way up.
    const [u0, u1, v0, v1] = ({
      0: [x0, x1, y0, y1],
      90: [y0, y1, 1 - x1, 1 - x0],
      180: [1 - x1, 1 - x0, 1 - y1, 1 - y0],
      270: [1 - y1, 1 - y0, x0, x1],
    } as Record<number, number[]>)[((rotation % 360) + 360) % 360] ?? [x0, x1, y0, y1];
    const left = (player.clientWidth - wide) / 2;
    const top = (player.clientHeight - tall) / 2;
    player.style.clipPath = `inset(${top + v0 * tall}px ${player.clientWidth - left - u1 * wide}px ${player.clientHeight - top - v1 * tall}px ${left + u0 * wide}px)`;
  }

  /** Puts each player's picture at its piece's view for where it is now. */
  function placeAll(): void {
    for (const player of players) {
      const piece = timeline.pieces.find(p => p.id === player.dataset.piece);
      if (piece) place(player, viewAt(piece, player.currentTime));
    }
  }

  /** Each player's picture and sound at the level its piece's fades and volume line call for. */
  function levelPlayers(): void {
    players.forEach((player, i) => {
      const index = timeline.pieces.findIndex(p => p.id === player.dataset.piece);
      if (index < 0) return;
      const piece = timeline.pieces[index];
      const at = player.currentTime;
      const shown = fadeGain(piece, pieceFades(timeline, index), at);
      layers[i].style.opacity = shown < 1 ? String(shown) : '';
      player.volume = clamp(timeline.clipVolume * shown * volumeAt(piece.volume, at), 0, 1);
    });
  }

  /** The volume line's level for whatever a player is showing. */
  const lineFor = (player: HTMLVideoElement) => volumeAt(timeline.pieces.find(p => p.id === player.dataset.piece)?.volume, player.currentTime);

  /** Puts a piece into a player, ready at a point in its clip. */
  function load(player: HTMLVideoElement, piece: Piece, clipTime: number): boolean {
    const preview = previews.get(piece.path);
    if (!preview) return false;
    if (player.dataset.path !== piece.path) {
      player.src = preview.url;
      player.dataset.path = piece.path;
    }
    orient(player, preview.rotation);
    player.dataset.piece = piece.id;
    player.volume = timeline.clipVolume;
    player.currentTime = clipTime;
    place(player, viewAt(piece, clipTime));
    return true;
  }

  function showPlayer(index: number): void {
    active = index;
    players.forEach((p, i) => { p.classList.toggle('showing', i === index); });
  }

  async function showFrame(): Promise<void> {
    const at = inTail() ? null : locate(timeline, time);
    $('edit-empty').hidden = at != null || timeline.pieces.length > 0;
    renderTime();
    clearBlend();
    if (!at) {
      players.forEach(p => { p.classList.remove('showing'); });
      $('edit-waiting').hidden = true;
      drawTitles();
      return;
    }
    const blend = blendAt(timeline, time);
    if (blend && load(players[active], blend.from.piece, blend.from.clipTime) && load(players[1 - active], blend.to.piece, blend.to.clipTime)) {
      $('edit-waiting').hidden = true;
      applyBlend(blend.kind, blend.progress, active);
      drawTitles();
      return;
    }
    if (!load(players[active], at.piece, at.clipTime)) {
      players.forEach(p => { p.classList.remove('showing'); });
      $('edit-waiting').hidden = false;
      const wanted = time;
      await prepare(at.piece.path);
      if (time === wanted && !playing) void showFrame();
      return;
    }
    $('edit-waiting').hidden = true;
    showPlayer(active);
    levelPlayers();
  }

  // ---- Transitions ----

  /** Mixes the two players the way the export will: `outgoing` is the player showing the piece going out. */
  function applyBlend(kind: TransitionKind, progress: number, outgoing: number): void {
    const p = clamp(progress, 0, 1);
    const [out, inc] = [layers[outgoing], layers[1 - outgoing]];
    players.forEach(player => player.classList.add('showing'));
    clearLayer(out);
    clearLayer(inc);
    inc.style.zIndex = '1';
    const stage = $('edit-stage');
    stage.style.background = kind === 'fadewhite' ? '#ffffff' : '';
    if (kind === 'fade') inc.style.opacity = String(p);
    else if (kind === 'fadeblack' || kind === 'fadewhite') {
      // As ffmpeg draws it: out to the colour in the first fifth, then a slow rise into the new piece.
      out.style.opacity = String(1 - smoothstep(0, DIP_OUT, p));
      inc.style.opacity = String(smoothstep(DIP_OUT, 1, p));
    } else if (kind === 'wipeleft') inc.style.clipPath = `inset(0 0 0 ${(1 - p) * 100}%)`;
    else if (kind === 'wiperight') inc.style.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`;
    else if (kind === 'slideleft') {
      out.style.transform = `translateX(${-p * 100}%)`;
      inc.style.transform = `translateX(${(1 - p) * 100}%)`;
    } else if (kind === 'slideup') {
      out.style.transform = `translateY(${-p * 100}%)`;
      inc.style.transform = `translateY(${(1 - p) * 100}%)`;
    } else if (kind === 'circleopen') inc.style.clipPath = `circle(${p * 75}% at 50% 50%)`;
    players[outgoing].volume = clamp(timeline.clipVolume * (1 - p) * lineFor(players[outgoing]), 0, 1);
    players[1 - outgoing].volume = clamp(timeline.clipVolume * p * lineFor(players[1 - outgoing]), 0, 1);
  }

  function clearLayer(layer: HTMLElement): void {
    layer.style.opacity = '';
    layer.style.clipPath = '';
    layer.style.transform = '';
    layer.style.zIndex = '';
  }

  function clearBlend(): void {
    layers.forEach(clearLayer);
    $('edit-stage').style.background = '';
    levelPlayers();
  }

  /** While playing into a transition, starts the next piece under the one going out, and mixes them. */
  function blendStep(): void {
    const index = playingIndex + 1;
    const length = transitionLength(timeline, index);
    const next = timeline.pieces[index];
    if (!next || length <= 0) return;
    const start = pieceStarts(timeline)[index];
    if (time < start) return;
    const other = players[1 - active];
    const want = next.from + (time - start);
    if (other.dataset.piece !== next.id && !load(other, next, want)) return;
    if (other.paused) {
      other.currentTime = want;
      void other.play().catch(() => {});
    }
    applyBlend(next.transition!.kind, (time - start) / length, active);
  }

  function transitionAtCut(id: string): void {
    selected = `cut:${id}`;
    render();
  }

  // ---- Titles ----

  function logoFor(dataUrl: string): HTMLImageElement | null {
    if (!dataUrl) return null;
    let image = logos.get(dataUrl);
    if (!image) {
      image = new Image();
      image.addEventListener('load', drawTitles);
      image.src = dataUrl;
      logos.set(dataUrl, image);
    }
    return image.complete && image.naturalWidth > 0 ? image : null;
  }

  /** The titles showing now, drawn over the picture exactly as the export will draw them. */
  function drawTitles(): void {
    const canvas = $<HTMLCanvasElement>('edit-titles');
    const stage = $('edit-stage');
    const player = players[active];
    // Past the last clip there's only black, but titles and subtitles still show over it.
    const at = inTail() ? null : locate(timeline, time);
    const preview = at && previews.get(at.piece.path);
    const sideways = (preview?.rotation ?? 0) % 180 !== 0;
    const w = player.videoWidth || 16;
    const h = player.videoHeight || 9;
    const aspect = sideways ? h / w : w / h;
    const cssWidth = Math.min(stage.clientWidth, stage.clientHeight * aspect);
    const cssHeight = cssWidth / aspect;
    const scale = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(cssWidth * scale));
    const height = Math.max(1, Math.round(cssHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    const dialCanvas = $<HTMLCanvasElement>('edit-dials');
    if (dialCanvas.width !== width || dialCanvas.height !== height) {
      dialCanvas.width = width;
      dialCanvas.height = height;
    }
    dialCanvas.style.width = canvas.style.width;
    dialCanvas.style.height = canvas.style.height;
    const ctx = canvas.getContext('2d')!;
    const dialCtx = dialCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, width, height);
    dialCtx.clearRect(0, 0, width, height);
    renderBlurs(cssWidth, cssHeight);
    renderInsets(cssWidth, cssHeight);
    if (!at && !inTail()) return;
    // The dials go under the titles, as they do in the export.
    if (at && at.piece.dials !== false && $<HTMLInputElement>('edit-show-dials').checked) {
      dialCtx.globalAlpha = blendAt(timeline, time) ? 1 : fadeGain(at.piece, pieceFades(timeline, at.index), at.clipTime);
      host.drawDials(dialCtx, width, height, at.piece.path, at.clipTime);
      dialCtx.globalAlpha = 1;
    }
    for (const title of timeline.titles) {
      drawTitle(ctx as unknown as TitleCtx, title, width, height, time - title.start, logoFor(title.style.logo) as unknown as Picture | null);
    }
    // Subtitles go over everything, as in the export.
    const caption = timeline.captionStyle.show ? captionAt(timeline.captions, time) : undefined;
    if (caption) drawCaption(ctx as unknown as CaptionCtx, caption.text, width, height, timeline.captionStyle);
  }

  // ---- Picture in picture ----

  /** One player for each window showing, kept while it shows so it plays on smoothly. */
  const insetWindows = new Map<string, { box: HTMLElement; video: HTMLVideoElement; handle: HTMLElement }>();
  let insetDrag: { id: string; mode: 'move' | 'size' | 'crop'; x: number; y: number; base: Timeline; from: InsetItem } | null = null;

  /** The windows showing now, over the picture, playing in step with it, as the export will draw them. */
  function renderInsets(cssWidth: number, cssHeight: number): void {
    const layer = $('edit-insets');
    layer.style.width = `${cssWidth}px`;
    layer.style.height = `${cssHeight}px`;
    const pictured = timeline.pieces.length > 0 && time < videoLength(timeline);
    const showing = pictured ? timeline.insets.filter(i => time >= i.start && time < i.start + insetLength(i)) : [];
    for (const [id, w] of insetWindows) {
      if (showing.some(i => i.id === id)) continue;
      w.video.pause();
      w.box.remove();
      insetWindows.delete(id);
    }
    for (const inset of showing) {
      const preview = previews.get(inset.path);
      if (!preview) {
        void prepare(inset.path).then(() => drawTitles());
        continue;
      }
      let w = insetWindows.get(inset.id);
      if (!w) {
        const box = document.createElement('div');
        box.className = 'edit-inset-window';
        box.dataset.inset = inset.id;
        const clip = document.createElement('div');
        clip.className = 'edit-inset-clip';
        const video = document.createElement('video');
        video.preload = 'auto';
        video.src = preview.url;
        video.addEventListener('loadedmetadata', () => drawTitles());
        clip.append(video);
        const handle = document.createElement('span');
        handle.className = 'edit-blur-size';
        handle.dataset.size = '1';
        box.append(clip, handle);
        layer.append(box);
        w = { box, video, handle };
        insetWindows.set(inset.id, w);
      }
      const { box, video, handle } = w;
      const place = insetBox(inset, cssWidth, cssHeight);
      const frame = insetFrame(inset, place.w, place.h);
      box.style.left = `${place.x}px`;
      box.style.top = `${place.y}px`;
      box.style.width = `${place.w}px`;
      box.style.height = `${place.h}px`;
      box.style.borderRadius = inset.shape === 'circle' ? '50%' : `${frame.radius}px`;
      box.style.setProperty('--border', `${frame.border}px`);
      box.classList.toggle('selected', inset.id === selected);
      handle.hidden = inset.id !== selected;
      box.title = `${inset.name}\nDrag to move, drag the corner to size it, scroll to zoom in on it, Ctrl and drag to move what it shows.`;
      // A clip filmed on its side is turned the right way up first, as the export does.
      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
      const rotation = ((preview.rotation % 360) + 360) % 360;
      const sideways = rotation % 180 !== 0;
      const [shownW, shownH] = sideways ? [vh, vw] : [vw, vh];
      const crop = insetCrop(inset, shownW, shownH);
      const k = place.w / crop.w;
      const middleX = (shownW / 2 - crop.x) * k;
      const middleY = (shownH / 2 - crop.y) * k;
      video.style.width = `${vw * k}px`;
      video.style.height = `${vh * k}px`;
      video.style.left = `${middleX - (vw * k) / 2}px`;
      video.style.top = `${middleY - (vh * k) / 2}px`;
      video.style.transform = rotation ? `rotate(${rotation}deg)` : 'none';
      // Its sound plays with the clips', at its own volume.
      video.volume = clamp(inset.volume, 0, 1);
      const want = inset.from + (time - inset.start);
      if (playing) {
        if (video.paused) {
          video.currentTime = want;
          void video.play().catch(() => {});
        } else if (Math.abs(video.currentTime - want) > VIDEO_DRIFT_S && !video.seeking) {
          video.currentTime = want;
        }
      } else {
        if (!video.paused) video.pause();
        if (Math.abs(video.currentTime - want) > 0.02) video.currentTime = want;
      }
    }
  }

  function pauseInsets(): void {
    for (const w of insetWindows.values()) w.video.pause();
  }

  /** A clip put in a window over the others from `at`, as a webcam in the corner unless told otherwise. */
  async function addInsetFile(path: string, at: number, look: Partial<InsetItem> = {}): Promise<void> {
    const clip = host.clips().find(c => c.path === path);
    const length = clip?.duration ?? (await prepare(path))?.duration;
    if (!length) {
      host.status(`Couldn't read ${nameOf(path)}.`);
      return;
    }
    const next = addInset(timeline, { path, name: clip?.name ?? nameOf(path), duration: length }, Math.max(0, at), look);
    selected = next.insets.at(-1)!.id;
    commit(next);
    host.status(`Put ${nameOf(path)} in a window over the clips. Drag it on the picture to move it, or crop it in on the right.`);
  }

  function onInsetDown(event: PointerEvent): void {
    const box = (event.target as HTMLElement).closest<HTMLElement>('.edit-inset-window');
    if (!box || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const inset = timeline.insets.find(i => i.id === box.dataset.inset);
    if (!inset) return;
    if (selected !== inset.id) {
      selected = inset.id;
      render();
    }
    $('edit-insets').setPointerCapture(event.pointerId);
    const mode = (event.target as HTMLElement).dataset.size ? 'size' : event.ctrlKey ? 'crop' : 'move';
    insetDrag = { id: inset.id, mode, x: event.clientX, y: event.clientY, base: timeline, from: inset };
  }

  function onInsetMove(event: PointerEvent): void {
    if (!insetDrag) return;
    const area = $('edit-insets').getBoundingClientRect();
    const dx = (event.clientX - insetDrag.x) / area.width;
    const dy = (event.clientY - insetDrag.y) / area.height;
    const i = insetDrag.from;
    let change: Partial<InsetItem>;
    if (insetDrag.mode === 'size') {
      // The corner opposite stays put.
      const box = insetBox(i, area.width, area.height);
      const size = clamp((box.w / area.width) + dx, 0.06, 1);
      const left = box.x / area.width;
      const top = box.y / area.height;
      const tall = (size * area.width) / i.aspect / area.height;
      change = { size, x: left + size / 2, y: top + tall / 2 };
    } else if (insetDrag.mode === 'crop') {
      // Dragging the picture inside the window, like moving a photo behind a frame.
      const box = insetBox(i, area.width, area.height);
      const span = (k: number) => (k > 1e-6 ? 1 / k : 0);
      const player = insetWindows.get(i.id)?.video;
      const turned = (previews.get(i.path)?.rotation ?? 0) % 180 !== 0;
      const [vw, vh] = turned ? [player?.videoHeight || 9, player?.videoWidth || 16] : [player?.videoWidth || 16, player?.videoHeight || 9];
      const crop = insetCrop(i, vw, vh);
      const scale = box.w / crop.w;
      change = {
        cropX: i.cropX - (event.clientX - insetDrag.x) / scale * span(vw - crop.w),
        cropY: i.cropY - (event.clientY - insetDrag.y) / scale * span(vh - crop.h),
      };
    } else {
      change = { x: i.x + dx, y: i.y + dy };
    }
    timeline = changeInset(insetDrag.base, i.id, change);
    renderInspector();
    drawTitles();
  }

  function onInsetUp(event: PointerEvent): void {
    if (!insetDrag) return;
    const { base } = insetDrag;
    insetDrag = null;
    $('edit-insets').releasePointerCapture?.(event.pointerId);
    if (timeline !== base) commit(timeline, base);
  }

  function insetBlock(i: InsetItem): HTMLElement {
    const block = document.createElement('div');
    block.className = 'edit-inset';
    block.dataset.id = i.id;
    block.style.left = `${x(i.start)}px`;
    block.style.width = `${Math.max(2, x(insetLength(i)))}px`;
    if (i.id === selected) block.classList.add('selected');
    block.title = `${i.name}, in a window over the clips\nStarts at ${host.clock(i.start, true)}, plays for ${host.clock(insetLength(i), true)}`;
    const label = document.createElement('span');
    label.className = 'edit-label';
    label.textContent = `▣ ${i.name}`;
    block.append(label, edge('from'), edge('to'));
    return block;
  }

  function renderInsetPanel(i: InsetItem): void {
    const focused = document.activeElement;
    const set = (id: string, value: number) => {
      const input = $<HTMLInputElement>(id);
      if (focused !== input) input.value = String(Math.round(value));
    };
    $('edit-inset-name').textContent = i.name;
    $('edit-inset-range').textContent = `Plays ${host.clock(insetLength(i), true)} of ${host.clock(i.duration)}${i.from > 0 ? `, from ${host.clock(i.from, true)} into the file` : ''}, starting at ${host.clock(i.start, true)} on the timeline.`;
    set('edit-inset-size', i.size * 100);
    $('edit-inset-size-value').textContent = `${Math.round(i.size * 100)}% wide`;
    set('edit-inset-zoom', i.zoom * 100);
    $('edit-inset-zoom-value').textContent = `${i.zoom.toFixed(1)}x`;
    set('edit-inset-crop-x', i.cropX * 100);
    set('edit-inset-crop-y', i.cropY * 100);
    set('edit-inset-volume', i.volume * 100);
    $('edit-inset-volume-value').textContent = `${Math.round(i.volume * 100)}%`;
    const shape = $<HTMLSelectElement>('edit-inset-shape');
    if (!shape.options.length) shape.append(...INSET_SHAPES.map(o => new Option(o.label, o.shape)));
    shape.value = i.shape;
    const aspect = $<HTMLSelectElement>('edit-inset-aspect');
    if (!aspect.options.length) aspect.append(...INSET_ASPECTS.map(o => new Option(o.label, String(o.aspect))));
    aspect.value = String(INSET_ASPECTS.reduce((best, o) => (Math.abs(o.aspect - i.aspect) < Math.abs(best.aspect - i.aspect) ? o : best)).aspect);
    aspect.disabled = i.shape === 'circle';
    $<HTMLInputElement>('edit-inset-border').checked = i.border;
  }

  // ---- Blurs ----

  /** Whether dragging a blur sets where it is at the playhead, rather than moving all of it. */
  let followBlur = false;
  let blurDrag: { id: string; mode: 'move' | 'size'; x: number; y: number; base: Timeline; from: BlurItem } | null = null;

  /** The blurs showing now, over the picture, as the export will draw them. */
  function renderBlurs(cssWidth: number, cssHeight: number): void {
    const layer = $('edit-blurs');
    layer.style.width = `${cssWidth}px`;
    layer.style.height = `${cssHeight}px`;
    const showing = timeline.pieces.length ? timeline.blurs.filter(b => time >= b.start && time <= b.start + b.length) : [];
    // With a subtitle picked, the place every subtitle goes shows as a box to drag.
    const captionBox: HTMLElement[] = [];
    if (timeline.captions.some(c => c.id === selected)) {
      const band = captionBand(1000, 1000 / (cssWidth / cssHeight), timeline.captionStyle);
      const box = document.createElement('div');
      box.className = 'edit-caption-box';
      box.title = 'Drag to move every subtitle';
      const H = 1000 / (cssWidth / cssHeight);
      box.style.left = `${band.x / 10}%`;
      box.style.top = `${(band.y / H) * 100}%`;
      box.style.width = `${band.w / 10}%`;
      box.style.height = `${(band.h / H) * 100}%`;
      captionBox.push(box);
    }
    layer.replaceChildren(...captionBox, ...showing.map(b => {
      const box = document.createElement('div');
      box.className = `edit-blur-box ${b.shape}${b.id === selected ? ' selected' : ''}`;
      box.dataset.blur = b.id;
      const { x: cx, y: cy } = blurAt(b, time - b.start);
      box.style.left = `${(cx - b.w / 2) * 100}%`;
      box.style.top = `${(cy - b.h / 2) * 100}%`;
      box.style.width = `${b.w * 100}%`;
      box.style.height = `${b.h * 100}%`;
      // ffmpeg's two box blurs come out close to a Gaussian about this wide.
      box.style.backdropFilter = `blur(${(b.strength * cssWidth * 0.8).toFixed(1)}px)`;
      if (b.id === selected) {
        const size = document.createElement('span');
        size.className = 'edit-blur-size';
        size.dataset.size = '1';
        box.append(size);
      }
      return box;
    }));
  }

  function addBlurHere(): void {
    if (timeline.pieces.length === 0) {
      host.status('Add clips to the timeline first, then blurs over them.');
      return;
    }
    const next = addBlur(timeline, Math.min(time, Math.max(0, duration(timeline) - 1)));
    selected = next.blurs.at(-1)!.id;
    commit(next);
    host.status('Added a blur. Drag it over what you want hidden, and drag its corner to size it.');
  }

  let captionDrag: { x: number; y: number; base: Timeline } | null = null;

  function onBlurDown(event: PointerEvent): void {
    if ((event.target as HTMLElement).closest('.edit-caption-box') && event.button === 0) {
      event.preventDefault();
      event.stopPropagation();
      $('edit-blurs').setPointerCapture(event.pointerId);
      captionDrag = { x: event.clientX, y: event.clientY, base: timeline };
      return;
    }
    const box = (event.target as HTMLElement).closest<HTMLElement>('.edit-blur-box');
    if (!box || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const blur = timeline.blurs.find(b => b.id === box.dataset.blur)!;
    if (selected !== blur.id) {
      selected = blur.id;
      render();
    }
    $('edit-blurs').setPointerCapture(event.pointerId);
    blurDrag = { id: blur.id, mode: (event.target as HTMLElement).dataset.size ? 'size' : 'move', x: event.clientX, y: event.clientY, base: timeline, from: blur };
  }

  function onBlurMove(event: PointerEvent): void {
    if (captionDrag) {
      const area = $('edit-blurs').getBoundingClientRect();
      const style = captionDrag.base.captionStyle;
      timeline = setCaptionStyle(captionDrag.base, { x: style.x + (event.clientX - captionDrag.x) / area.width, y: style.y + (event.clientY - captionDrag.y) / area.height });
      renderInspector();
      drawTitles();
      return;
    }
    if (!blurDrag) return;
    const area = $('edit-blurs').getBoundingClientRect();
    const dx = (event.clientX - blurDrag.x) / area.width;
    const dy = (event.clientY - blurDrag.y) / area.height;
    const b = blurDrag.from;
    const into = time - b.start;
    if (blurDrag.mode === 'size') {
      timeline = changeBlur(blurDrag.base, b.id, { w: b.w + 2 * dx, h: b.h + 2 * dy });
    } else {
      const now = blurAt(b, into);
      timeline = { ...blurDrag.base, blurs: blurDrag.base.blurs.map(x => (x.id === b.id ? placeBlur(b, into, now.x + dx, now.y + dy, followBlur) : x)) };
    }
    renderInspector();
    drawTitles();
  }

  function onBlurUp(event: PointerEvent): void {
    if (captionDrag) {
      const { base } = captionDrag;
      captionDrag = null;
      $('edit-blurs').releasePointerCapture?.(event.pointerId);
      if (timeline !== base) commit(timeline, base);
      return;
    }
    if (!blurDrag) return;
    const { base } = blurDrag;
    blurDrag = null;
    $('edit-blurs').releasePointerCapture?.(event.pointerId);
    if (timeline !== base) commit(timeline, base);
  }

  function blurBlock(b: BlurItem): HTMLElement {
    const block = document.createElement('div');
    block.className = 'edit-blur';
    block.dataset.id = b.id;
    block.style.left = `${x(b.start)}px`;
    block.style.width = `${Math.max(2, x(b.length))}px`;
    if (b.id === selected) block.classList.add('selected');
    block.title = `Blur at ${host.clock(b.start, true)} for ${host.clock(b.length, true)}${b.points.length > 1 ? `, following ${b.points.length} places` : ''}`;
    const label = document.createElement('span');
    label.className = 'edit-label';
    label.textContent = b.points.length > 1 ? `Blur, ${b.points.length} places` : 'Blur';
    block.append(label, edge('from'), edge('to'));
    return block;
  }

  function captionBlock(c: Caption): HTMLElement {
    const block = document.createElement('div');
    block.className = 'edit-caption';
    block.dataset.id = c.id;
    block.style.left = `${x(c.start)}px`;
    block.style.width = `${Math.max(2, x(c.length))}px`;
    if (c.id === selected) block.classList.add('selected');
    if (!c.text.trim()) block.classList.add('empty');
    block.title = `${c.text}\nAt ${host.clock(c.start, true)} for ${host.clock(c.length, true)}`;
    const label = document.createElement('span');
    label.className = 'edit-label';
    label.textContent = c.text.trim() || 'Type the words';
    block.append(label, edge('from'), edge('to'));
    return block;
  }

  function renderCaptionPanel(c: Caption): void {
    const focused = document.activeElement;
    const put = (id: string, value: string | number) => {
      const input = $<HTMLInputElement>(id);
      if (focused !== input) input.value = typeof value === 'number' ? String(Number(value.toFixed(2))) : value;
    };
    const style = timeline.captionStyle;
    put('edit-caption-text', c.text);
    put('edit-caption-start', c.start);
    put('edit-caption-length', c.length);
    put('edit-caption-size', Math.round(style.size * 1000));
    put('edit-caption-x', Math.round(style.x * 100));
    put('edit-caption-y', Math.round(style.y * 100));
    $('edit-caption-size-value').textContent = `${Math.round(style.size * 1000)}`;
    $<HTMLInputElement>('edit-caption-show').checked = style.show;
    const order = [...timeline.captions].sort((a, b) => a.start - b.start);
    const k = order.findIndex(o => o.id === c.id);
    $<HTMLButtonElement>('edit-caption-prev').disabled = k <= 0;
    $<HTMLButtonElement>('edit-caption-next').disabled = k >= order.length - 1;
  }

  /** Picks a subtitle and puts the playhead in it, so its words show. */
  function pickCaption(c: Caption): void {
    selected = c.id;
    if (time < c.start || time >= c.start + c.length) seek(c.start + Math.min(0.2, c.length / 2));
    render();
  }

  function addCaptionHere(): void {
    if (timeline.pieces.length === 0) {
      host.status('Add clips to the timeline first, then subtitles over them.');
      return;
    }
    const next = addCaption(timeline, Math.min(time, Math.max(0, duration(timeline) - 1)));
    selected = next.captions.at(-1)!.id;
    commit({ ...next, captionStyle: { ...next.captionStyle, show: true } });
    $<HTMLTextAreaElement>('edit-caption-text').focus();
  }

  // ---- Free music ----

  let browsing = false;
  let library: { search: LibrarySearch; tracks: LibraryTrack[]; pages: number; count: number } | null = null;
  let librarySearching = false;
  const libraryPlayer = new Audio();
  let previewing: string | null = null;

  function openLibrary(): void {
    pause();
    selected = null;
    browsing = true;
    render();
    const query = $<HTMLInputElement>('edit-library-query');
    query.focus();
    query.select();
  }

  function stopPreview(): void {
    libraryPlayer.pause();
    libraryPlayer.removeAttribute('src');
    libraryPlayer.load();
    previewing = null;
  }

  /** Redraws whichever lists show previews, after one starts or stops. */
  function renderPreviews(): void {
    renderLibrary();
    renderMusicBin();
  }

  let seeking = false;

  /** The playing preview's position, to drag along to hear any part of it. */
  function previewBar(length: number): HTMLElement {
    const row = document.createElement('div');
    row.className = 'edit-preview-seek';
    const bar = document.createElement('input');
    bar.type = 'range';
    bar.min = '0';
    bar.step = '0.1';
    bar.title = 'Drag to listen further in';
    const label = document.createElement('span');
    label.className = 'edit-preview-time';
    const show = () => {
      const total = Number.isFinite(libraryPlayer.duration) && libraryPlayer.duration > 0 ? libraryPlayer.duration : length;
      bar.max = String(total || 1);
      if (!seeking) bar.value = String(libraryPlayer.currentTime);
      label.textContent = `${host.clock(Number(bar.value))} / ${host.clock(total)}`;
    };
    bar.addEventListener('pointerdown', event => event.stopPropagation());
    bar.addEventListener('dragstart', event => event.preventDefault());
    bar.addEventListener('input', () => {
      seeking = true;
      show();
    });
    bar.addEventListener('change', () => {
      libraryPlayer.currentTime = Number(bar.value);
      seeking = false;
      show();
    });
    row.append(bar, label);
    showPreviewTime = show;
    show();
    return row;
  }

  let showPreviewTime: (() => void) | null = null;
  libraryPlayer.addEventListener('timeupdate', () => showPreviewTime?.());
  libraryPlayer.addEventListener('loadedmetadata', () => showPreviewTime?.());

  /** Listens to a track in the music bin, from its own file. */
  async function toggleFilePreview(track: BinTrack): Promise<void> {
    const id = `file:${track.path}`;
    if (previewing === id) {
      stopPreview();
      renderPreviews();
      return;
    }
    pause();
    let url = audioUrls.get(track.path);
    try {
      if (!url) {
        url = (await host.loadAudio(track.path)).url;
        audioUrls.set(track.path, url);
      }
    } catch (error) {
      host.status((error as Error).message ?? String(error));
      return;
    }
    previewing = id;
    libraryPlayer.src = url;
    libraryPlayer.volume = 0.8;
    renderPreviews();
    libraryPlayer.play().catch(() => {
      if (previewing !== id) return;
      previewing = null;
      renderPreviews();
      host.status(`"${track.name}" won't play. Has the file moved?`);
    });
  }

  async function searchLibrary(more = false): Promise<void> {
    const query = $<HTMLInputElement>('edit-library-query').value.trim();
    const source = $<HTMLSelectElement>('edit-library-source').value as LibrarySource;
    // Jamendo with no words shows its most popular music. Openverse needs words.
    if ((!query && source !== 'jamendo') || librarySearching) return;
    const search: LibrarySearch = more && library
      ? { ...library.search, page: library.search.page + 1 }
      : {
        source, query, kind: $<HTMLSelectElement>('edit-library-kind').value as LibraryKind, length: $<HTMLSelectElement>('edit-library-length').value as LibraryLength,
        vocals: $<HTMLSelectElement>('edit-library-vocals').value as LibraryVocals, speed: $<HTMLSelectElement>('edit-library-speed').value as LibrarySpeed, page: 1,
      };
    librarySearching = true;
    $('edit-library-status').textContent = 'Searching…';
    try {
      const page = await host.librarySearch(search);
      library = { search, tracks: more && library ? [...library.tracks, ...page.tracks] : page.tracks, pages: page.pages, count: page.count };
      if (!more) stopPreview();
    } catch (error) {
      $('edit-library-status').textContent = String((error as Error).message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      librarySearching = false;
      return;
    }
    librarySearching = false;
    renderLibrary();
    if (!more) $('edit-library-results').scrollIntoView({ block: 'nearest' });
  }

  function renderLibrary(): void {
    const status = $('edit-library-status');
    const list = $('edit-library-results');
    const jamendo = $<HTMLSelectElement>('edit-library-source').value === 'jamendo';
    $('edit-library-jamendo').hidden = !jamendo;
    $('edit-library-kind-row').hidden = jamendo;
    if (!library) {
      status.textContent = 'Search, or pick a mood to start.';
      list.replaceChildren();
      $('edit-library-more').hidden = true;
      return;
    }
    status.textContent = library.tracks.length
      ? `${library.count > library.tracks.length ? `Showing ${library.tracks.length} of about ${library.count.toLocaleString()}` : `${library.tracks.length} found`}. Press play to listen, and drag the bar to hear further in. Add keeps it in the music bin on the left.`
      : 'Nothing found. Try other words, or fewer filters.';
    list.replaceChildren(...library.tracks.map(libraryItem));
    $('edit-library-more').hidden = library.search.page >= library.pages;
  }

  function libraryItem(track: LibraryTrack): HTMLElement {
    const item = document.createElement('li');
    item.classList.toggle('playing', previewing === track.id);
    const play = document.createElement('button');
    play.className = 'edit-library-play';
    play.textContent = previewing === track.id ? '❚❚' : '▶';
    play.title = previewing === track.id ? 'Stop listening' : 'Listen';
    play.addEventListener('click', () => void togglePreview(track));
    const info = document.createElement('div');
    info.className = 'edit-library-info';
    const title = document.createElement('span');
    title.className = 'edit-library-title';
    title.textContent = track.title;
    title.title = `${track.title}\nby ${track.creator}${track.provider ? `, from ${track.provider}` : ''}`;
    const meta = document.createElement('span');
    meta.className = 'edit-library-meta';
    const badge = document.createElement('span');
    badge.className = `edit-licence${track.license === 'by' ? ' credit' : ''}`;
    badge.textContent = track.license === 'by' ? `${licenceLabel(track.license)}, credit` : licenceLabel(track.license);
    badge.title = track.license === 'by' ? 'Free to use if you credit the artist. The app keeps the credit and saves it beside your export.' : 'Free to use, no credit needed.';
    meta.append(`${track.creator}${track.duration ? ` · ${host.clock(track.duration)}` : ''} `, badge);
    if (track.contentIdFree) {
      const free = document.createElement('span');
      free.className = 'edit-licence cid';
      free.textContent = 'No Content ID';
      free.title = 'Jamendo says YouTube\'s Content ID won\'t claim this track.';
      meta.append(' ', free);
    }
    const tags = document.createElement('span');
    tags.className = 'edit-library-tags';
    tags.textContent = track.tags.join(', ');
    info.append(title, meta, tags);
    const add = document.createElement('button');
    const kept = inBin(track);
    add.textContent = kept ? 'In bin' : 'Add';
    add.disabled = kept;
    add.title = kept ? 'It\'s in the music bin on the left, ready to drag onto the music track' : 'Download it into the music bin, ready to drag onto the music track';
    add.addEventListener('click', () => void addFromLibrary(track, add));
    item.append(play, info, add);
    if (previewing === track.id) item.append(previewBar(track.duration));
    return item;
  }

  /** Whether a found track is already downloaded into the bin. */
  function inBin(track: LibraryTrack): boolean {
    const source = creditFor(track).source;
    return (timeline.bin ?? []).some(b => b.credit?.source === source);
  }

  async function togglePreview(track: LibraryTrack): Promise<void> {
    if (previewing === track.id) {
      stopPreview();
      renderPreviews();
      return;
    }
    pause();
    const url = await host.libraryPreview(track.id);
    if (!url) return;
    previewing = track.id;
    libraryPlayer.src = url;
    libraryPlayer.volume = 0.8;
    renderPreviews();
    libraryPlayer.play().catch(() => {
      if (previewing !== track.id) return;
      previewing = null;
      renderPreviews();
      host.status(`"${track.title}" won't play right now. Try another, or try again in a moment.`);
    });
  }

  /** Downloads a found track into the music bin, leaving the search open to keep looking. */
  async function addFromLibrary(track: LibraryTrack, button: HTMLButtonElement): Promise<void> {
    const near = timeline.pieces[0]?.path ?? host.clips()[0]?.path ?? null;
    button.disabled = true;
    button.textContent = 'Adding…';
    try {
      const path = await host.libraryDownload(track.id, near);
      const file = await host.loadAudio(path);
      audioUrls.set(path, file.url);
      commit(addToBin(timeline, [{ path, name: file.name, duration: file.duration, credit: creditFor(track) }]));
      renderLibrary();
      host.status(`"${track.title}" by ${track.creator} is in the music bin. Drag it onto the music track${track.license === 'by' ? '. Its credit is saved beside the video when you export' : ''}.`);
    } catch (error) {
      host.status(String((error as Error).message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      button.disabled = false;
      button.textContent = 'Add';
    }
  }

  // ---- Speech ----

  let speechBusy = false;
  /** Whether this app's ffmpeg can find speech. Assumed so until it says otherwise. */
  let speechAvailable = true;
  let speechReady: Promise<void> | null = null;

  /** Fills in the accuracy choices once, and says so if this computer can't find speech. */
  function loadSpeechModels(): Promise<void> {
    speechReady ??= host.speechModels().then(({ supported, models }) => {
      const select = $<HTMLSelectElement>('edit-speech-model');
      const chosen = localStorage.getItem('speech-model') ?? 'base';
      select.replaceChildren(...models.map(m => {
        const option = document.createElement('option');
        option.value = m.id;
        option.textContent = `${m.label}${m.have ? '' : `, ${m.mb} MB download`}`;
        return option;
      }));
      select.value = models.some(m => m.id === chosen) ? chosen : 'base';
      $<HTMLSelectElement>('edit-speech-language').value = localStorage.getItem('speech-language') ?? 'en';
      speechAvailable = supported;
      renderSpeech();
      if (!supported) {
        $<HTMLButtonElement>('edit-speech-find').disabled = true;
        $('edit-speech-note').textContent = 'Finding speech isn\'t available in this version of the app on this computer. You can still add subtitles by hand: press C.';
      }
    }).catch(() => {
      speechReady = null;
    });
    return speechReady;
  }

  async function findSpeech(): Promise<void> {
    if (speechBusy) return;
    const paths = [...new Set(timeline.pieces.map(p => p.path))];
    if (!paths.length) {
      host.status('Add clips to the timeline first, then find what\'s said in them.');
      return;
    }
    if (timeline.captions.length && !window.confirm(`Replace the ${timeline.captions.length} subtitles you have with new ones? Any you've corrected will be lost (Undo brings them back).`)) return;
    const model = $<HTMLSelectElement>('edit-speech-model').value;
    const language = $<HTMLSelectElement>('edit-speech-language').value;
    localStorage.setItem('speech-model', model);
    localStorage.setItem('speech-language', language);
    speechBusy = true;
    renderSpeech();
    $('edit-speech-status').textContent = 'Starting…';
    try {
      const found = await host.findSpeech(paths, { model, language });
      const captions = captionsFromSpeech(timeline.pieces, pieceStarts(timeline), new Map(Object.entries(found)), () => newId('c'));
      commit(setCaptions({ ...timeline, captionStyle: { ...timeline.captionStyle, show: true } }, captions));
      const said = captions.length
        ? `Found ${captions.length} subtitle${captions.length === 1 ? '' : 's'}. Click one on the timeline to correct its words or move them all.`
        : 'No speech found in the clips on the timeline.';
      $('edit-speech-status').textContent = said;
      host.status(said);
      speechReady = null;
      void loadSpeechModels();
    } catch (error) {
      const message = String((error as Error).message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      $('edit-speech-status').textContent = /Stopped|abort/i.test(message) ? 'Stopped.' : message;
    } finally {
      speechBusy = false;
      renderSpeech();
    }
  }

  function renderSpeech(): void {
    $<HTMLButtonElement>('edit-speech-find').hidden = speechBusy;
    $<HTMLButtonElement>('edit-speech-cancel').hidden = !speechBusy;
    $('edit-speech-progress').hidden = !speechBusy;
    $<HTMLInputElement>('edit-captions-show').checked = timeline.captionStyle.show;
    $<HTMLInputElement>('edit-duck-speech').checked = timeline.duckSpeech;
    // With no subtitles, ticking it finds the speech first, which needs speech to be findable here.
    const stuck = !speechAvailable && timeline.captions.length === 0 && !timeline.duckSpeech;
    $<HTMLInputElement>('edit-duck-speech').disabled = stuck;
    $<HTMLInputElement>('edit-music-duck-speech').disabled = stuck;
  }

  function renderBlurPanel(b: BlurItem): void {
    const focused = document.activeElement;
    const put = (id: string, value: number) => {
      const input = $<HTMLInputElement>(id);
      if (focused !== input) input.value = String(Number(value.toFixed(2)));
    };
    put('edit-blur-start', b.start);
    put('edit-blur-length', b.length);
    put('edit-blur-strength', Math.round(b.strength * 1000));
    put('edit-blur-w', Math.round(b.w * 100));
    put('edit-blur-h', Math.round(b.h * 100));
    $('edit-blur-strength-value').textContent = `${Math.round(b.strength * 1000)}`;
    $('edit-blur-w-value').textContent = `${Math.round(b.w * 100)}%`;
    $('edit-blur-h-value').textContent = `${Math.round(b.h * 100)}%`;
    $<HTMLSelectElement>('edit-blur-shape').value = b.shape;
    $<HTMLInputElement>('edit-blur-follow').checked = followBlur;
    $('edit-blur-points').textContent = b.points.length > 1 ? `Follows ${b.points.length} places you've set.` : 'Stays in one place.';
    $<HTMLButtonElement>('edit-blur-still').disabled = b.points.length < 2;
  }

  /** The copied title, kept while the app is open, so it can be pasted into any project. */
  let copiedTitle: TitleItem | null = null;

  function copyTitle(): boolean {
    const title = timeline.titles.find(t => t.id === selected);
    if (!title) return false;
    copiedTitle = structuredClone(title);
    $<HTMLButtonElement>('edit-paste-title').disabled = false;
    host.status(`Copied the title "${title.text.split('\n')[0]}". Move the playhead and press Ctrl+V to paste it.`);
    return true;
  }

  function pasteTitleAt(at: number): boolean {
    if (!copiedTitle) return false;
    if (timeline.pieces.length === 0) {
      host.status('Add clips to the timeline first, then titles over them.');
      return true;
    }
    const next = pasteTitle(timeline, copiedTitle, Math.min(at, Math.max(0, duration(timeline) - 1)));
    selected = next.titles.at(-1)!.id;
    commit(next);
    host.status('Pasted the title at the playhead.');
    return true;
  }

  function duplicateTitle(): boolean {
    const title = timeline.titles.find(t => t.id === selected);
    if (!title) return false;
    const next = pasteTitle(timeline, title, title.start + title.length);
    selected = next.titles.at(-1)!.id;
    commit(next);
    return true;
  }

  /** Back to the sound settings and shortcuts. */
  function deselect(): void {
    selected = null;
    browsing = false;
    render();
  }

  function addTitleHere(): void {
    if (timeline.pieces.length === 0) {
      host.status('Add clips to the timeline first, then titles over them.');
      return;
    }
    const next = addTitle(timeline, Math.min(time, Math.max(0, duration(timeline) - 1)), lastStyle);
    selected = next.titles.at(-1)!.id;
    commit(next);
    host.status('Added a title. Type your words on the right, and drag it on the timeline to move it.');
  }

  async function loadStyles(): Promise<void> {
    myStyles = await host.titleStyles();
    renderTemplates();
  }

  function renderTemplates(): void {
    const select = $<HTMLSelectElement>('edit-title-template');
    const group = (label: string, styles: TitleStyle[], prefix: string) => {
      const g = document.createElement('optgroup');
      g.label = label;
      g.append(...styles.map(s => {
        const option = document.createElement('option');
        option.value = `${prefix}${s.name}`;
        option.textContent = s.name;
        return option;
      }));
      return g;
    };
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose a template';
    select.replaceChildren(placeholder, group('Built in', TITLE_TEMPLATES, 'b:'), ...(myStyles.length ? [group('Mine', myStyles, 'm:')] : []));
    $<HTMLButtonElement>('edit-title-forget').disabled = myStyles.length === 0;
  }

  function seek(to: number): void {
    const wasPlaying = playing;
    if (wasPlaying) pause();
    time = clamp(to, 0, duration(timeline));
    void showFrame();
    drawTitles();
    syncSounds();
    renderPlayhead();
    if (wasPlaying) void play();
  }

  function frameStep(direction: number): void {
    const at = locate(timeline, time);
    const fps = (at && previews.get(at.piece.path)?.fps) || 50;
    seek(time + direction / fps);
  }

  /** Readies the next piece in the hidden player, so the cut happens without a pause. */
  function preloadNext(): void {
    const next = timeline.pieces[playingIndex + 1];
    if (next) load(players[1 - active], next, next.from);
  }

  async function play(): Promise<void> {
    if (playing || timeline.pieces.length === 0) return;
    if (previewing) {
      stopPreview();
      renderPreviews();
    }
    if (time >= duration(timeline) - 0.05) time = 0;
    if (time >= videoLength(timeline) - 0.02) {
      playing = true;
      $('edit-play').textContent = 'Pause';
      playTail();
      return;
    }
    const blend = blendAt(timeline, time);
    const at = blend ? blend.from : locate(timeline, time)!;
    if (!load(players[active], at.piece, at.clipTime)) {
      host.status('That clip\'s preview is still being prepared.');
      return;
    }
    playing = true;
    playingIndex = at.index;
    showPlayer(active);
    $('edit-play').textContent = 'Pause';
    await players[active].play().catch(() => {});
    clock = { at: performance.now(), time };
    preloadNext();
    requestAnimationFrame(tick);
  }

  function pause(): void {
    playing = false;
    tailClock = null;
    clock = null;
    clearBlend();
    if (recorder && recorder.state === 'recording') recorder.stop();
    players.forEach(p => p.pause());
    for (const sound of sounds.values()) sound.pause();
    pauseInsets();
    $('edit-play').textContent = 'Play';
  }

  /** Whether the playhead is in the black after the last clip, where music set to keep playing finishes. */
  function inTail(): boolean {
    return time >= videoLength(timeline) && duration(timeline) > videoLength(timeline) + 0.05;
  }

  /** When playback started, on the page's clock, and from where on the timeline. */
  let clock: { at: number; time: number } | null = null;
  /** When a lagging picture was last moved to catch up, so a clip still loading isn't sought again every frame. */
  let lastCatchUp = 0;

  /** When the black after the last clip started playing, on the page's clock, or null while the clips play. */
  let tailClock: number | null = null;

  /** Plays the black after the last clip, timed by the clock, as there's no clip to follow. */
  function playTail(): void {
    tailClock = performance.now() - (time - videoLength(timeline)) * 1000;
    playingIndex = timeline.pieces.length;
    players.forEach(p => {
      p.pause();
      p.classList.remove('showing');
    });
    clearBlend();
    requestAnimationFrame(tick);
  }

  function tick(): void {
    if (!playing) return;
    if (tailClock != null) {
      time = Math.min(duration(timeline), videoLength(timeline) + (performance.now() - tailClock) / 1000);
      if (time >= duration(timeline) - 1e-3) {
        pause();
        return;
      }
      syncSounds();
      renderTime();
      renderPlayhead(true);
      drawTitles();
      requestAnimationFrame(tick);
      return;
    }
    const piece = timeline.pieces[playingIndex];
    const player = players[active];
    if (!piece) {
      pause();
      return;
    }
    const fps = previews.get(piece.path)?.fps || 50;
    const starts = pieceStarts(timeline);
    const start = starts[playingIndex];
    const length = pieceLength(piece);
    // Playback runs by the clock, and the picture follows it. Going by the picture instead held
    // the playhead still whenever the next clip took a moment to start after a cut, and the music,
    // still playing, was pulled back to match: a skip, mostly the first time through each cut.
    const pictured = start + clamp(player.currentTime - piece.from, 0, length);
    const clocked = clock ? clock.time + (performance.now() - clock.at) / 1000 : pictured;
    time = clamp(clocked, start, start + length);
    const now = performance.now();
    if (Math.abs(pictured - time) > VIDEO_DRIFT_S && !player.seeking && player.readyState >= 2 && now - lastCatchUp > 500) {
      lastCatchUp = now;
      player.currentTime = piece.from + (time - start);
    }
    // The clock says when to cut, even if a picture ends a moment early.
    if (clocked >= start + length - 0.5 / fps) advance();
    syncSounds();
    if (playing) blendStep();
    placeAll();
    renderTime();
    renderPlayhead(true);
    drawTitles();
    requestAnimationFrame(tick);
  }

  function advance(): void {
    const next = timeline.pieces[playingIndex + 1];
    const current = players[active];
    if (!next) {
      time = videoLength(timeline);
      if (duration(timeline) > time + 0.05) {
        current.pause();
        playTail();
        return;
      }
      pause();
      return;
    }
    playingIndex += 1;
    const other = players[1 - active];
    if (other.dataset.piece === next.id || load(other, next, next.from)) {
      void other.play().catch(() => {});
      clearBlend();
      showPlayer(1 - active);
      current.pause();
      preloadNext();
    } else {
      // Its preview isn't ready yet, so stop here rather than show the wrong picture.
      pause();
      host.status(`The preview of ${nameOf(next.path)} is still being prepared.`);
    }
  }

  // ---- Music ----

  async function soundFor(m: MusicItem): Promise<HTMLAudioElement | null> {
    let url = audioUrls.get(m.path);
    if (!url) {
      try {
        url = (await host.loadAudio(m.path)).url;
        audioUrls.set(m.path, url);
      } catch (error) {
        host.status(`Couldn't play ${m.name}: ${(error as Error).message ?? error}`);
        return null;
      }
    }
    let sound = sounds.get(m.id);
    if (!sound) {
      sound = new Audio(url);
      sound.preload = 'auto';
      sounds.set(m.id, sound);
    }
    return sound;
  }

  /** Plays each piece of music where it belongs, at the loudness its fades call for. */
  function syncSounds(): void {
    const tracks = [...timeline.music, ...timeline.voice];
    const dip = duckGain(timeline, time);
    for (const [id, sound] of sounds) {
      if (!tracks.some(m => m.id === id)) {
        sound.pause();
        sounds.delete(id);
      }
    }
    levelPlayers();
    for (const m of tracks) {
      const sound = sounds.get(m.id);
      if (!sound) {
        void soundFor(m);
        continue;
      }
      const gain = musicGain(m, time, duration(timeline)) * (timeline.music.includes(m) ? dip : 1);
      const into = time - m.start;
      const inside = into >= 0 && into < musicLength(m);
      sound.volume = clamp(gain, 0, 1);
      if (playing && inside) {
        const want = m.from + into;
        if (sound.paused || Math.abs(sound.currentTime - want) > MUSIC_DRIFT_S) sound.currentTime = want;
        if (sound.paused) void sound.play().catch(() => {});
      } else if (!sound.paused) {
        sound.pause();
      }
    }
  }

  // ---- Voiceovers ----

  /** Lists the microphones. Their names only show once the app has been allowed to use one. */
  async function listMicrophones(): Promise<void> {
    const select = $<HTMLSelectElement>('edit-mic');
    const chosen = select.value;
    const devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []).filter(d => d.kind === 'audioinput');
    select.replaceChildren(...devices.map((d, i) => {
      const option = document.createElement('option');
      option.value = d.deviceId;
      option.textContent = d.label || (d.deviceId === 'default' ? 'Default microphone' : `Microphone ${i + 1}`);
      return option;
    }));
    if (devices.some(d => d.deviceId === chosen)) select.value = chosen;
    $('edit-mic-row').hidden = devices.length === 0;
  }

  /** Plays the timeline from the playhead while recording, so you speak over the pictures. Pressing again stops. */
  async function toggleRecording(): Promise<void> {
    if (recorder) {
      recorder.stop();
      return;
    }
    if (timeline.pieces.length === 0) {
      host.status('Add clips to the timeline first, then talk over them.');
      return;
    }
    let stream: MediaStream;
    try {
      const deviceId = $<HTMLSelectElement>('edit-mic').value;
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, autoGainControl: false, noiseSuppression: true } });
    } catch (error) {
      host.status(`Couldn't use the microphone: ${(error as Error).message ?? error}. Check it's plugged in, and allowed under Windows' microphone privacy settings.`);
      return;
    }
    void listMicrophones();
    const chunks: Blob[] = [];
    const take = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    if (time >= duration(timeline) - 0.05) time = 0;
    const start = time;
    take.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    take.addEventListener('stop', () => {
      recorder = null;
      stream.getTracks().forEach(track => track.stop());
      renderRecording();
      pause();
      void (async () => {
        try {
          host.status('Saving your voiceover');
          const near = timeline.pieces[0]?.path ?? null;
          const path = await host.saveRecording(await new Blob(chunks, { type: 'audio/webm' }).arrayBuffer(), near);
          const file = await host.loadAudio(path);
          audioUrls.set(path, file.url);
          const next = addVoice(timeline, file, start);
          selected = next.voice.at(-1)!.id;
          commit(next);
          host.status(`Added your voiceover, saved as ${file.name}. Drag it to move it, or its ends to trim it.`);
        } catch (error) {
          host.status(`Couldn't save the voiceover: ${(error as Error).message ?? error}`);
        }
      })();
    });
    recorder = take;
    take.start(250);
    renderRecording();
    host.status('Recording. Speak over the pictures, then press Stop.');
    await play();
  }

  function renderRecording(): void {
    const button = $('edit-record');
    button.textContent = recorder ? '■ Stop' : '● Record voice';
    button.classList.toggle('recording', recorder != null);
    $('edit-stage').classList.toggle('recording', recorder != null);
  }

  async function addMusicFile(path: string, at: number, credit?: Credit): Promise<void> {
    try {
      const file = await host.loadAudio(path);
      audioUrls.set(path, file.url);
      const next = addMusic(addToBin(timeline, [{ path, name: file.name, duration: file.duration, ...(credit ? { credit } : {}) }]), { ...file, credit }, at);
      selected = next.music.at(-1)!.id;
      commit(next);
      host.status(`Added ${file.name}. Drag it to move it, or its ends to trim it.`);
    } catch (error) {
      host.status((error as Error).message ?? String(error));
    }
  }

  // ---- Editing ----

  function addClips(paths: string[], at?: number): void {
    const clips = host.clips();
    const added = paths.flatMap(path => {
      const clip = clips.find(c => c.path === path);
      return clip ? [{ path, from: 0, to: clip.duration }] : [];
    });
    if (added.length === 0) return;
    // Everything already laid out moves with its clip, so an intro at the start pushes it all along.
    const next = follow(timeline, addPieces(timeline, added, at));
    commit(next);
    if (timeline.pieces.length === added.length) fit();
  }

  function split(): void {
    const next = splitAt(timeline, time);
    if (next === timeline) {
      host.status(timeline.pieces.length ? 'Too close to a cut to split here.' : 'Add clips to the timeline first.');
      return;
    }
    const at = locate(next, time);
    selected = at?.piece.id ?? null;
    commit(next);
  }

  function removeSelected(): void {
    if (!selected) return;
    commit(follow(timeline, removeItem(timeline, selected)));
  }

  // ---- Drawing ----

  const x = (seconds: number) => seconds * pps;
  const timeAtX = (clientX: number) => {
    const lanes = $('edit-lanes').getBoundingClientRect();
    return Math.max(0, (clientX - lanes.left) / pps);
  };

  function fit(): void {
    const width = $('edit-timeline').clientWidth - 40;
    const length = duration(timeline);
    if (length > 0 && width > 0) pps = clamp(width / length, MIN_PPS, MAX_PPS);
    fitted = true;
    renderZoom();
    render();
  }

  function renderZoom(): void {
    $<HTMLInputElement>('edit-zoom').value = String(Math.log(pps / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS));
  }

  function setZoom(next: number, anchorTime = time): void {
    const scroller = $('edit-timeline');
    const anchorOffset = x(anchorTime) - scroller.scrollLeft;
    pps = clamp(next, MIN_PPS, MAX_PPS);
    renderZoom();
    render();
    scroller.scrollLeft = x(anchorTime) - anchorOffset;
  }

  function renderTime(): void {
    $('edit-time').textContent = `${host.clock(time, true)} / ${host.clock(duration(timeline), true)}`;
  }

  function renderPlayhead(follow = false): void {
    const head = $('edit-playhead');
    head.style.left = `${x(time)}px`;
    if (follow) {
      const scroller = $('edit-timeline');
      const at = x(time);
      if (at < scroller.scrollLeft || at > scroller.scrollLeft + scroller.clientWidth - 30) scroller.scrollLeft = at - 60;
    }
  }

  function renderRuler(width: number): void {
    const step = TICK_STEPS.find(s => s * pps >= 70) ?? TICK_STEPS.at(-1)!;
    const ticks: HTMLElement[] = [];
    for (let t = 0; x(t) <= width; t += step) {
      const tick = document.createElement('span');
      tick.className = 'edit-tick';
      tick.style.left = `${x(t)}px`;
      tick.textContent = host.clock(t, step < 1);
      ticks.push(tick);
    }
    $('edit-ruler').replaceChildren(...ticks);
  }

  function pieceBlock(piece: Piece, start: number): HTMLElement {
    const block = document.createElement('div');
    block.className = 'edit-piece';
    block.dataset.id = piece.id;
    block.style.left = `${x(start)}px`;
    block.style.width = `${Math.max(2, x(pieceLength(piece)))}px`;
    block.style.setProperty('--hue', String(hue(piece.path)));
    if (piece.id === selected) block.classList.add('selected');
    if (!previews.has(piece.path)) block.classList.add('waiting');
    block.title = `${nameOf(piece.path)}\n${host.clock(piece.from, true)} to ${host.clock(piece.to, true)} of the clip (${host.clock(pieceLength(piece), true)})${piece.dials === false ? '\nNo dials on this clip' : ''}`;
    block.classList.toggle('no-dials', piece.dials === false);
    wantStrip(piece.path);
    const strip = strips.get(piece.path);
    const clipLength = previews.get(piece.path)?.duration;
    if (strip && clipLength) block.append(thumbnails(piece, strip, clipLength));
    // The clip's own sound along the bottom, so speaking and other loud moments are easy to find.
    wantWave(piece.path);
    const sound = waves.get(piece.path);
    const fileLength = clipLength ?? host.clips().find(c => c.path === piece.path)?.duration;
    if (sound?.length && fileLength) block.append(waveCanvas(piece.from, pieceLength(piece), fileLength, sound, CLIP_WAVE_PX, 'edit-wave clip', 'rgba(150, 240, 200, 0.95)'));
    block.append(volumeLine(piece));
    const index = timeline.pieces.indexOf(piece);
    const fades = pieceFades(timeline, index);
    const width = Math.max(2, x(pieceLength(piece)));
    for (const which of ['in', 'out'] as const) {
      const seconds = which === 'in' ? fades.fadeIn : fades.fadeOut;
      const blocked = transitionLength(timeline, which === 'in' ? index : index + 1) > 0;
      if (seconds > 0) {
        const shade = document.createElement('span');
        shade.className = `edit-vfade ${which}`;
        shade.style.width = `${x(seconds)}px`;
        block.append(shade);
      }
      if (blocked || width < 40) continue;
      const handle = document.createElement('span');
      handle.className = `edit-fade-handle ${which}`;
      handle.dataset.fade = which;
      handle.style[which === 'in' ? 'left' : 'right'] = `${clamp(x(seconds), 10, width / 2) - 6}px`;
      handle.title = `Drag to fade ${which === 'in' ? 'in from black' : 'out to black'}${seconds > 0 ? ` (${seconds.toFixed(1)} s)` : ''}`;
      block.append(handle);
    }
    const label = document.createElement('span');
    label.className = 'edit-label';
    label.textContent = nameOf(piece.path);
    const length = document.createElement('span');
    length.className = 'edit-length';
    length.textContent = host.clock(pieceLength(piece), true);
    block.append(label, length, edge('from'), edge('to'));
    return block;
  }

  /** The clip's volume line over its sound, with a dot at each point. */
  function volumeLine(piece: Piece): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.classList.add('edit-env');
    svg.dataset.env = piece.id;
    const width = Math.max(2, x(pieceLength(piece)));
    const tall = CLIP_WAVE_PX;
    svg.setAttribute('viewBox', `0 0 ${width} ${tall}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const y = (gain: number) => 2 + (1 - gain) * (tall - 4);
    const px = (clipTime: number) => x(clipTime - piece.from);
    const points = piece.volume ?? [];
    const line = [[0, y(volumeAt(points, piece.from))], ...points.filter(p => p.at > piece.from && p.at < piece.to).map(p => [px(p.at), y(p.gain)]), [width, y(volumeAt(points, piece.to))]];
    const path = document.createElementNS(ns, 'polyline');
    path.setAttribute('points', line.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' '));
    svg.append(path);
    points.forEach((p, k) => {
      if (p.at < piece.from || p.at > piece.to) return;
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', px(p.at).toFixed(1));
      dot.setAttribute('cy', y(p.gain).toFixed(1));
      dot.setAttribute('r', '4');
      dot.dataset.point = String(k);
      svg.append(dot);
    });
    return svg;
  }

  /** Where a pointer is on a piece's volume line: the moment in the clip and the level. */
  function onLine(piece: Piece, event: PointerEvent): VolumePoint & { block: DOMRect } {
    const block = $('edit-lanes').querySelector<HTMLElement>(`.edit-piece[data-id="${piece.id}"] .edit-env`)!.getBoundingClientRect();
    return {
      at: clamp(piece.from + (event.clientX - block.left) / pps, piece.from, piece.to),
      gain: clamp(1 - (event.clientY - block.top - 2) / (block.height - 4), 0, 1),
      block,
    };
  }

  /** The point near the pointer, if any. */
  function pointNear(piece: Piece, event: PointerEvent): number {
    const { block } = onLine(piece, event);
    const points = piece.volume ?? [];
    let best = -1;
    let bestDistance = POINT_GRAB_PX;
    points.forEach((p, k) => {
      const dx = block.left + x(p.at - piece.from) - event.clientX;
      const dy = block.top + 2 + (1 - p.gain) * (block.height - 4) - event.clientY;
      const distance = Math.hypot(dx, dy);
      if (distance <= bestDistance) {
        best = k;
        bestDistance = distance;
      }
    });
    return best;
  }

  /** As many frames as fit along a piece, each the one from that moment in the clip. */
  function thumbnails(piece: Piece, strip: { url: string; frames: number; aspect: number }, clipLength: number): HTMLElement {
    const row = document.createElement('div');
    row.className = 'edit-thumbs';
    const tall = 94;
    const wide = tall * strip.aspect;
    const across = Math.max(2, x(pieceLength(piece)));
    const count = Math.min(200, Math.ceil(across / wide));
    for (let k = 0; k < count; k++) {
      const at = piece.from + ((k + 0.5) * wide) / pps;
      const frame = Math.min(strip.frames - 1, Math.max(0, Math.floor((at / clipLength) * strip.frames)));
      const cell = document.createElement('span');
      cell.style.width = `${wide}px`;
      cell.style.backgroundImage = `url("${strip.url}")`;
      cell.style.backgroundSize = `${strip.frames * wide}px ${tall}px`;
      cell.style.backgroundPosition = `${-frame * wide}px 0`;
      row.append(cell);
    }
    return row;
  }

  /** The sound's shape across the stretch of the file that plays. */
  /** The sound's shape across the stretch of the file that plays: `from` for `length` seconds of a file `fileLength` long. */
  /**
   * A sound's shape, one screen pixel to one drawn pixel however long the sound and however far in
   * the timeline is zoomed. A canvas can only be so wide, so a long one is drawn as a row of tiles.
   */
  function waveCanvas(from: number, length: number, fileLength: number, wave: number[], tall: number, className = 'edit-wave', colour = 'rgba(255, 255, 255, 0.45)'): HTMLElement {
    const across = Math.min(WAVE_MAX_PX, Math.max(2, Math.round(x(length))));
    // The timeline is redrawn on every change, so a waveform that hasn't changed is reused rather than drawn again.
    const key = [from, length, fileLength, wave.length, tall, className, colour, across].join('|');
    const kept = drawnWaves.get(key);
    if (kept && kept.used !== redraws) {
      kept.used = redraws;
      return kept.row;
    }
    const row = document.createElement('div');
    row.className = `${className} tiled`;
    for (let left = 0; left < across; left += WAVE_TILE_PX) {
      const width = Math.min(WAVE_TILE_PX, across - left);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = tall;
      canvas.style.width = `${(width / across) * 100}%`;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = colour;
      for (let px = 0; px < width; px++) {
        const at = from + ((left + px) / across) * length;
        const level = wave[Math.min(wave.length - 1, Math.floor((at / fileLength) * wave.length))] ?? 0;
        const h = Math.max(1, level * tall);
        ctx.fillRect(px, (tall - h) / 2, 1, h);
      }
      row.append(canvas);
    }
    if (drawnWaves.size >= 80) drawnWaves.clear();
    drawnWaves.set(key, { row, used: redraws });
    return row;
  }

  function musicBlock(m: MusicItem): HTMLElement {
    const block = document.createElement('div');
    block.className = 'edit-music';
    block.dataset.id = m.id;
    block.style.left = `${x(m.start)}px`;
    block.style.width = `${Math.max(2, x(musicLength(m)))}px`;
    if (m.id === selected) block.classList.add('selected');
    block.title = `${m.name}\nStarts at ${host.clock(m.start, true)}, plays for ${host.clock(musicLength(m), true)}`;
    const fadeIn = document.createElement('span');
    fadeIn.className = 'edit-fade in';
    fadeIn.style.width = `${x(m.fadeIn)}px`;
    const fadeOut = document.createElement('span');
    fadeOut.className = 'edit-fade out';
    fadeOut.style.width = `${x(m.fadeOut)}px`;
    const label = document.createElement('span');
    label.className = 'edit-label';
    label.textContent = `♪ ${m.name}`;
    wantWave(m.path);
    const wave = waves.get(m.path);
    if (wave?.length) block.append(waveCanvas(m.from, musicLength(m), m.duration, wave, timeline.voice.includes(m) ? 32 : 38));
    block.append(fadeIn, fadeOut, label, edge('from'), edge('to'));
    return block;
  }

  function cutMarker(piece: Piece, index: number, start: number): HTMLElement {
    const marker = document.createElement('div');
    const length = transitionLength(timeline, index);
    marker.className = `edit-cut${length > 0 ? ' has' : ''}${selected === `cut:${piece.id}` ? ' selected' : ''}`;
    marker.dataset.cut = piece.id;
    const width = Math.max(14, x(length));
    marker.style.left = `${x(start + length / 2) - width / 2}px`;
    marker.style.width = `${width}px`;
    const label = TRANSITIONS.find(t => t.kind === piece.transition?.kind)?.label;
    marker.title = length > 0 ? `${label}, ${length.toFixed(1)} s. Click to change it.` : 'A straight cut. Click to add a transition.';
    marker.textContent = length > 0 ? '⧖' : '+';
    return marker;
  }

  function titleBlock(t: TitleItem): HTMLElement {
    const block = document.createElement('div');
    block.className = 'edit-title';
    block.dataset.id = t.id;
    block.style.left = `${x(t.start)}px`;
    block.style.width = `${Math.max(2, x(t.length))}px`;
    block.style.setProperty('--title-accent', t.style.accent);
    if (t.id === selected) block.classList.add('selected');
    block.title = `${t.text}\nAt ${host.clock(t.start, true)} for ${host.clock(t.length, true)}`;
    const label = document.createElement('span');
    label.className = 'edit-label';
    label.textContent = `T  ${t.text.split('\n')[0] || 'Title'}`;
    block.append(label, edge('from'), edge('to'));
    return block;
  }

  function edge(which: 'from' | 'to'): HTMLElement {
    const handle = document.createElement('span');
    handle.className = `edit-edge ${which}`;
    handle.dataset.edge = which;
    return handle;
  }

  function render(): void {
    if (!visible) return;
    redraws += 1;
    const length = duration(timeline);
    const musicEnd = Math.max(0, ...[...timeline.music, ...timeline.voice].map(m => m.start + musicLength(m)), ...timeline.titles.map(t => t.start + t.length), ...timeline.blurs.map(b => b.start + b.length), ...timeline.captions.map(c => c.start + c.length), ...timeline.insets.map(i => i.start + insetLength(i)));
    const width = Math.max($('edit-timeline').clientWidth, x(Math.max(length, musicEnd)) + 200);
    $('edit-lanes').style.width = `${width}px`;
    renderRuler(width);
    const starts = pieceStarts(timeline);
    $('edit-video-lane').replaceChildren(videoHint, ...timeline.pieces.map((p, i) => pieceBlock(p, starts[i])), ...timeline.pieces.slice(1).map((p, i) => cutMarker(p, i + 1, starts[i + 1])));
    const end = document.createElement('div');
    end.className = 'edit-end';
    end.style.left = `${x(length)}px`;
    end.title = 'The video ends here. Music still playing fades out with it, unless you\'ve asked it to keep playing.';
    const pictures = videoLength(timeline);
    if (length > pictures + 0.05) {
      const tail = document.createElement('div');
      tail.className = 'edit-tail';
      tail.style.left = `${x(pictures)}px`;
      tail.style.width = `${x(length - pictures)}px`;
      tail.textContent = 'Black while the music plays on';
      tail.title = `${host.clock(length - pictures, true)} of black after the last clip, while music set to keep playing finishes. Titles still show over it.`;
      $('edit-video-lane').append(tail);
    }
    $('edit-music-lane').replaceChildren(musicHint, ...timeline.music.map(musicBlock), end);
    $('edit-voice-lane').replaceChildren(voiceHint, ...timeline.voice.map(v => {
      const block = musicBlock(v);
      block.classList.add('voice');
      block.querySelector('.edit-label')!.textContent = `🎙 ${v.name}`;
      return block;
    }));
    voiceHint.hidden = timeline.voice.length > 0;
    $('edit-title-lane').replaceChildren(titleHint, ...timeline.titles.map(titleBlock));
    $('edit-blur-lane').replaceChildren(blurHint, ...timeline.blurs.map(blurBlock));
    $('edit-inset-lane').replaceChildren(insetHint, ...timeline.insets.map(insetBlock));
    insetHint.hidden = timeline.insets.length > 0;
    blurHint.hidden = timeline.blurs.length > 0;
    $('edit-caption-lane').replaceChildren(captionHint, ...timeline.captions.map(captionBlock));
    captionHint.hidden = timeline.captions.length > 0;
    titleHint.hidden = timeline.titles.length > 0;
    const marker = $('edit-drop');
    marker.hidden = dropIndex == null;
    marker.style.top = `${$('edit-video-lane').offsetTop}px`;
    marker.style.height = `${$('edit-video-lane').offsetHeight}px`;
    if (dropIndex != null) marker.style.left = `${x(dropIndex < starts.length ? starts[dropIndex] : length)}px`;
    videoHint.hidden = timeline.pieces.length > 0;
    musicHint.hidden = timeline.music.length > 0;
    renderPlayhead();
    renderTime();
    renderInspector();
    // The blur boxes show which one is picked, so they follow the selection too.
    const blurLayer = $('edit-blurs');
    if (blurLayer.style.width) renderBlurs(parseFloat(blurLayer.style.width), parseFloat(blurLayer.style.height));
    const insetLayer = $('edit-insets');
    if (insetLayer.style.width) renderInsets(parseFloat(insetLayer.style.width), parseFloat(insetLayer.style.height));
    $<HTMLButtonElement>('edit-undo').disabled = past.length === 0;
    $<HTMLButtonElement>('edit-redo').disabled = future.length === 0;
    $<HTMLButtonElement>('edit-split').disabled = timeline.pieces.length === 0;
    $<HTMLButtonElement>('edit-delete').disabled = !selected;
    $('edit-summary').textContent = timeline.pieces.length
      ? `${timeline.pieces.length} piece${timeline.pieces.length === 1 ? '' : 's'}, ${host.clock(length)}${timeline.music.length ? `, ${timeline.music.length} music` : ''}${timeline.voice.length ? `, ${timeline.voice.length} voiceover${timeline.voice.length === 1 ? '' : 's'}` : ''}${timeline.titles.length ? `, ${timeline.titles.length} title${timeline.titles.length === 1 ? '' : 's'}` : ''}${timeline.captions.length ? `, ${timeline.captions.length} subtitle${timeline.captions.length === 1 ? '' : 's'}` : ''}${timeline.insets.length ? `, ${timeline.insets.length} picture in picture` : ''}`
      : '';
  }

  function renderBin(): void {
    if (!visible) return;
    const used = new Map<string, number>();
    for (const p of timeline.pieces) used.set(p.path, (used.get(p.path) ?? 0) + 1);
    const clips = [...host.clips()].sort((a, b) => a.clockTime - b.clockTime);
    $('edit-bin-count').textContent = clips.length ? `${clips.length} clip${clips.length === 1 ? '' : 's'}` : 'No clips yet';
    $<HTMLButtonElement>('edit-add-all').disabled = clips.length === 0;
    $('edit-bin').replaceChildren(...clips.map(c => {
      const item = document.createElement('li');
      item.draggable = true;
      item.tabIndex = 0;
      item.style.setProperty('--hue', String(hue(c.path)));
      item.title = `${c.name}\nDrag onto the timeline, or double-click to add it to the end. Drag onto Picture in picture to show it in a window over the others, such as a webcam.`;
      const when = document.createElement('span');
      when.className = 'bin-time';
      when.textContent = new Date(c.clockTime * 1000).toLocaleTimeString('en-GB');
      const length = document.createElement('span');
      length.className = 'bin-length';
      length.textContent = host.clock(c.duration);
      const name = document.createElement('span');
      name.className = 'bin-name';
      name.textContent = c.name;
      item.append(when, length, name);
      if (used.has(c.path)) {
        const badge = document.createElement('span');
        badge.className = 'bin-used';
        badge.textContent = used.get(c.path) === 1 ? 'Used' : `Used ${used.get(c.path)}x`;
        item.append(badge);
      }
      item.addEventListener('dragstart', event => {
        event.dataTransfer!.setData(CLIP_TYPE, c.path);
        event.dataTransfer!.effectAllowed = 'copy';
      });
      item.addEventListener('dblclick', () => addClips([c.path]));
      item.addEventListener('keydown', event => {
        if (event.key === 'Enter') addClips([c.path]);
      });
      return item;
    }));
    renderMusicBin();
  }

  /** Music waiting to go on the music track, to drag where it's wanted. */
  function renderMusicBin(): void {
    if (!visible) return;
    const bin = timeline.bin ?? [];
    const used = new Map<string, number>();
    for (const m of timeline.music) used.set(m.path, (used.get(m.path) ?? 0) + 1);
    $('edit-music-bin-count').textContent = bin.length ? `Music (${bin.length})` : 'Music';
    // Once there's music here, each track's tooltip says what to do, which leaves room for the clips.
    $('edit-music-bin-hint').hidden = bin.length > 0;
    $('edit-music-bin-hint').textContent = 'Music you add, or download from Free music, waits here. Drag it onto the music track, or double-click to put it at the playhead.';
    $('edit-music-bin').replaceChildren(...bin.map(track => {
      const item = document.createElement('li');
      const id = `file:${track.path}`;
      item.draggable = true;
      item.tabIndex = 0;
      item.classList.toggle('playing', previewing === id);
      item.title = `${track.name}${track.credit ? `\nby ${track.credit.creator}` : ''}\nDrag onto the music track, or double-click to put it at the playhead.`;
      const play = document.createElement('button');
      play.className = 'edit-library-play';
      play.textContent = previewing === id ? '❚❚' : '▶';
      play.title = previewing === id ? 'Stop listening' : 'Listen';
      play.addEventListener('click', event => {
        event.stopPropagation();
        void toggleFilePreview(track);
      });
      play.addEventListener('dblclick', event => event.stopPropagation());
      const name = document.createElement('span');
      name.className = 'bin-music-name';
      name.textContent = track.name;
      const length = document.createElement('span');
      length.className = 'bin-length';
      length.textContent = host.clock(track.duration);
      const remove = document.createElement('button');
      remove.className = 'bin-remove';
      remove.textContent = '×';
      remove.title = 'Take it out of the bin. It stays on the music track wherever you\'ve used it, and the file isn\'t deleted.';
      remove.addEventListener('click', event => {
        event.stopPropagation();
        if (previewing === id) stopPreview();
        commit(removeFromBin(timeline, track.path));
      });
      remove.addEventListener('dblclick', event => event.stopPropagation());
      item.append(play, name, length, remove);
      const notes = [track.credit?.required ? 'Credit needed' : '', used.has(track.path) ? (used.get(track.path) === 1 ? 'Used' : `Used ${used.get(track.path)}x`) : ''].filter(Boolean);
      if (notes.length) {
        const note = document.createElement('span');
        note.className = 'bin-music-notes';
        note.textContent = notes.join(' · ');
        item.append(note);
      }
      if (previewing === id) item.append(previewBar(track.duration));
      item.addEventListener('dragstart', event => {
        binDragging = track;
        event.dataTransfer!.setData(MUSIC_TYPE, track.path);
        event.dataTransfer!.effectAllowed = 'copy';
      });
      item.addEventListener('dragend', () => {
        binDragging = null;
        musicGhost.remove();
      });
      const place = () => void addMusicFile(track.path, Math.min(time, Math.max(0, duration(timeline) - 1)), track.credit);
      item.addEventListener('dblclick', place);
      item.addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.target === item) place();
      });
      return item;
    }));
  }

  let binDragging: BinTrack | null = null;
  const musicGhost = document.createElement('div');
  musicGhost.className = 'edit-music edit-music-ghost';

  /** Music files picked or dropped, put in the bin rather than on the music track. */
  async function collectMusic(paths: string[], credit?: Credit): Promise<void> {
    const found: BinTrack[] = [];
    const failed: string[] = [];
    for (const path of paths) {
      try {
        const file = await host.loadAudio(path);
        audioUrls.set(path, file.url);
        found.push({ path, name: file.name, duration: file.duration, ...(credit ? { credit } : {}) });
      } catch (error) {
        failed.push((error as Error).message ?? String(error));
      }
    }
    if (found.length) commit(addToBin(timeline, found));
    if (failed.length && !found.length) host.status(failed[0]);
    else if (found.length) host.status(`Put ${found.length === 1 ? `"${found[0].name}"` : `${found.length} tracks`} in the music bin${failed.length ? ` (${failed.length} couldn't be read)` : ''}. Drag onto the music track, or double-click to put it at the playhead.`);
  }

  let inspected: string | null = null;

  function renderInspector(): void {
    const piece = timeline.pieces.find(p => p.id === selected);
    const voice = timeline.voice.find(m => m.id === selected);
    const music = timeline.music.find(m => m.id === selected) ?? voice;
    $('edit-music-heading').textContent = voice ? 'Voiceover' : 'Music';
    $<HTMLInputElement>('edit-duck').value = String(Math.round(timeline.duck * 100));
    $('edit-duck-value').textContent = `${Math.round(timeline.duck * 100)}%`;
    $<HTMLInputElement>('edit-clip-volume').value = String(Math.round(timeline.clipVolume * 100));
    $('edit-clip-volume-value').textContent = `${Math.round(timeline.clipVolume * 100)}%`;
    const title = timeline.titles.find(t => t.id === selected);
    const blur = timeline.blurs.find(b => b.id === selected);
    $('edit-blur-panel').hidden = !blur;
    if (blur) renderBlurPanel(blur);
    if (selected) browsing = false;
    $('edit-library-panel').hidden = !browsing;
    if (!browsing && previewing && !previewing.startsWith('file:')) stopPreview();
    const inset = timeline.insets.find(i => i.id === selected);
    $('edit-inset-panel').hidden = !inset;
    if (inset) renderInsetPanel(inset);
    const caption = timeline.captions.find(c => c.id === selected);
    $('edit-caption-panel').hidden = !caption;
    if (caption) renderCaptionPanel(caption);
    renderSpeech();
    const cutIndex = selected?.startsWith('cut:') ? timeline.pieces.findIndex(p => p.id === selected!.slice(4)) : -1;
    $('edit-piece-panel').hidden = !piece;
    $('edit-music-panel').hidden = !music;
    $('edit-title-panel').hidden = !title;
    $('edit-cut-panel').hidden = cutIndex < 1;
    const anything = Boolean(piece || music || title || blur || caption || inset || cutIndex >= 1 || browsing);
    $('edit-nothing').hidden = anything;
    $('edit-sound-panel').hidden = anything;
    // Something newly picked starts at the top of its own panel.
    if (selected !== inspected) {
      inspected = selected;
      $('edit-inspector').scrollTop = 0;
    }
    if (cutIndex >= 1) renderCutPanel(cutIndex);
    if (title) renderTitlePanel(title);
    if (piece) {
      $('edit-piece-name').textContent = nameOf(piece.path);
      renderPieceSound(piece);
      renderFramingPanel(piece);
      $('edit-piece-range').textContent = `Uses ${host.clock(piece.from, true)} to ${host.clock(piece.to, true)} of the clip, ${host.clock(pieceLength(piece), true)} long.`;
    }
    if (music) {
      $('edit-music-name').textContent = music.name;
      const focused = document.activeElement;
      const set = (id: string, value: number) => {
        const input = $<HTMLInputElement>(id);
        if (focused !== input) input.value = String(Number(value.toFixed(1)));
      };
      set('edit-music-volume', Math.round(music.volume * 100));
      $('edit-music-volume-value').textContent = `${Math.round(music.volume * 100)}%`;
      set('edit-music-start', music.start);
      set('edit-music-fade-in', music.fadeIn);
      set('edit-music-fade-out', music.fadeOut);
      $('edit-music-credit').hidden = !music.credit;
      if (music.credit) {
        $('edit-music-credit-text').textContent = creditLine(music.credit);
        $('edit-music-credit-note').textContent = music.credit.required
          ? 'The licence asks for this credit. It\'s saved in a text file beside the video when you export, ready to paste into the description.'
          : 'No credit is needed, but it\'s saved beside the export anyway, as a thank you to the artist.';
      }
      $('edit-music-run-on-row').hidden = Boolean(voice);
      $<HTMLInputElement>('edit-music-run-on').checked = music.runOn === true;
      $('edit-music-duck-row').hidden = Boolean(voice);
      $<HTMLInputElement>('edit-music-duck-speech').checked = timeline.duckSpeech;
      $('edit-music-duck-note').hidden = Boolean(voice);
      $('edit-music-duck-note').textContent = timeline.captions.length
        ? `It dips by ${Math.round(timeline.duck * 100)}%, set under Sound, wherever there are subtitles.`
        : 'This goes by the subtitles, so tick it and the clips are listened to for speech first.';
      $('edit-music-range').textContent = `Plays ${host.clock(musicLength(music), true)} of ${host.clock(music.duration)}${music.from > 0 ? `, from ${host.clock(music.from, true)} into the song` : ''}.`;
    }
  }

  function renderCutPanel(index: number): void {
    const piece = timeline.pieces[index];
    $('edit-cut-names').textContent = `${nameOf(timeline.pieces[index - 1].path)} to ${nameOf(piece.path)}`;
    const kind = $<HTMLSelectElement>('edit-cut-kind');
    if (document.activeElement !== kind) kind.value = piece.transition?.kind ?? '';
    const length = $<HTMLInputElement>('edit-cut-length');
    if (document.activeElement !== length) length.value = String(piece.transition?.duration ?? DEFAULT_TRANSITION_S);
    length.disabled = !piece.transition;
    const real = transitionLength(timeline, index);
    $('edit-cut-note').textContent = piece.transition && real < piece.transition.duration - 1e-3
      ? `Held to ${real.toFixed(1)} s, as a transition can take at most half of the shorter piece.`
      : piece.transition ? 'The two pieces overlap by this much, so the video gets shorter by the same amount.' : 'A straight cut from one piece to the next.';
  }

  function renderPieceSound(piece: Piece): void {
    const index = timeline.pieces.indexOf(piece);
    const fades = pieceFades(timeline, index);
    const put = (id: string, value: number, blocked: boolean) => {
      const input = $<HTMLInputElement>(id);
      if (document.activeElement !== input) input.value = String(Number(value.toFixed(1)));
      input.disabled = blocked;
    };
    const intoBlocked = transitionLength(timeline, index) > 0;
    const outBlocked = transitionLength(timeline, index + 1) > 0;
    put('edit-piece-fade-in', fades.fadeIn, intoBlocked);
    put('edit-piece-fade-out', fades.fadeOut, outBlocked);
    $('edit-piece-fade-note').textContent = intoBlocked || outBlocked
      ? `The ${intoBlocked && outBlocked ? 'start and end have' : intoBlocked ? 'start has' : 'end has'} a transition, which takes the place of a fade there.`
      : 'The picture fades from and to black, dials too, and the sound with it. Titles stay on top.';
    $<HTMLInputElement>('edit-piece-dials').checked = piece.dials !== false;
    $('edit-piece-dials-note').textContent = piece.dials === false ? 'Off for this clip, in the preview and the export.' : '';
    const count = piece.volume?.length ?? 0;
    $('edit-piece-volume-note').textContent = count ? `${count} volume point${count === 1 ? '' : 's'}.` : 'As filmed.';
    $<HTMLButtonElement>('edit-piece-volume-clear').disabled = count === 0;
  }

  function renderFramingPanel(piece: Piece): void {
    const framing = piece.framing;
    const start = framing?.start ?? WHOLE_FRAME;
    const end = framing?.end ?? start;
    const put = (id: string, value: number) => {
      const input = $<HTMLInputElement>(id);
      if (document.activeElement !== input) input.value = String(Math.round(value * 100));
    };
    put('edit-frame-zoom', start.zoom);
    put('edit-frame-x', start.x);
    put('edit-frame-y', start.y);
    put('edit-frame-zoom-end', end.zoom);
    put('edit-frame-x-end', end.x);
    put('edit-frame-y-end', end.y);
    $<HTMLInputElement>('edit-frame-moving').checked = Boolean(framing?.end);
    $('edit-frame-end').hidden = !framing?.end;
    $('edit-frame-zoom-value').textContent = `${Math.round(start.zoom * 100)}%`;
    $('edit-frame-zoom-end-value').textContent = `${Math.round(end.zoom * 100)}%`;
    $<HTMLButtonElement>('edit-frame-reset').disabled = !framing;
  }

  function renderTitlePanel(t: TitleItem): void {
    const focused = document.activeElement;
    const put = (id: string, value: string | number | boolean) => {
      const input = $<HTMLInputElement>(id);
      if (focused === input) return;
      if (input.type === 'checkbox') input.checked = Boolean(value);
      else input.value = typeof value === 'number' ? String(Number(value.toFixed(2))) : String(value);
    };
    put('edit-title-text', t.text);
    put('edit-title-sub', t.subtitle);
    put('edit-title-start', t.start);
    put('edit-title-length', t.length);
    const s = t.style;
    put('edit-title-place', s.place);
    put('edit-title-shape', s.shape);
    put('edit-title-font', s.font);
    put('edit-title-size', Math.round(s.size * 1000) / 10);
    put('edit-title-text-colour', s.textColor);
    put('edit-title-sub-colour', s.subColor);
    put('edit-title-accent', s.accent);
    put('edit-title-panel-colour', s.panel);
    put('edit-title-panel-opacity', Math.round(s.panelOpacity * 100));
    put('edit-title-spacing', Math.round(s.spacing * 100));
    put('edit-title-bold', s.bold);
    put('edit-title-italic', s.italic);
    put('edit-title-upper', s.uppercase);
    put('edit-title-shadow', s.shadow);
    put('edit-title-in', s.motionIn);
    put('edit-title-out', s.motionOut);
    put('edit-title-motion-time', s.motionTime);
    if (focused !== $('edit-title-template-name')) $<HTMLInputElement>('edit-title-template-name').value = s.name;
    $('edit-title-logo-note').textContent = s.logo ? 'A picture is shown beside the text.' : 'None. PNG with a clear background works best.';
    $<HTMLButtonElement>('edit-title-logo-remove').disabled = !s.logo;
  }

  // ---- Pointer work on the timeline ----

  function pieceAt(target: EventTarget | null): { block: HTMLElement; edge: 'from' | 'to' | null } | null {
    const el = target as HTMLElement | null;
    const block = el?.closest<HTMLElement>('.edit-piece, .edit-music, .edit-title, .edit-blur, .edit-caption, .edit-inset');
    if (!block) return null;
    return { block, edge: (el?.dataset.edge as 'from' | 'to' | undefined) ?? null };
  }

  /** Where a piece dropped at this point would go, between the pieces either side. */
  function insertionIndex(clientX: number, ignore?: string): number {
    const at = timeAtX(clientX);
    const pieces = timeline.pieces.filter(p => p.id !== ignore);
    let start = 0;
    for (let i = 0; i < pieces.length; i++) {
      const length = pieceLength(pieces[i]);
      if (at < start + length / 2) return i;
      start += length;
    }
    return pieces.length;
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const cut = (event.target as HTMLElement).closest<HTMLElement>('.edit-cut');
    if (cut) {
      transitionAtCut(cut.dataset.cut!);
      return;
    }
    const hit = pieceAt(event.target);
    const lanes = $('edit-lanes');
    lanes.setPointerCapture(event.pointerId);
    // A fade handle at the top of a piece: drag it in for a longer fade.
    const fadeHandle = (event.target as HTMLElement).closest<HTMLElement>('.edit-fade-handle');
    if (fadeHandle && hit) {
      selected = hit.block.dataset.id!;
      drag = { kind: 'fade', id: selected, which: fadeHandle.dataset.fade as 'in' | 'out', base: timeline };
      render();
      return;
    }
    // The volume line of the selected piece: grab a point to move it, double-click one to remove it, or click to add one.
    const envelope = (event.target as Element).closest?.('.edit-env') as SVGElement | null;
    const lined = envelope && timeline.pieces.find(p => p.id === envelope.dataset.env);
    if (lined && lined.id === selected) {
      const near = pointNear(lined, event);
      const points = [...(lined.volume ?? [])];
      // Pointer events don't count clicks, so a second click on the same point soon after is a double-click.
      const again = near >= 0 && lastPointClick?.id === lined.id && lastPointClick.index === near && performance.now() - lastPointClick.when < DOUBLE_CLICK_MS;
      lastPointClick = near >= 0 ? { id: lined.id, index: near, when: performance.now() } : null;
      if (again) {
        lastPointClick = null;
        points.splice(near, 1);
        commit(setVolumePoints(timeline, lined.id, points));
        host.status('Removed the volume point.');
        return;
      }
      let index = near;
      const base = timeline;
      if (index < 0) {
        const at = onLine(lined, event);
        points.push({ at: at.at, gain: at.gain });
        points.sort((a, b) => a.at - b.at);
        index = points.findIndex(p => p.at === at.at && p.gain === at.gain);
        timeline = setVolumePoints(timeline, lined.id, points);
        render();
      }
      drag = { kind: 'volume', id: lined.id, index, base };
      showLevel(timeline.pieces.find(p => p.id === lined.id)!.volume![index]);
      return;
    }
    // Dragging along the ruler zooms, keeping the moment you grabbed under the pointer. A click moves the playhead.
    if ((event.target as HTMLElement).closest('#edit-ruler')) {
      drag = { kind: 'zoom', startX: event.clientX, startPps: pps, anchor: timeAtX(event.clientX), moved: false };
      return;
    }
    if (!hit) {
      selected = null;
      drag = { kind: 'seek' };
      seek(timeAtX(event.clientX));
      render();
      return;
    }
    const id = hit.block.dataset.id!;
    selected = id;
    const piece = timeline.pieces.find(p => p.id === id);
    const music = timeline.music.find(m => m.id === id) ?? timeline.voice.find(m => m.id === id);
    const title = timeline.titles.find(m => m.id === id);
    const blur = timeline.blurs.find(b => b.id === id);
    const caption = timeline.captions.find(c => c.id === id);
    const inset = timeline.insets.find(i => i.id === id);
    if (inset) {
      drag = hit.edge
        ? { kind: 'inset-trim', id, edge: hit.edge, base: timeline }
        : { kind: 'inset-move', id, startX: event.clientX, moved: false, base: timeline, original: inset.start };
      // Showing the window straight away makes it easy to place.
      if (time < inset.start || time >= inset.start + insetLength(inset)) seek(inset.start + Math.min(0.5, insetLength(inset) / 2));
    } else if (caption) {
      drag = hit.edge
        ? { kind: 'caption-trim', id, edge: hit.edge, base: timeline }
        : { kind: 'caption-move', id, startX: event.clientX, moved: false, base: timeline, original: caption.start };
      if (time < caption.start || time >= caption.start + caption.length) seek(caption.start + Math.min(0.2, caption.length / 2));
    } else if (blur) {
      drag = hit.edge
        ? { kind: 'blur-trim', id, edge: hit.edge, base: timeline }
        : { kind: 'blur-move', id, startX: event.clientX, moved: false, base: timeline, original: blur.start };
      // Showing the blur straight away makes it easy to place.
      if (time < blur.start || time > blur.start + blur.length) seek(blur.start + Math.min(0.5, blur.length / 2));
    } else if (title) {
      lastStyle = title.style;
      drag = hit.edge
        ? { kind: 'title-trim', id, edge: hit.edge, base: timeline }
        : { kind: 'title-move', id, startX: event.clientX, moved: false, base: timeline, original: title.start };
    } else if (piece) {
      drag = hit.edge
        ? { kind: 'piece-trim', id, edge: hit.edge, startX: event.clientX, base: timeline, original: piece[hit.edge] }
        : { kind: 'piece-move', id, startX: event.clientX, moved: false, base: timeline };
    } else if (music) {
      drag = hit.edge
        ? { kind: 'music-trim', id, edge: hit.edge, base: timeline }
        : { kind: 'music-move', id, startX: event.clientX, moved: false, base: timeline, original: music.start };
    }
    if (piece && !hit.edge) {
      // Clicking a piece shows where you clicked, as well as selecting it.
      seek(timeAtX(event.clientX));
    }
    render();
  }

  /** The last pointer move of a drag, replayed as the timeline scrolls under a pointer held near its edge. */
  let lastMove: PointerEvent | null = null;
  let scrolling = false;
  /** When the pointer reached the edge, so holding it there scrolls faster and faster. */
  let edgeSince = 0;

  /**
   * Scrolls the timeline while something is dragged near its left or right edge, faster the closer
   * it is, so a clip or song can be taken somewhere off screen.
   */
  function autoScroll(): void {
    if (!drag || !lastMove || drag.kind === 'zoom' || drag.kind === 'seek') {
      scrolling = false;
      return;
    }
    const scroller = $('edit-timeline');
    const box = scroller.getBoundingClientRect();
    const zone = 60;
    const into = lastMove.clientX < box.left + zone ? lastMove.clientX - (box.left + zone)
      : lastMove.clientX > box.right - zone ? lastMove.clientX - (box.right - zone) : 0;
    if (into === 0) {
      scrolling = false;
      edgeSince = 0;
      return;
    }
    if (!edgeSince) edgeSince = performance.now();
    const held = (performance.now() - edgeSince) / 1000;
    const before = scroller.scrollLeft;
    scroller.scrollLeft = before + Math.sign(into) * Math.min(24, 3 + Math.abs(into) / 3) * Math.min(8, 1 + held * 1.5);
    const moved = scroller.scrollLeft - before;
    if (moved !== 0) {
      // Drags that go by how far the pointer has moved count the scroll as moving too.
      if ('startX' in drag) drag.startX -= moved;
      onPointerMove(lastMove);
    }
    requestAnimationFrame(autoScroll);
  }

  function onPointerMove(event: PointerEvent): void {
    if (drag) {
      lastMove = event;
      if (!scrolling) {
        scrolling = true;
        requestAnimationFrame(autoScroll);
      }
    }
    if (!drag) {
      const hit = pieceAt(event.target);
      const envelope = (event.target as Element).closest?.('.edit-env') as SVGElement | null;
      const lined = envelope && envelope.dataset.env === selected ? timeline.pieces.find(p => p.id === selected) : null;
      $('edit-lanes').style.cursor = hit?.edge || (event.target as HTMLElement).closest?.('.edit-fade-handle') ? 'ew-resize'
        : lined ? (pointNear(lined, event) >= 0 ? 'move' : 'copy') : '';
      return;
    }
    if (drag.kind === 'seek') {
      seek(timeAtX(event.clientX));
      return;
    }
    if (drag.kind === 'fade') {
      const fading = drag.id;
      const piece = drag.base.pieces.find(p => p.id === fading)!;
      const block = $('edit-lanes').querySelector<HTMLElement>(`.edit-piece[data-id="${fading}"]`)!.getBoundingClientRect();
      const seconds = Math.max(0, (drag.which === 'in' ? event.clientX - block.left : block.right - event.clientX) / pps);
      const snapped = seconds < 6 / pps ? 0 : Math.round(seconds * 10) / 10;
      timeline = setPieceFades(drag.base, fading, drag.which === 'in' ? { fadeIn: snapped } : { fadeOut: snapped });
      host.status(snapped > 0 ? `Fade ${drag.which} of ${snapped.toFixed(1)} s on ${nameOf(piece.path)}.` : `No fade ${drag.which}.`);
      render();
      void showFrame();
      return;
    }
    if (drag.kind === 'volume') {
      const id = drag.id;
      const piece = timeline.pieces.find(p => p.id === id)!;
      const points = [...(piece.volume ?? [])];
      const k = drag.index;
      const at = onLine(piece, event);
      // A point stays between its neighbours, so the line never doubles back.
      const low = k > 0 ? points[k - 1].at + 0.01 : piece.from;
      const high = k < points.length - 1 ? points[k + 1].at - 0.01 : piece.to;
      points[k] = { at: clamp(at.at, low, Math.max(low, high)), gain: Math.round(at.gain * 100) / 100 };
      timeline = setVolumePoints(timeline, id, points);
      showLevel(points[k]);
      render();
      return;
    }
    if (drag.kind === 'zoom') {
      const moved = event.clientX - drag.startX;
      if (!drag.moved && Math.abs(moved) < DRAG_START_PX) return;
      drag.moved = true;
      setZoom(drag.startPps * 2 ** (moved / ZOOM_DRAG_PX), drag.anchor);
      return;
    }
    if (drag.kind === 'piece-move') {
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_START_PX) return;
      drag.moved = true;
      dropIndex = insertionIndex(event.clientX, drag.id);
      // Shown against the list without the piece, which is where it'll be put back.
      const moving = drag.id;
      const without = timeline.pieces.filter(p => p.id !== moving);
      const starts = pieceStarts({ ...timeline, pieces: without });
      const marker = $('edit-drop');
      marker.hidden = false;
      marker.style.left = `${x(dropIndex < starts.length ? starts[dropIndex] : duration({ ...timeline, pieces: without }))}px`;
      $('edit-lanes').querySelector<HTMLElement>(`.edit-piece[data-id="${drag.id}"]`)?.classList.add('dragging');
      return;
    }
    if (drag.kind === 'piece-trim') {
      const trimming = drag.id;
      const piece = drag.base.pieces.find(p => p.id === trimming)!;
      const clipDuration = previews.get(piece.path)?.duration ?? host.clips().find(c => c.path === piece.path)?.duration ?? piece.to;
      const delta = (event.clientX - drag.startX) / pps;
      timeline = follow(drag.base, trimPiece(drag.base, drag.id, drag.edge, drag.original + delta, clipDuration));
      const trimmed = timeline.pieces.find(p => p.id === trimming)!;
      const index = timeline.pieces.indexOf(trimmed);
      // The player shows the frame at the edge being moved, so you can see where the cut falls.
      const starts = pieceStarts(timeline);
      time = drag.edge === 'from' ? starts[index] : starts[index] + pieceLength(trimmed) - 0.001;
      void showFrame();
      render();
      return;
    }
    if (drag.kind === 'music-move') {
      const delta = (event.clientX - drag.startX) / pps;
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_START_PX) return;
      drag.moved = true;
      timeline = changeMusic(drag.base, drag.id, { start: snapToCut(Math.max(0, drag.original + delta)) });
      render();
      return;
    }
    if (drag.kind === 'music-trim') {
      timeline = trimMusic(drag.base, drag.id, drag.edge, timeAtX(event.clientX));
      render();
    }
    if (drag.kind === 'inset-move') {
      const delta = (event.clientX - drag.startX) / pps;
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_START_PX) return;
      drag.moved = true;
      timeline = changeInset(drag.base, drag.id, { start: snapToCut(Math.max(0, drag.original + delta)) });
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'inset-trim') {
      timeline = trimInset(drag.base, drag.id, drag.edge, snapToCut(timeAtX(event.clientX)));
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'blur-move') {
      const delta = (event.clientX - drag.startX) / pps;
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_START_PX) return;
      drag.moved = true;
      timeline = changeBlur(drag.base, drag.id, { start: snapToCut(Math.max(0, drag.original + delta)) });
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'blur-trim') {
      timeline = trimBlur(drag.base, drag.id, drag.edge, snapToCut(timeAtX(event.clientX)));
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'caption-move') {
      const delta = (event.clientX - drag.startX) / pps;
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_START_PX) return;
      drag.moved = true;
      timeline = changeCaption(drag.base, drag.id, { start: Math.max(0, drag.original + delta) });
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'caption-trim') {
      timeline = trimCaption(drag.base, drag.id, drag.edge, timeAtX(event.clientX));
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'title-move') {
      const delta = (event.clientX - drag.startX) / pps;
      if (!drag.moved && Math.abs(event.clientX - drag.startX) < DRAG_START_PX) return;
      drag.moved = true;
      timeline = changeTitle(drag.base, drag.id, { start: snapToCut(Math.max(0, drag.original + delta)) });
      render();
      drawTitles();
      return;
    }
    if (drag.kind === 'title-trim') {
      timeline = trimTitle(drag.base, drag.id, drag.edge, snapToCut(timeAtX(event.clientX)));
      render();
      drawTitles();
    }
  }

  let lastPointClick: { id: string; index: number; when: number } | null = null;

  function showLevel(point: VolumePoint): void {
    host.status(`Volume ${Math.round(point.gain * 100)}% at ${host.clock(point.at, true)} in the clip. Double-click a point to remove it.`);
  }

  /** Music starting close to a cut or the start snaps to it, which is usually what's wanted. */
  function snapToCut(start: number): number {
    const snap = 8 / pps;
    const points = [0, ...pieceStarts(timeline), duration(timeline)];
    const near = points.find(p => Math.abs(p - start) < snap);
    return near ?? start;
  }

  function onPointerUp(event: PointerEvent): void {
    const finished = drag;
    drag = null;
    $('edit-lanes').releasePointerCapture?.(event.pointerId);
    if (finished?.kind === 'zoom' && !finished.moved) {
      seek(finished.anchor);
      return;
    }
    if (!finished || finished.kind === 'seek' || finished.kind === 'zoom') return;
    if (finished.kind === 'volume' || finished.kind === 'fade') {
      if (timeline !== finished.base) commit(timeline, finished.base);
      else render();
      return;
    }
    if (finished.kind === 'piece-move') {
      const index = dropIndex;
      dropIndex = null;
      if (finished.moved && index != null) {
        const next = follow(timeline, movePiece(timeline, finished.id, index));
        const order = (t: Timeline) => t.pieces.map(p => p.id).join();
        if (order(next) !== order(timeline)) {
          commit(next);
          return;
        }
      }
      render();
      return;
    }
    if ((finished.kind === 'music-move' || finished.kind === 'title-move' || finished.kind === 'blur-move' || finished.kind === 'caption-move' || finished.kind === 'inset-move') && !finished.moved) {
      render();
      return;
    }
    if (timeline !== finished.base) commit(timeline, finished.base);
    else render();
  }

  // ---- Wiring ----

  // A clip's size is only known once its preview has loaded, so its framing is worked out again then.
  for (const player of players) player.addEventListener('loadedmetadata', placeAll);

  const lanes = $('edit-lanes');
  lanes.addEventListener('pointerdown', onPointerDown);
  lanes.addEventListener('pointermove', onPointerMove);
  lanes.addEventListener('pointerup', onPointerUp);
  lanes.addEventListener('pointercancel', onPointerUp);

  $('edit-timeline').addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom(pps * (event.deltaY < 0 ? 1.25 : 0.8), timeAtX(event.clientX));
  }, { passive: false });

  const videoLane = $('edit-video-lane');
  // Only the drop marker moves while a clip is dragged over. Drawing the whole timeline on every
  // dragover, which comes many times a second, swamped a big project and swapped the lane's
  // contents out from under the pointer, firing yet more drag events.
  const showDrop = (index: number | null) => {
    if (index === dropIndex) return;
    dropIndex = index;
    const marker = $('edit-drop');
    marker.hidden = index == null;
    if (index == null) return;
    const starts = pieceStarts(timeline);
    marker.style.top = `${videoLane.offsetTop}px`;
    marker.style.height = `${videoLane.offsetHeight}px`;
    marker.style.left = `${x(index < starts.length ? starts[index] : videoLength(timeline))}px`;
  };
  videoLane.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes(CLIP_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    showDrop(insertionIndex(event.clientX));
  });
  videoLane.addEventListener('dragleave', event => {
    // Moving between the blocks inside the lane isn't leaving it.
    if (videoLane.contains(event.relatedTarget as Node)) return;
    showDrop(null);
  });
  videoLane.addEventListener('drop', event => {
    const path = event.dataTransfer?.getData(CLIP_TYPE);
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    document.body.classList.remove('dragging');
    const at = insertionIndex(event.clientX);
    dropIndex = null;
    addClips([path], at);
  });

  // A clip dropped on the picture in picture track goes in a window over the others, from where it's dropped.
  const insetLane = $('edit-inset-lane');
  insetLane.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes(CLIP_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    insetLane.classList.add('drop');
  });
  insetLane.addEventListener('dragleave', event => {
    if (!insetLane.contains(event.relatedTarget as Node)) insetLane.classList.remove('drop');
  });
  insetLane.addEventListener('drop', event => {
    const path = event.dataTransfer?.getData(CLIP_TYPE);
    insetLane.classList.remove('drop');
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    document.body.classList.remove('dragging');
    void addInsetFile(path, snapToCut(Math.max(0, timeAtX(event.clientX))));
  });
  const insetLayer = $('edit-insets');
  insetLayer.addEventListener('pointerdown', onInsetDown);
  insetLayer.addEventListener('pointermove', onInsetMove);
  insetLayer.addEventListener('pointerup', onInsetUp);
  insetLayer.addEventListener('pointercancel', onInsetUp);
  insetLayer.addEventListener('wheel', event => {
    const box = (event.target as HTMLElement).closest<HTMLElement>('.edit-inset-window');
    const inset = box && timeline.insets.find(i => i.id === box.dataset.inset);
    if (!inset) return;
    event.preventDefault();
    sliderBase ??= timeline;
    timeline = changeInset(timeline, inset.id, { zoom: clamp(inset.zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08), 1, MAX_INSET_ZOOM) });
    selected = inset.id;
    render();
    drawTitles();
    clearTimeout(wheelDone);
    wheelDone = window.setTimeout(() => {
      if (sliderBase && sliderBase !== timeline) commit(timeline, sliderBase);
      sliderBase = null;
    }, 400);
  }, { passive: false });
  let wheelDone = 0;

  $('edit-add-video').addEventListener('click', async () => {
    const paths = await host.pickVideos();
    if (!paths.length) return;
    const added = await host.addVideos(paths);
    host.status(added.length ? `Added ${added.length === 1 ? added[0].name : `${added.length} videos`} to the clips. Drag onto the timeline, or onto Picture in picture for a window over the others.` : 'Couldn\'t read those videos.');
  });
  $('edit-record-screen').addEventListener('click', () => {
    pause();
    host.recordScreen(made => void placeRecording(made));
  });

  /** A finished screen recording goes on the end of the timeline, with the webcam in a window over it from the same moment. */
  async function placeRecording(made: { screen: string; webcam: string | null }): Promise<void> {
    const at = videoLength(timeline);
    const added = await host.addVideos([made.screen, ...(made.webcam ? [made.webcam] : [])]);
    const screen = added.find(c => c.path === made.screen);
    if (!screen) {
      host.status('The recording couldn\'t be read.');
      return;
    }
    addClips([screen.path]);
    if (made.webcam && added.some(c => c.path === made.webcam)) await addInsetFile(made.webcam, at);
    seek(at);
    host.status(made.webcam ? 'Added your recording, with the webcam in the corner. Crop and move the webcam window to suit.' : 'Added your recording to the end of the timeline.');
  }

  // Music files dropped from Explorer go on the music track, where they're dropped.
  const pane = $('edit-pane');
  pane.addEventListener('drop', event => {
    const files = Array.from(event.dataTransfer?.files ?? []).map(f => host.pathForFile(f)).filter(p => AUDIO_FILE.test(p));
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    document.body.classList.remove('dragging');
    const onMusicLane = (event.target as HTMLElement).closest('#edit-music-lane');
    if (!onMusicLane) {
      void collectMusic(files);
      return;
    }
    const at = timeAtX(event.clientX);
    void (async () => {
      for (const file of files) await addMusicFile(file, at);
    })();
  });

  // Music dragged from the bin, shown where it would go as it's dragged.
  const musicLane = $('edit-music-lane');
  musicLane.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes(MUSIC_TYPE) || !binDragging) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    const at = Math.max(0, timeAtX(event.clientX));
    musicGhost.style.left = `${x(at)}px`;
    musicGhost.style.width = `${Math.max(4, x(binDragging.duration))}px`;
    musicGhost.textContent = binDragging.name;
    if (!musicGhost.isConnected) musicLane.append(musicGhost);
  });
  musicLane.addEventListener('dragleave', event => {
    if (!musicLane.contains(event.relatedTarget as Node)) musicGhost.remove();
  });
  musicLane.addEventListener('drop', event => {
    const path = event.dataTransfer?.getData(MUSIC_TYPE);
    if (!path) return;
    event.preventDefault();
    event.stopPropagation();
    document.body.classList.remove('dragging');
    musicGhost.remove();
    const track = (timeline.bin ?? []).find(b => b.path === path);
    binDragging = null;
    void addMusicFile(path, Math.max(0, timeAtX(event.clientX)), track?.credit);
  });

  $('edit-add-all').addEventListener('click', () => {
    const clips = [...host.clips()].sort((a, b) => a.clockTime - b.clockTime);
    addClips(clips.map(c => c.path));
    host.status(`Added ${clips.length} clips in the order they were filmed.`);
  });
  $('edit-library-open').addEventListener('click', () => {
    openLibrary();
    renderLibrary();
    // The first time, Jamendo's most popular music, so there's something to listen to straight away.
    if (!library && $<HTMLSelectElement>('edit-library-source').value === 'jamendo') void searchLibrary();
  });
  $('edit-library-source').addEventListener('change', () => {
    library = null;
    renderLibrary();
    void searchLibrary();
  });
  $('edit-library-form').addEventListener('submit', event => {
    event.preventDefault();
    void searchLibrary();
  });
  for (const mood of document.querySelectorAll<HTMLButtonElement>('.edit-library-moods button')) {
    mood.addEventListener('click', () => {
      $<HTMLInputElement>('edit-library-query').value = mood.dataset.mood!;
      void searchLibrary();
    });
  }
  for (const id of ['edit-library-kind', 'edit-library-length', 'edit-library-vocals', 'edit-library-speed']) $(id).addEventListener('change', () => void searchLibrary());
  $('edit-library-more').addEventListener('click', () => void searchLibrary(true));
  libraryPlayer.addEventListener('ended', () => {
    previewing = null;
    renderPreviews();
  });
  $('edit-music-credit-copy').addEventListener('click', () => {
    const credit = timeline.music.find(m => m.id === selected)?.credit;
    if (!credit) return;
    void navigator.clipboard.writeText(creditLine(credit)).then(() => host.status('Copied the credit.'));
  });
  $('edit-add-music').addEventListener('click', async () => {
    const paths = await host.pickAudio();
    if (paths.length) await collectMusic(paths);
  });
  $('edit-play').addEventListener('click', () => { if (playing) pause(); else void play(); });
  $('edit-back').addEventListener('click', () => frameStep(-1));
  $('edit-start').addEventListener('click', () => seek(0));
  for (const done of document.querySelectorAll('#edit-inspector .edit-done')) done.addEventListener('click', deselect);
  $('edit-title-copy').addEventListener('click', copyTitle);
  for (const which of ['in', 'out'] as const) {
    const input = $<HTMLInputElement>(`edit-piece-fade-${which}`);
    input.addEventListener('change', () => {
      if (!selected) return;
      const value = Math.max(0, Number(input.value) || 0);
      commit(setPieceFades(timeline, selected, which === 'in' ? { fadeIn: value } : { fadeOut: value }));
    });
  }
  $('edit-piece-dials').addEventListener('change', event => {
    if (selected) commit(setPieceDials(timeline, selected, (event.target as HTMLInputElement).checked));
  });
  $('edit-piece-volume-clear').addEventListener('click', () => {
    if (selected) commit(setVolumePoints(timeline, selected, []));
  });
  $('edit-title-duplicate').addEventListener('click', duplicateTitle);
  $('edit-paste-title').addEventListener('click', () => pasteTitleAt(time));
  $('edit-forward').addEventListener('click', () => frameStep(1));
  $('edit-split').addEventListener('click', split);
  $('edit-delete').addEventListener('click', removeSelected);
  $('edit-undo').addEventListener('click', undo);
  $('edit-redo').addEventListener('click', redo);
  $('edit-fit').addEventListener('click', fit);
  $('edit-zoom').addEventListener('input', event => {
    const f = Number((event.target as HTMLInputElement).value);
    setZoom(MIN_PPS * (MAX_PPS / MIN_PPS) ** f);
  });
  $('edit-piece-remove').addEventListener('click', removeSelected);
  $('edit-add-title').addEventListener('click', addTitleHere);
  $('edit-show-dials').addEventListener('change', drawTitles);

  // Framing: the sliders move the picture as they go, and count as one change for undo.
  const framedPiece = () => timeline.pieces.find(p => p.id === selected) ?? null;
  let framingBase: Timeline | null = null;
  const framingSlider = (id: string, which: 'start' | 'end', key: keyof View) => {
    const input = $<HTMLInputElement>(id);
    input.addEventListener('input', () => {
      const piece = framedPiece();
      if (!piece) return;
      framingBase ??= timeline;
      const current: Framing = piece.framing ?? { start: { ...WHOLE_FRAME } };
      const view = { ...(which === 'end' ? current.end ?? current.start : current.start), [key]: Number(input.value) / 100 };
      const next: Framing = which === 'end' ? { start: current.start, end: view } : { start: view, end: current.end };
      timeline = setFraming(timeline, piece.id, next);
      // Shows the moment that framing applies to: the start of the piece, or its end.
      const index = timeline.pieces.findIndex(p => p.id === piece.id);
      const begins = pieceStarts(timeline)[index];
      time = which === 'start' ? begins : begins + pieceLength(piece) - 0.05;
      void showFrame();
      render();
    });
    input.addEventListener('change', () => {
      if (framingBase && framingBase !== timeline) commit(timeline, framingBase);
      framingBase = null;
    });
  };
  framingSlider('edit-frame-zoom', 'start', 'zoom');
  framingSlider('edit-frame-x', 'start', 'x');
  framingSlider('edit-frame-y', 'start', 'y');
  framingSlider('edit-frame-zoom-end', 'end', 'zoom');
  framingSlider('edit-frame-x-end', 'end', 'x');
  framingSlider('edit-frame-y-end', 'end', 'y');
  for (const id of ['edit-frame-zoom', 'edit-frame-zoom-end']) $<HTMLInputElement>(id).max = String(MAX_ZOOM * 100);
  $<HTMLInputElement>('edit-frame-moving').addEventListener('change', event => {
    const piece = framedPiece();
    if (!piece) return;
    const start = piece.framing?.start ?? { ...WHOLE_FRAME };
    // A slow zoom starts by moving in a little further than where it begins, as most do.
    const end = (event.target as HTMLInputElement).checked ? { ...start, zoom: Math.min(MAX_ZOOM, start.zoom + 0.3) } : undefined;
    commit(setFraming(timeline, piece.id, { start, end }));
  });
  $('edit-frame-reset').addEventListener('click', () => {
    const piece = framedPiece();
    if (piece) commit(setFraming(timeline, piece.id, null));
  });
  $('edit-record').addEventListener('click', () => { void toggleRecording(); });
  navigator.mediaDevices?.addEventListener('devicechange', () => { void listMicrophones(); });

  const cutPiece = () => (selected?.startsWith('cut:') ? timeline.pieces.find(p => p.id === selected!.slice(4)) ?? null : null);
  $<HTMLSelectElement>('edit-cut-kind').append(...[{ kind: '', label: 'Straight cut' }, ...TRANSITIONS].map(t => {
    const option = document.createElement('option');
    option.value = t.kind;
    option.textContent = t.label;
    return option;
  }));
  $<HTMLSelectElement>('edit-cut-kind').addEventListener('change', event => {
    const piece = cutPiece();
    if (!piece) return;
    const kind = (event.target as HTMLSelectElement).value as TransitionKind | '';
    commit(follow(timeline, setTransition(timeline, piece.id, kind ? { kind, duration: piece.transition?.duration ?? DEFAULT_TRANSITION_S } : null)));
  });
  $<HTMLInputElement>('edit-cut-length').addEventListener('change', event => {
    const piece = cutPiece();
    if (!piece?.transition) return;
    commit(follow(timeline, setTransition(timeline, piece.id, { ...piece.transition, duration: Math.max(0.1, Number((event.target as HTMLInputElement).value) || DEFAULT_TRANSITION_S) })));
  });
  $('edit-cut-all').addEventListener('click', () => {
    const piece = cutPiece();
    if (!piece) return;
    commit(follow(timeline, { ...timeline, pieces: timeline.pieces.map((p, i) => (i === 0 ? p : setTransition({ ...timeline, pieces: [p] }, p.id, piece.transition ?? null).pieces[0])) }));
    host.status(piece.transition ? 'Every cut now has this transition.' : 'Every cut is now a straight cut.');
  });
  $('edit-title-remove').addEventListener('click', removeSelected);
  $('edit-blur-remove').addEventListener('click', removeSelected);

  const selectedCaption = () => timeline.captions.find(c => c.id === selected) ?? null;
  /** Typing or dragging a slider changes the preview straight away, and counts as one change for undo. */
  let captionBase: Timeline | null = null;
  const captionField = (id: string, apply: (input: HTMLInputElement, c: Caption) => Timeline) => {
    const input = $<HTMLInputElement>(id);
    input.addEventListener('input', () => {
      const c = selectedCaption();
      if (!c) return;
      captionBase ??= timeline;
      timeline = apply(input, c);
      render();
      drawTitles();
    });
    input.addEventListener('change', () => {
      if (captionBase && timeline !== captionBase) commit(timeline, captionBase);
      captionBase = null;
    });
  };
  captionField('edit-caption-text', (input, c) => changeCaption(timeline, c.id, { text: input.value }));
  captionField('edit-caption-start', (input, c) => changeCaption(timeline, c.id, { start: Math.max(0, Number(input.value) || 0) }));
  captionField('edit-caption-length', (input, c) => changeCaption(timeline, c.id, { length: Number(input.value) || 0 }));
  captionField('edit-caption-size', input => setCaptionStyle(timeline, { size: Number(input.value) / 1000 }));
  captionField('edit-caption-x', input => setCaptionStyle(timeline, { x: Number(input.value) / 100 }));
  captionField('edit-caption-y', input => setCaptionStyle(timeline, { y: Number(input.value) / 100 }));
  // Enter goes to the next subtitle, as when working down a list. Shift+Enter starts a new line.
  $('edit-caption-text').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    (event.target as HTMLElement).dispatchEvent(new Event('change'));
    $('edit-caption-next').click();
  });
  const stepCaption = (by: number) => {
    const c = selectedCaption();
    if (!c) return;
    const order = [...timeline.captions].sort((a, b) => a.start - b.start);
    const next = order[order.findIndex(o => o.id === c.id) + by];
    if (next) {
      pickCaption(next);
      if (document.activeElement?.id === 'edit-caption-text') $<HTMLTextAreaElement>('edit-caption-text').select();
    }
  };
  $('edit-caption-prev').addEventListener('click', () => stepCaption(-1));
  $('edit-caption-next').addEventListener('click', () => stepCaption(1));
  $('edit-caption-remove').addEventListener('click', removeSelected);
  $('edit-caption-clear').addEventListener('click', () => {
    if (!timeline.captions.length || !window.confirm(`Remove all ${timeline.captions.length} subtitles?`)) return;
    selected = null;
    commit(setCaptions(timeline, []));
  });
  const showCaptions = (event: Event) => {
    commit(setCaptionStyle(timeline, { show: (event.target as HTMLInputElement).checked }));
    drawTitles();
  };
  $('edit-caption-show').addEventListener('change', showCaptions);
  $('edit-captions-show').addEventListener('change', showCaptions);
  $('edit-speech-find').addEventListener('click', () => void findSpeech());
  $('edit-speech-cancel').addEventListener('click', () => void host.cancelSpeech());
  host.onSpeechProgress(progress => {
    const bar = $<HTMLProgressElement>('edit-speech-progress');
    if (progress.stage === 'download') {
      bar.value = progress.fraction;
      $('edit-speech-status').textContent = `Downloading the speech model, ${Math.round(progress.fraction * 100)}%. This only happens once.`;
    } else {
      bar.value = (progress.clip + progress.fraction) / progress.count;
      $('edit-speech-status').textContent = `Listening to clip ${progress.clip + 1} of ${progress.count}, ${Math.round(progress.fraction * 100)}%`;
    }
  });
  const duckSpeech = async (event: Event) => {
    const on = (event.target as HTMLInputElement).checked;
    commit({ ...timeline, duckSpeech: on });
    syncSounds();
    // Dipping goes by the subtitles, so with none yet the clips are listened to first.
    if (on && !timeline.captions.length) {
      await loadSpeechModels();
      if (!$<HTMLButtonElement>('edit-speech-find').disabled) void findSpeech();
    }
  };
  $('edit-duck-speech').addEventListener('change', event => void duckSpeech(event));
  $('edit-music-duck-speech').addEventListener('change', event => void duckSpeech(event));
  $('edit-music-run-on').addEventListener('change', event => {
    if (!selected) return;
    const on = (event.target as HTMLInputElement).checked;
    commit(changeMusic(timeline, selected, { runOn: on }));
    const music = timeline.music.find(m => m.id === selected);
    if (on && music) host.status(music.start + musicLength(music) > videoLength(timeline) + 0.05
      ? 'The video now carries on over black until this music ends. Trim its end to choose when, and its fade out still applies.'
      : 'This music already ends before the last clip does, so nothing changes until it runs past the end.');
  });
  $('edit-add-blur').addEventListener('click', addBlurHere);
  $('edit-add-caption').addEventListener('click', addCaptionHere);
  const blurLayer = $('edit-blurs');
  blurLayer.addEventListener('pointerdown', onBlurDown);
  blurLayer.addEventListener('pointermove', onBlurMove);
  blurLayer.addEventListener('pointerup', onBlurUp);
  blurLayer.addEventListener('pointercancel', onBlurUp);
  const selectedBlur = () => timeline.blurs.find(b => b.id === selected) ?? null;
  /** A blur box changes the preview as you drag a slider, and counts as one change for undo. */
  let blurBase: Timeline | null = null;
  const blurField = (id: string, read: (value: number, b: BlurItem) => Partial<Omit<BlurItem, 'id'>>) => {
    const input = $<HTMLInputElement>(id);
    input.addEventListener('input', () => {
      const b = selectedBlur();
      if (!b) return;
      blurBase ??= timeline;
      timeline = changeBlur(blurBase, b.id, read(Number(input.value), b));
      renderInspector();
      render();
      drawTitles();
    });
    input.addEventListener('change', () => {
      if (blurBase && timeline !== blurBase) commit(timeline, blurBase);
      blurBase = null;
    });
  };
  blurField('edit-blur-start', value => ({ start: Math.max(0, value || 0) }));
  blurField('edit-blur-length', value => ({ length: value || 0 }));
  blurField('edit-blur-strength', value => ({ strength: value / 1000 }));
  blurField('edit-blur-w', value => ({ w: value / 100 }));
  blurField('edit-blur-h', value => ({ h: value / 100 }));
  $<HTMLSelectElement>('edit-blur-shape').addEventListener('change', event => {
    const b = selectedBlur();
    if (b) commit(changeBlur(timeline, b.id, { shape: (event.target as HTMLSelectElement).value as BlurItem['shape'] }));
  });
  $<HTMLInputElement>('edit-blur-follow').addEventListener('change', event => {
    followBlur = (event.target as HTMLInputElement).checked;
    host.status(followBlur ? 'Following: step through the video and drag the blur back over what it hides whenever it drifts.' : 'Dragging the blur now moves all of it.');
  });
  $('edit-blur-still').addEventListener('click', () => {
    const b = selectedBlur();
    if (!b) return;
    const here = blurAt(b, clamp(time - b.start, 0, b.length));
    commit(changeBlur(timeline, b.id, { points: [{ at: 0, ...here }] }));
  });

  const selectedTitle = () => timeline.titles.find(t => t.id === selected) ?? null;
  /** A title box changes the preview as you type or drag, and counts as one change for undo. */
  let titleBase: Timeline | null = null;
  const titleField = (id: string, read: (input: HTMLInputElement) => Partial<Omit<TitleItem, 'id'>>, event = 'input') => {
    const input = $<HTMLInputElement>(id);
    const apply = () => {
      const t = selectedTitle();
      if (!t) return;
      titleBase ??= timeline;
      const change = read(input);
      timeline = changeTitle(timeline, t.id, change);
      if (change.style) lastStyle = timeline.titles.find(m => m.id === t.id)!.style;
      render();
      drawTitles();
    };
    input.addEventListener(event, apply);
    input.addEventListener('change', () => {
      if (event !== 'change') apply();
      if (titleBase && titleBase !== timeline) commit(timeline, titleBase);
      titleBase = null;
    });
  };
  const styled = (id: string, read: (input: HTMLInputElement) => Partial<TitleStyle>, event = 'input') => titleField(id, input => ({ style: { ...selectedTitle()!.style, ...read(input) } }), event);
  titleField('edit-title-text', input => ({ text: input.value }));
  titleField('edit-title-sub', input => ({ subtitle: input.value }));
  titleField('edit-title-start', input => ({ start: Math.max(0, Number(input.value) || 0) }));
  titleField('edit-title-length', input => ({ length: Number(input.value) || 0 }));
  styled('edit-title-place', input => ({ place: input.value as TitleStyle['place'] }), 'change');
  styled('edit-title-shape', input => ({ shape: input.value as TitleStyle['shape'] }), 'change');
  styled('edit-title-font', input => ({ font: input.value }), 'change');
  styled('edit-title-size', input => ({ size: Number(input.value) / 100 }));
  styled('edit-title-text-colour', input => ({ textColor: input.value }));
  styled('edit-title-sub-colour', input => ({ subColor: input.value }));
  styled('edit-title-accent', input => ({ accent: input.value }));
  styled('edit-title-panel-colour', input => ({ panel: input.value }));
  styled('edit-title-panel-opacity', input => ({ panelOpacity: Number(input.value) / 100 }));
  styled('edit-title-spacing', input => ({ spacing: Number(input.value) / 100 }));
  styled('edit-title-bold', input => ({ bold: input.checked }), 'change');
  styled('edit-title-italic', input => ({ italic: input.checked }), 'change');
  styled('edit-title-upper', input => ({ uppercase: input.checked }), 'change');
  styled('edit-title-shadow', input => ({ shadow: input.checked }), 'change');
  styled('edit-title-in', input => ({ motionIn: input.value as TitleStyle['motionIn'] }), 'change');
  styled('edit-title-out', input => ({ motionOut: input.value as TitleStyle['motionOut'] }), 'change');
  styled('edit-title-motion-time', input => ({ motionTime: Math.max(0, Number(input.value) || 0) }));

  $<HTMLSelectElement>('edit-title-font').append(...FONTS.map(font => {
    const option = document.createElement('option');
    option.value = font;
    option.textContent = font;
    return option;
  }));

  $<HTMLSelectElement>('edit-title-template').addEventListener('change', event => {
    const select = event.target as HTMLSelectElement;
    const t = selectedTitle();
    const [kind, ...rest] = select.value.split(':');
    const name = rest.join(':');
    const style = (kind === 'm' ? myStyles : TITLE_TEMPLATES).find(s => s.name === name);
    select.value = '';
    if (!t || !style) return;
    lastStyle = style;
    commit(changeTitle(timeline, t.id, { style: { ...style } }));
  });

  $('edit-title-save').addEventListener('click', async () => {
    const t = selectedTitle();
    if (!t) return;
    const name = $<HTMLInputElement>('edit-title-template-name').value.trim() || 'My title';
    myStyles = await host.saveTitleStyle({ ...t.style, name });
    renderTemplates();
    commit(changeTitle(timeline, t.id, { style: { ...t.style, name } }));
    host.status(`Saved "${name}" with your templates. It's ready in every project.`);
  });
  $('edit-title-forget').addEventListener('click', async () => {
    const name = $<HTMLInputElement>('edit-title-template-name').value.trim();
    if (!myStyles.some(s => s.name === name)) {
      host.status(`"${name}" isn't one of your saved templates. Pick it from the list first.`);
      return;
    }
    myStyles = await host.deleteTitleStyle(name);
    renderTemplates();
    host.status(`Deleted your template "${name}". Titles already using it keep their look.`);
  });
  $('edit-title-apply-all').addEventListener('click', () => {
    const t = selectedTitle();
    if (!t || timeline.titles.length < 2) return;
    commit({ ...timeline, titles: timeline.titles.map(m => ({ ...m, style: { ...t.style } })) });
    host.status(`Every title now has this look.`);
  });
  $<HTMLInputElement>('edit-title-logo').addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    const t = selectedTitle();
    input.value = '';
    if (!file || !t) return;
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      commit(changeTitle(timeline, t.id, { style: { ...t.style, logo: String(reader.result) } }));
      lastStyle = selectedTitle()?.style ?? lastStyle;
    });
    reader.readAsDataURL(file);
  });
  $('edit-title-logo-remove').addEventListener('click', () => {
    const t = selectedTitle();
    if (t) commit(changeTitle(timeline, t.id, { style: { ...t.style, logo: '' } }));
  });
  $('edit-music-remove').addEventListener('click', removeSelected);

  // Sliders change as they move, but count as one change for undo.
  let sliderBase: Timeline | null = null;
  const live = (id: string, apply: (value: number) => Timeline) => {
    const input = $<HTMLInputElement>(id);
    input.addEventListener('input', () => {
      sliderBase ??= timeline;
      timeline = apply(Number(input.value));
      syncSounds();
      render();
    });
    input.addEventListener('change', () => {
      if (sliderBase && sliderBase !== timeline) commit(timeline, sliderBase);
      sliderBase = null;
    });
  };
  live('edit-clip-volume', value => ({ ...timeline, clipVolume: clamp(value / 100, 0, 1) }));
  live('edit-duck', value => ({ ...timeline, duck: clamp(value / 100, 0, 1) }));
  live('edit-music-volume', value => changeMusic(timeline, selected!, { volume: value / 100 }));
  live('edit-music-start', value => changeMusic(timeline, selected!, { start: value }));
  live('edit-music-fade-in', value => changeMusic(timeline, selected!, { fadeIn: value }));
  live('edit-music-fade-out', value => changeMusic(timeline, selected!, { fadeOut: value }));
  const liveInset = (id: string, change: (value: number) => Partial<InsetItem>) => live(id, value => {
    const next = changeInset(timeline, selected!, change(value));
    queueMicrotask(drawTitles);
    return next;
  });
  liveInset('edit-inset-size', value => {
    // Sized about its middle.
    return { size: value / 100 };
  });
  liveInset('edit-inset-zoom', value => ({ zoom: value / 100 }));
  liveInset('edit-inset-crop-x', value => ({ cropX: value / 100 }));
  liveInset('edit-inset-crop-y', value => ({ cropY: value / 100 }));
  liveInset('edit-inset-volume', value => ({ volume: value / 100 }));
  const selectedInset = () => timeline.insets.find(i => i.id === selected) ?? null;
  $('edit-inset-shape').addEventListener('change', event => {
    const i = selectedInset();
    if (i) commit(changeInset(timeline, i.id, { shape: (event.target as HTMLSelectElement).value as InsetItem['shape'] }));
  });
  $('edit-inset-aspect').addEventListener('change', event => {
    const i = selectedInset();
    if (i) commit(changeInset(timeline, i.id, { aspect: Number((event.target as HTMLSelectElement).value) }));
  });
  $('edit-inset-border').addEventListener('change', event => {
    const i = selectedInset();
    if (i) commit(changeInset(timeline, i.id, { border: (event.target as HTMLInputElement).checked }));
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>('.edit-inset-corners button')) {
    button.addEventListener('click', () => {
      const i = selectedInset();
      if (!i) return;
      // A margin of 3% of the width all round, worked out on the picture as it's shown.
      const area = $('edit-insets').getBoundingClientRect();
      const ratio = area.width && area.height ? area.width / area.height : 16 / 9;
      const margin = 0.03;
      const tall = (i.size / i.aspect) * ratio;
      const corner = button.dataset.corner!;
      const x = corner.endsWith('l') ? margin + i.size / 2 : 1 - margin - i.size / 2;
      const y = corner.startsWith('t') ? margin * ratio + tall / 2 : 1 - margin * ratio - tall / 2;
      commit(changeInset(timeline, i.id, { x, y }));
    });
  }
  $('edit-inset-remove').addEventListener('click', removeSelected);

  new ResizeObserver(() => {
    if (!visible) return;
    if (!fitted && timeline.pieces.length) fit();
    else render();
    const at = locate(timeline, time);
    const preview = at && previews.get(at.piece.path);
    if (preview) players.forEach(p => orient(p, preview.rotation));
    drawTitles();
  }).observe($('edit-pane'));

  /** Boxes you type into keep their keys. Sliders and buttons don't, so Space still plays after using one. */
  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    if (el instanceof HTMLInputElement) return !['range', 'checkbox', 'button'].includes(el.type);
    return /^(SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable;
  }

  return {
    /** Handles a key in the Edit tab. Returns whether it did anything. */
    keydown(event: KeyboardEvent): boolean {
      if (typing(event.target)) return false;
      const key = event.key.toLowerCase();
      // Otherwise the button would be pressed again, or the slider moved, as well.
      const focused = event.target as HTMLElement;
      if ((focused instanceof HTMLButtonElement || focused instanceof HTMLInputElement) && [' ', 'arrowleft', 'arrowright', 'home', 'end'].includes(key)) focused.blur();
      if (event.ctrlKey || event.metaKey) {
        if (key === 'c') return copyTitle();
        if (key === 'v') return pasteTitleAt(time);
        if (key === 'd') return duplicateTitle();
        if (key === 'z' && !event.shiftKey) undo();
        else if (key === 'y' || (key === 'z' && event.shiftKey)) redo();
        else return false;
        return true;
      }
      if (event.code === 'Space') {
        if (playing) pause();
        else void play();
      } else if (key === 's') split();
      else if (key === 't') addTitleHere();
      else if (key === 'b') addBlurHere();
      else if (key === 'c') addCaptionHere();
      else if (key === 'r') void toggleRecording();
      else if (key === 'delete' || key === 'backspace') removeSelected();
      else if (key === ',' || key === 'arrowleft') frameStep(event.shiftKey ? -10 : -1);
      else if (key === '.' || key === 'arrowright') frameStep(event.shiftKey ? 10 : 1);
      else if (key === 'escape' && (selected || browsing)) deselect();
      else if (key === 'home') seek(0);
      else if (key === 'end') seek(duration(timeline));
      else if (key === '=' || key === '+') setZoom(pps * 1.5);
      else if (key === '-') setZoom(pps / 1.5);
      else return false;
      return true;
    },
    show(): void {
      visible = true;
      void listMicrophones();
      void loadSpeechModels();
      if (!myStyles.length) void loadStyles();
      renderBin();
      prepareAll();
      requestAnimationFrame(() => {
        if (!fitted && timeline.pieces.length) fit();
        else render();
        void showFrame();
        renderTemplates();
      });
    },
    hide(): void {
      visible = false;
      pause();
    },
    clipsChanged(): void {
      if (visible) renderBin();
    },
    timeline: () => timeline,
    /** Draws the dials and titles again, such as when a map image has arrived. */
    redraw: () => { if (visible) drawTitles(); },
    addMusic: (path: string, at = time) => addMusicFile(path, at),
    restore(saved: Timeline): void {
      timeline = { ...saved, blurs: saved.blurs ?? [], captions: saved.captions ?? [], captionStyle: saved.captionStyle ?? DEFAULT_CAPTION_STYLE, duckSpeech: saved.duckSpeech ?? false, bin: saved.bin ?? [], insets: saved.insets ?? [] };
      past = [];
      future = [];
      selected = null;
      time = 0;
      fitted = false;
    },
  };
}
