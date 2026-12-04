import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionBand, captionsDuring, captionsFromSpeech, drawCaption, parseWhisper, speechSpans, wrapCaption, DEFAULT_CAPTION_STYLE } from './captions.ts';
import { addCaption, addMusic, changeCaption, duckGain, duckSpans, EMPTY_TIMELINE, normaliseTimeline, removeItem, setCaptions, setCaptionStyle, trimCaption } from './timeline.ts';
import { mixArgs } from './mix.ts';

const line = (start: number, end: number, text: string) => JSON.stringify({ start, end, text });

test('whisper output keeps the speech and drops sounds and made-up lines', () => {
  const out = [
    line(0, 2400, ' We have the M5 motorway.'),
    line(2400, 4000, ' [Music]'),
    line(4000, 6000, '(water splashing)'),
    line(6000, 30000, ' Junction 5 and 4A'),
    line(30000, 31000, ' Junction 5 and 4A'),
    line(31000, 33000, ' Thanks for watching!'),
    'not json',
    '',
    line(40000, 39000, 'backwards'),
  ].join('\n');
  const lines = parseWhisper(out);
  assert.deepEqual(lines.map(l => l.text), ['We have the M5 motorway.', 'Junction 5 and 4A']);
  assert.equal(lines[0].from, 0);
  assert.ok(lines[1].to < 10, 'a line stretched to the end of its chunk is held to what it takes to say');
});

test('speech lands on the timeline wherever that part of the clip is used', () => {
  const speech = new Map([['a.mp4', [{ from: 1, to: 3, text: 'one' }, { from: 9, to: 9.2, text: 'cut short' }, { from: 20, to: 22, text: 'not used' }]]]);
  let n = 0;
  const caps = captionsFromSpeech([{ path: 'a.mp4', from: 0, to: 9.3 }, { path: 'b.mp4', from: 0, to: 5 }, { path: 'a.mp4', from: 2, to: 4 }], [0, 9.3, 14.3], speech, () => `c${++n}`);
  assert.deepEqual(caps.map(c => [c.text, +c.start.toFixed(2), +c.length.toFixed(2)]), [['one', 1, 2], ['one', 14.3, 1]]);
});

test('talking close together counts as one stretch', () => {
  const caps = [{ id: 'a', start: 0, length: 2, text: '' }, { id: 'b', start: 2.5, length: 1, text: '' }, { id: 'c', start: 8, length: 1, text: '' }];
  assert.deepEqual(speechSpans(caps), [{ start: 0, end: 3.5 }, { start: 8, end: 9 }]);
});

test('subtitles can be edited, trimmed, removed and saved', () => {
  let t = setCaptions(EMPTY_TIMELINE, [{ id: 'a', start: 2, length: 3, text: 'hello' }]);
  t = changeCaption(t, 'a', { text: 'hello there' });
  t = trimCaption(t, 'a', 'from', 3);
  assert.deepEqual(t.captions[0], { id: 'a', start: 3, length: 2, text: 'hello there' });
  t = trimCaption(t, 'a', 'to', 3.1);
  assert.equal(t.captions[0].length, 0.4, 'never shorter than can be read');
  t = addCaption(t, 10);
  t = setCaptionStyle(t, { y: 0.2, size: 1 });
  const saved = normaliseTimeline(JSON.parse(JSON.stringify(t)));
  assert.deepEqual(saved.captions, t.captions);
  assert.deepEqual(saved.captionStyle, { ...DEFAULT_CAPTION_STYLE, y: 0.2, size: 0.1 });
  assert.equal(removeItem(t, 'a').captions.length, 1);
  const old = normaliseTimeline({ pieces: [] });
  assert.deepEqual([old.captions, old.duckSpeech, old.captionStyle], [[], false, DEFAULT_CAPTION_STYLE]);
});

test('the music dips while people talk, only when asked', () => {
  let t = setCaptions(EMPTY_TIMELINE, [{ id: 'a', start: 5, length: 2, text: 'hi' }]);
  t = addMusic(t, { path: 's.mp3', name: 's', duration: 60 }, 0);
  assert.equal(duckGain(t, 6), 1);
  t = { ...t, duckSpeech: true };
  assert.equal(+duckGain(t, 6).toFixed(3), 0.3);
  assert.equal(duckGain(t, 10), 1);
  assert.deepEqual(duckSpans(t), [{ start: 5, end: 7 }]);
  const args = mixArgs({ input: 'in.mp4', hasAudio: true, clipVolume: 1, music: t.music, speech: duckSpans(t), duck: 0.7, duration: 20, output: 'o.mp4' });
  assert.match(args[args.indexOf('-filter_complex') + 1], /volume='1-0\.7\*\(min\(clip\(\(t-4\.6\)\/0\.4,0,1\),clip\(\(7\.4-t\)\/0\.4,0,1\)\)\)':eval=frame/);
});

test('subtitles during a part of the video are on its clock', () => {
  const caps = [{ id: 'a', start: 1, length: 2, text: 'x' }, { id: 'b', start: 6, length: 2, text: 'y' }];
  assert.deepEqual(captionsDuring(caps, 5, 10), [{ id: 'b', start: 1, length: 2, text: 'y' }]);
});

test('long subtitles wrap to three lines at most and stay in the frame', () => {
  const ctx = { measureText: (s: string) => ({ width: s.length * 10 }) } as never;
  assert.deepEqual(wrapCaption(ctx, 'one two three four', 100), ['one two', 'three four']);
  assert.equal(wrapCaption(ctx, 'a b c d e f g h', 10).length, 3);
  const band = captionBand(1920, 1080, { ...DEFAULT_CAPTION_STYLE, y: 1 });
  assert.ok(band.y + band.h <= 1080 && band.y > 800);
  const drawn: string[] = [];
  drawCaption({ ...ctx, font: '', fillStyle: '', textAlign: 'left', textBaseline: 'top', beginPath() {}, roundRect() {}, fill() {}, fillText: (s: string) => drawn.push(s) } as never, 'hello', 1920, 1080, DEFAULT_CAPTION_STYLE);
  assert.deepEqual(drawn, ['hello']);
});
