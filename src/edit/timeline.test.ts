import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audibleMusic, duckExpression, mixArgs, pieceFadeFilter, pieceSoundFilter, volumeExpression } from './mix.ts';
import {
  EMPTY_TIMELINE, MIN_PIECE_S, addMusic, addPieces, changeMusic, duration, locate, movePiece, musicGain, normaliseTimeline,
  pieceStarts, removeItem, splitAt, trimMusic, trimPiece, type Timeline, addTitle, changeTitle, trimTitle, pasteTitle, addBlur, trimBlur, pieceFades, fadeGain, volumeAt, setPieceFades, setVolumePoints, blendAt, sections, setTransition, transitionLength, addVoice, duckGain, DUCK_RAMP_S, setFraming, viewAt, endFade, addToBin, removeFromBin, follow,
  setPieceDials,
} from './timeline.ts';

const three = (): Timeline => addPieces(EMPTY_TIMELINE, [
  { path: 'a.mp4', from: 0, to: 10 },
  { path: 'b.mp4', from: 5, to: 8 },
  { path: 'c.mp4', from: 2, to: 4 },
]);

test('a pasted title is a separate copy at the new time', () => {
  let t = addTitle({ ...EMPTY_TIMELINE }, 5);
  t = changeTitle(t, t.titles[0].id, { text: 'Canal', subtitle: 'Locks', length: 6 });
  const copy = t.titles[0];
  t = pasteTitle(t, copy, 20);
  assert.equal(t.titles.length, 2);
  const pasted = t.titles[1];
  assert.notEqual(pasted.id, copy.id);
  assert.deepEqual([pasted.start, pasted.length, pasted.text, pasted.subtitle], [20, 6, 'Canal', 'Locks']);
  assert.notEqual(pasted.style, copy.style, 'changing the copy\'s look leaves the first alone');
  assert.deepEqual(pasted.style, copy.style);
  assert.equal(pasteTitle(t, copy, -3).titles[2].start, 0);
});

test('a piece fades in and out, but not at an end with a transition', () => {
  let t = three();
  const [a, b] = t.pieces;
  t = setPieceFades(t, a.id, { fadeIn: 2, fadeOut: 3 });
  assert.deepEqual(pieceFades(t, 0), { fadeIn: 2, fadeOut: 3 });
  assert.equal(fadeGain(t.pieces[0], pieceFades(t, 0), 1), 0.5);
  assert.equal(fadeGain(t.pieces[0], pieceFades(t, 0), 5), 1);
  assert.equal(fadeGain(t.pieces[0], pieceFades(t, 0), 9), 1 / 3);
  t = setTransition(t, b.id, { kind: 'fade', duration: 1 });
  assert.deepEqual(pieceFades(t, 0), { fadeIn: 2, fadeOut: 0 }, 'the transition takes the end out');
  t = setPieceFades(t, a.id, { fadeIn: 0 });
  assert.equal(t.pieces[0].fadeIn, undefined);
  // Long fades are held so the two fit in the piece.
  t = three();
  t = setPieceFades(t, t.pieces[0].id, { fadeIn: 8, fadeOut: 8 });
  assert.deepEqual(pieceFades(t, 0), { fadeIn: 8, fadeOut: 2 });
});

test('splitting keeps the fade in on the first half and the fade out on the second', () => {
  let t = three();
  t = setPieceFades(t, t.pieces[0].id, { fadeIn: 1, fadeOut: 2 });
  t = setVolumePoints(t, t.pieces[0].id, [{ at: 4, gain: 0.5 }]);
  t = splitAt(t, 5);
  assert.deepEqual([t.pieces[0].fadeIn, t.pieces[0].fadeOut], [1, undefined]);
  assert.deepEqual([t.pieces[1].fadeIn, t.pieces[1].fadeOut], [undefined, 2]);
  assert.deepEqual(t.pieces[1].volume, [{ at: 4, gain: 0.5 }]);
});

test('the volume line runs straight between its points', () => {
  const points = [{ at: 2, gain: 1 }, { at: 4, gain: 0 }, { at: 6, gain: 0.5 }];
  assert.equal(volumeAt(undefined, 3), 1);
  assert.equal(volumeAt(points, 0), 1);
  assert.equal(volumeAt(points, 3), 0.5);
  assert.equal(volumeAt(points, 5), 0.25);
  assert.equal(volumeAt(points, 9), 0.5);
  let t = setVolumePoints(three(), three().pieces[0].id, []);
  const id = t.pieces[0].id;
  t = setVolumePoints(t, id, [{ at: 6, gain: 2 }, { at: 1, gain: -1 }]);
  assert.deepEqual(t.pieces[0].volume, [{ at: 1, gain: 0 }, { at: 6, gain: 1 }], 'sorted and held between silent and as filmed');
  assert.equal(setVolumePoints(t, id, []).pieces[0].volume, undefined);
  assert.deepEqual(normaliseTimeline(JSON.parse(JSON.stringify(t))).pieces[0].volume, t.pieces[0].volume);
});

test('the export follows the same volume line and fades', () => {
  const points = [{ at: 2, gain: 1 }, { at: 4, gain: 0 }, { at: 6, gain: 0.5 }];
  // Worked out the way ffmpeg would, for a stretch starting 1 s into the clip.
  const expr = volumeExpression(points, 1);
  const run = (t: number) => Function('t', 'lt', 'if_', `return ${expr.replaceAll('if(', 'if_(')}`)(t, (a: number, b: number) => (a < b ? 1 : 0), (c: number, a: number, b: number) => (c ? a : b));
  for (const clip of [0.5, 1.5, 3, 5, 7]) assert.ok(Math.abs(run(clip - 1) - volumeAt(points, clip)) < 1e-9, `at ${clip} s`);
  assert.equal(pieceSoundFilter(undefined, 0, 10), null);
  assert.equal(pieceSoundFilter(undefined, 0, 10, 2, 3), 'afade=t=in:st=0:d=2,afade=t=out:st=7:d=3');
  assert.match(pieceSoundFilter(points, 1, 10)!, /^volume='if\(lt\(\(t\+1\),2\),1,.*':eval=frame$/);
  assert.equal(pieceFadeFilter(10, 0, 4), 'fade=t=out:st=6:d=4');
  assert.equal(pieceFadeFilter(10), null);
});

test('blurs are added, trimmed without moving, removed and saved', () => {
  let t = addBlur(three(), 5);
  const id = t.blurs[0].id;
  t = { ...t, blurs: [{ ...t.blurs[0], points: [{ at: 0, x: 0.3, y: 0.5 }, { at: 3, x: 0.7, y: 0.5 }] }] };
  t = trimBlur(t, id, 'from', 6);
  assert.deepEqual([t.blurs[0].start, t.blurs[0].length], [6, 3]);
  assert.deepEqual(t.blurs[0].points.map(p => [p.at, p.x]), [[0, 0.3], [2, 0.7]], 'each position stays at its moment');
  assert.deepEqual(normaliseTimeline(JSON.parse(JSON.stringify(t))).blurs, t.blurs);
  assert.deepEqual(removeItem(t, id).blurs, []);
  assert.deepEqual(normaliseTimeline({ pieces: [] }).blurs, [], 'older projects have none');
});

test('pieces play back to back', () => {
  const t = three();
  assert.deepEqual(pieceStarts(t), [0, 10, 13]);
  assert.equal(duration(t), 15);
  assert.equal(locate(t, 11)!.piece.path, 'b.mp4');
  assert.equal(locate(t, 11)!.clipTime, 6);
  assert.equal(locate(t, 15)!.index, 2, 'the very end belongs to the last piece');
  assert.equal(locate(EMPTY_TIMELINE, 0), null);
});

test('splitting cuts one piece in two and changes nothing else', () => {
  const t = splitAt(three(), 4);
  assert.equal(t.pieces.length, 4);
  assert.deepEqual(t.pieces.slice(0, 2).map(p => [p.from, p.to]), [[0, 4], [4, 10]]);
  assert.notEqual(t.pieces[0].id, t.pieces[1].id);
  assert.equal(duration(t), 15);
  assert.equal(splitAt(three(), 10 + MIN_PIECE_S / 2).pieces.length, 3, 'too near the start of a piece to split');
  assert.equal(splitAt(t, 0.05).pieces.length, 4, 'too near the start of the timeline to split');
});

test('removing a piece closes the gap', () => {
  const t = three();
  const after = removeItem(t, t.pieces[0].id);
  assert.deepEqual(pieceStarts(after), [0, 3]);
  assert.equal(duration(after), 5);
});

test('moving a piece reorders', () => {
  const t = three();
  assert.deepEqual(movePiece(t, t.pieces[0].id, 2).pieces.map(p => p.path), ['b.mp4', 'c.mp4', 'a.mp4']);
  assert.deepEqual(movePiece(t, t.pieces[2].id, 0).pieces.map(p => p.path), ['c.mp4', 'a.mp4', 'b.mp4']);
  assert.deepEqual(movePiece(t, 'nope', 0), t);
});

test('trims stay inside the clip and keep a minimum length', () => {
  const t = three();
  const id = t.pieces[1].id;
  assert.equal(trimPiece(t, id, 'from', -3, 20).pieces[1].from, 0);
  assert.equal(trimPiece(t, id, 'from', 7.95, 20).pieces[1].from, 8 - MIN_PIECE_S);
  assert.equal(trimPiece(t, id, 'to', 99, 20).pieces[1].to, 20);
  assert.equal(trimPiece(t, id, 'to', 1, 20).pieces[1].to, 5 + MIN_PIECE_S);
});

test('music fades in and out', () => {
  let t = addMusic(EMPTY_TIMELINE, { path: 'song.mp3', name: 'song', duration: 100 }, 10);
  const m = t.music[0];
  assert.equal(musicGain(m, 5), 0);
  assert.equal(musicGain(m, 11), m.volume / 2);
  assert.equal(musicGain(m, 60), m.volume);
  assert.equal(musicGain(m, 109), m.volume / 2);
  assert.equal(musicGain(m, 110), 0);
  t = changeMusic(t, m.id, { fadeIn: 500, volume: 3 });
  assert.equal(t.music[0].fadeIn, 100, 'a fade can\'t be longer than the music');
  assert.equal(t.music[0].fadeOut, 0);
  assert.equal(t.music[0].volume, 1);
});

test('trimming the front of music keeps the rest where it was', () => {
  const t = addMusic(EMPTY_TIMELINE, { path: 'song.mp3', name: 'song', duration: 100 }, 10);
  const id = t.music[0].id;
  const front = trimMusic(t, id, 'from', 25).music[0];
  assert.deepEqual([front.start, front.from, front.to], [25, 15, 100]);
  const tooFar = trimMusic(t, id, 'from', 0).music[0];
  assert.deepEqual([tooFar.start, tooFar.from], [10, 0], 'can\'t pull in sound from before the file starts');
  const back = trimMusic(t, id, 'to', 50).music[0];
  assert.deepEqual([back.start, back.from, back.to], [10, 0, 40]);
});

test('a damaged saved timeline loads what it can', () => {
  const t = normaliseTimeline({
    pieces: [{ id: 'x', path: 'a.mp4', from: 1, to: 3 }, { path: 'bad.mp4', from: 5, to: 2 }, null],
    music: [{ path: 's.mp3', duration: 30, start: -4, volume: 'loud' }],
    clipVolume: 7,
  });
  assert.equal(t.pieces.length, 1);
  assert.equal(t.music.length, 1);
  assert.equal(t.music[0].start, 0);
  assert.equal(t.music[0].volume, 0.8);
  assert.equal(t.clipVolume, 1);
  assert.deepEqual(normaliseTimeline(undefined), EMPTY_TIMELINE);
});

test('the mix copies the picture and lays each song where it belongs', () => {
  const t = addMusic(addMusic(EMPTY_TIMELINE, { path: 'one.mp3', name: 'one', duration: 60 }, 0), { path: 'two.mp3', name: 'two', duration: 60 }, 12.5);
  const late = addMusic(EMPTY_TIMELINE, { path: 'late.mp3', name: 'late', duration: 60 }, 200).music;
  const args = mixArgs({ input: 'in.mp4', hasAudio: true, clipVolume: 0.5, music: [...t.music, ...late], duration: 90, output: 'out.mp4' });
  const filter = args[args.indexOf('-filter_complex') + 1];
  assert.equal(args.filter(a => a === '-i').length, 3, 'music after the end is left out');
  assert.match(filter, /\[0:a\]volume=0\.5/);
  assert.match(filter, /\[2:a\].*adelay=12500:all=1\[m1\]/);
  assert.match(filter, /afade=t=out:st=58:d=2/);
  assert.match(filter, /amix=inputs=3:.*normalize=0/);
  assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2), ['-c:v', 'copy']);
  assert.equal(args[args.indexOf('-t') + 1], '90');
  assert.equal(audibleMusic(late, 90).length, 0);
});

test('no sound at all still makes a file', () => {
  const args = mixArgs({ input: 'in.mp4', hasAudio: false, clipVolume: 1, music: [], duration: 10, output: 'out.mp4' });
  assert.ok(args.includes('-an'));
  assert.ok(!args.includes('-filter_complex'));
});

test('adds, changes and trims titles, and removes them like anything else', () => {
  let t = addTitle({ ...EMPTY_TIMELINE }, 5);
  const [title] = t.titles;
  assert.equal(title.start, 5);
  assert.equal(title.length, 4);
  t = changeTitle(t, title.id, { text: 'Day one', style: { ...title.style, accent: '#00ff00' } });
  assert.equal(t.titles[0].text, 'Day one');
  assert.equal(t.titles[0].style.accent, '#00ff00');
  assert.equal(t.titles[0].style.place, title.style.place);
  t = trimTitle(t, title.id, 'from', 7);
  assert.deepEqual([t.titles[0].start, t.titles[0].length], [7, 2]);
  t = trimTitle(t, title.id, 'to', 7.1);
  assert.equal(t.titles[0].length, 0.5);
  t = removeItem(t, title.id);
  assert.equal(t.titles.length, 0);
});

test('a saved project without titles still opens, and broken titles are dropped', () => {
  assert.deepEqual(normaliseTimeline({ pieces: [], music: [] }).titles, []);
  const kept = normaliseTimeline({ titles: [{ start: 1, length: 3, text: 'Hi', style: { place: 'centre', size: 'big' } }, { text: 'no time' }] }).titles;
  assert.equal(kept.length, 1);
  assert.equal(kept[0].style.place, 'centre');
  assert.equal(typeof kept[0].style.size, 'number');
});

test('a transition overlaps two pieces and shortens the timeline by its length', () => {
  let t = three();
  t = setTransition(t, t.pieces[1].id, { kind: 'fade', duration: 1 });
  assert.equal(transitionLength(t, 1), 1);
  assert.deepEqual(pieceStarts(t), [0, 9, 12]);
  assert.equal(duration(t), 14);
  const blend = blendAt(t, 9.5)!;
  assert.deepEqual([blend.from.piece.path, blend.to.piece.path, blend.kind, blend.progress], ['a.mp4', 'b.mp4', 'fade', 0.5]);
  assert.deepEqual([blend.from.clipTime, blend.to.clipTime], [9.5, 5.5]);
  assert.equal(blendAt(t, 10.5), null);
  assert.equal(locate(t, 9.5)!.piece.path, 'b.mp4', 'the piece coming in is the one shown');
});

test('a transition is held inside short pieces, and the first piece has none', () => {
  let t = three();
  t = setTransition(t, t.pieces[2].id, { kind: 'wipeleft', duration: 5 });
  assert.equal(transitionLength(t, 2), 1, 'half the shorter piece');
  t = setTransition(t, t.pieces[0].id, { kind: 'fade', duration: 1 });
  assert.equal(transitionLength(t, 0), 0);
  t = setTransition(t, t.pieces[2].id, null);
  assert.equal(t.pieces[2].transition, undefined);
});

test('the export is made of pieces and the transitions between them, in order, with nothing lost', () => {
  let t = three();
  t = setTransition(t, t.pieces[1].id, { kind: 'fadeblack', duration: 1 });
  t = setTransition(t, t.pieces[2].id, { kind: 'slideleft', duration: 0.5 });
  const parts = sections(t);
  assert.deepEqual(parts.map(s => s.kind === 'piece' ? ['piece', s.index, s.from, s.to, s.start] : ['transition', s.index, s.transition, s.length, s.start]), [
    ['piece', 0, 0, 9, 0],
    ['transition', 1, 'fadeblack', 1, 9],
    ['piece', 1, 6, 7.5, 10],
    ['transition', 2, 'slideleft', 0.5, 11.5],
    ['piece', 2, 2.5, 4, 12],
  ]);
  const total = parts.reduce((sum, s) => sum + (s.kind === 'piece' ? s.to - s.from : s.length), 0);
  assert.equal(total, duration(t));
});

test('splitting a piece keeps its transition on the first half, and saved transitions load', () => {
  let t = three();
  t = setTransition(t, t.pieces[1].id, { kind: 'fade', duration: 1 });
  t = splitAt(t, 10.5);
  assert.equal(t.pieces[1].transition?.kind, 'fade');
  assert.equal(t.pieces[2].transition, undefined);
  const loaded = normaliseTimeline(JSON.parse(JSON.stringify(t)));
  assert.equal(loaded.pieces[1].transition?.kind, 'fade');
  assert.equal(normaliseTimeline({ pieces: [{ path: 'a', from: 0, to: 1, transition: { kind: 'spin', duration: 1 } }] }).pieces[0].transition, undefined);
});

test('voiceovers sit on their own track, edit like music, and dip the music around them', () => {
  let t = addVoice(three(), { path: 'v.m4a', name: 'Take 1', duration: 4 }, 3);
  const [take] = t.voice;
  assert.deepEqual([take.start, take.volume, take.fadeIn], [3, 1, 0]);
  assert.equal(t.music.length, 0);
  t = changeMusic(t, take.id, { start: 5 });
  assert.equal(t.voice[0].start, 5);
  t = trimMusic(t, take.id, 'to', 7);
  assert.equal(t.voice[0].to, 2);
  assert.equal(duckGain(t, 1), 1, 'well before the voice');
  assert.ok(Math.abs(duckGain(t, 5) - 0.3) < 1e-9, 'under the voice');
  assert.ok(Math.abs(duckGain(t, 5 - DUCK_RAMP_S / 2) - 0.65) < 1e-9, 'easing down');
  assert.equal(duckGain({ ...t, duck: 0 }, 5), 1);
  t = removeItem(t, take.id);
  assert.equal(t.voice.length, 0);
});

test('the export dips the music under each voiceover and mixes the voice in', () => {
  let t = addMusic(three(), { path: 'song.mp3', name: 'Song', duration: 120 }, 0);
  t = addVoice(t, { path: 'v.m4a', name: 'Take', duration: 4 }, 3);
  const args = mixArgs({ input: 'in.mp4', hasAudio: true, clipVolume: 1, music: t.music, voice: t.voice, duck: 0.7, duration: 15, output: 'out.mp4' });
  const filter = args[args.indexOf('-filter_complex') + 1];
  assert.equal(args.filter(a => a === '-i').length, 3);
  assert.match(filter, /\[1:a\].*volume='1-0\.7\*\(min\(clip\(\(t-2\.6\)\/0\.4,0,1\),clip\(\(7\.4-t\)\/0\.4,0,1\)\)\)':eval=frame\[m0\]/);
  assert.match(filter, /\[2:a\].*adelay=3000:all=1\[m1\]/);
  assert.doesNotMatch(filter.split(';')[2], /eval=frame/, 'the voice itself never dips');
  assert.match(filter, /amix=inputs=3/);
  assert.equal(duckExpression([], 0.7), null);
});

test('saved projects without voiceovers still open, and keep their dip', () => {
  const loaded = normaliseTimeline({ pieces: [], music: [] });
  assert.deepEqual([loaded.voice, loaded.duck], [[], 0.7]);
  assert.equal(normaliseTimeline({ voice: [{ path: 'v.m4a', duration: 3 }], duck: 0.4 }).voice[0].volume, 1);
});

test('a piece can be framed in, and move from one framing to another across it', () => {
  let t = three();
  const id = t.pieces[0].id;
  assert.deepEqual(viewAt(t.pieces[0], 3), { zoom: 1, x: 0.5, y: 0.5 });
  t = setFraming(t, id, { start: { zoom: 2, x: 0.2, y: 0.5 } });
  assert.deepEqual(viewAt(t.pieces[0], 7), { zoom: 2, x: 0.2, y: 0.5 });
  t = setFraming(t, id, { start: { zoom: 1, x: 0.5, y: 0.5 }, end: { zoom: 3, x: 1, y: 0 } });
  assert.deepEqual(viewAt(t.pieces[0], 5), { zoom: 2, x: 0.75, y: 0.25 }, 'half way through the piece');
  assert.deepEqual(viewAt(t.pieces[0], 10).zoom, 3);
  t = setFraming(t, id, { start: { zoom: 9, x: 2, y: -1 } });
  assert.deepEqual(t.pieces[0].framing!.start, { zoom: 4, x: 1, y: 0 }, 'held to what makes sense');
  t = setFraming(t, id, { start: { zoom: 1, x: 0.3, y: 0.5 } });
  assert.equal(t.pieces[0].framing, undefined, 'the whole frame, not moving, is no framing');
  t = setFraming(t, id, { start: { zoom: 1.5, x: 0.3, y: 0.5 }, end: { zoom: 1.5, x: 0.7, y: 0.5 } });
  assert.deepEqual(normaliseTimeline(JSON.parse(JSON.stringify(t))).pieces[0].framing, t.pieces[0].framing);
});

test('music still playing at the end fades out with the video', () => {
  let t = addMusic(three(), { path: 'song.mp3', name: 'Song', duration: 200 }, 0);
  const song = t.music[0];
  assert.equal(endFade(song, 15), 2, 'at least the usual fade');
  assert.equal(musicGain(song, 13, 15), song.volume);
  assert.equal(musicGain(song, 14, 15), song.volume / 2);
  assert.equal(musicGain(song, 15, 15), 0);
  assert.equal(endFade({ ...song, to: 10 }, 15), 0, 'music that ends in time keeps its own fade');
  t = changeMusic(t, song.id, { fadeOut: 4 });
  const args = mixArgs({ input: 'in.mp4', hasAudio: false, clipVolume: 1, music: t.music, duration: 15, output: 'out.mp4' });
  const filter = args[args.indexOf('-filter_complex') + 1];
  assert.match(filter, /afade=t=out:st=11:d=4/);
  assert.doesNotMatch(filter, /afade=t=out:st=196/);
});

test('the music bin keeps each file once, and saves with the project', () => {
  const credit = { title: 'Song', creator: 'Band', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', source: 'https://example.com/song', required: true };
  let t = addToBin(EMPTY_TIMELINE, [{ path: 'a.mp3', name: 'a', duration: 60 }, { path: 'b.mp3', name: 'b', duration: 90 }]);
  t = addToBin(t, [{ path: 'a.mp3', name: 'a', duration: 60, credit }]);
  assert.deepEqual(t.bin.map(b => b.path), ['a.mp3', 'b.mp3']);
  assert.equal(t.bin[0].credit?.creator, 'Band');
  const saved = normaliseTimeline(JSON.parse(JSON.stringify({ ...t, bin: [...t.bin, { path: 'c.mp3' }, null] })));
  assert.deepEqual(saved.bin, t.bin);
  assert.deepEqual(normaliseTimeline({ ...t, bin: undefined }).bin, []);
  assert.deepEqual(removeFromBin(t, 'a.mp3').bin.map(b => b.path), ['b.mp3']);
});

test('music asked to keep playing carries the video on over black until it ends', () => {
  let t = addMusic(three(), { path: 'song.mp3', name: 'song', duration: 120 }, 10);
  const pictures = duration(t);
  assert.equal(pictures, 15);
  const id = t.music[0].id;
  t = changeMusic(t, id, { runOn: true, to: 20 });
  assert.equal(duration(t), 30);
  assert.equal(duration(changeMusic(t, id, { to: 3 })), pictures, 'music ending before the clips changes nothing');
  assert.equal(normaliseTimeline(JSON.parse(JSON.stringify(t))).music[0].runOn, true);
  assert.equal(duration({ ...t, pieces: [] }), 0);
});

test('everything moves with its footage when clips are inserted, removed, moved or trimmed', () => {
  // a: 0-10, b: 10-13, c: 13-15.
  let t = addMusic(three(), { path: 'song.mp3', name: 'song', duration: 60 }, 0);
  t = addTitle(t, 11);
  t = { ...t, captions: [{ id: 'c1', start: 11.5, length: 1, text: 'hi' }, { id: 'c2', start: 14, length: 0.5, text: 'end' }] };
  const at = (x: Timeline) => [x.music[0].start, x.titles[0].start, ...x.captions.map(c => c.start)];

  // A 4 s intro at the start pushes everything along.
  const intro = follow(t, addPieces(t, [{ path: 'intro.mp4', from: 0, to: 4 }], 0));
  assert.deepEqual(at(intro), [4, 15, 15.5, 18]);

  // Taking b out: its title goes to where b was, its subtitle goes with it, and c's subtitle moves up.
  const b = t.pieces[1].id;
  const gone = follow(t, removeItem(t, b));
  assert.deepEqual(at(gone), [0, 10, 11]);

  // Moving c to the front takes its subtitle with it.
  const moved = follow(t, movePiece(t, t.pieces[2].id, 0));
  assert.equal(moved.captions.find(c => c.id === 'c2')!.start, 1);
  assert.equal(moved.titles[0].start, 13, 'b now starts at 12');

  // Trimming 2 s off the end of a moves everything after it back by 2.
  const trimmed = follow(t, trimPiece(t, t.pieces[0].id, 'to', 8, 10));
  assert.deepEqual(at(trimmed), [0, 9, 9.5, 12]);

  // Splitting moves nothing.
  assert.deepEqual(at(follow(t, splitAt(t, 12))), at(t));
});

test('dials can be turned off for one piece, and stay off when saved and opened', () => {
  const t = normaliseTimeline({ pieces: [{ id: 'a', path: 'a.mp4', from: 0, to: 5 }, { id: 'b', path: 'b.mp4', from: 0, to: 5 }], music: [], titles: [] });
  const off = setPieceDials(t, 'a', false);
  assert.equal(off.pieces[0].dials, false);
  assert.equal(off.pieces[1].dials, undefined);
  assert.equal(normaliseTimeline(JSON.parse(JSON.stringify(off))).pieces[0].dials, false);
  assert.equal(setPieceDials(off, 'a', true).pieces[0].dials, undefined);
});
