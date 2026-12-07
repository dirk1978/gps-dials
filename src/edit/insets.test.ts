import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insetBox, insetCrop, insetsDuring, normaliseInset } from './insets.ts';
import { EMPTY_TIMELINE, addInset, addPieces, changeInset, follow, normaliseTimeline, removeItem, trimInset } from '../edit/timeline.ts';

const webcam = { path: 'C:/rec/Webcam.mp4', name: 'Webcam', duration: 600 };

test('a webcam goes in the bottom right corner, a square window inside the frame', () => {
  const t = addInset({ ...EMPTY_TIMELINE }, webcam, 5);
  const inset = t.insets[0];
  assert.equal(inset.start, 5);
  assert.equal(inset.to, 600);
  const box = insetBox(inset, 1920, 1080);
  assert.equal(box.w, box.h);
  assert.ok(box.x + box.w <= 1920 && box.y + box.h <= 1080);
  assert.ok(box.x > 1920 / 2 && box.y > 1080 / 2);
  assert.equal(box.w % 2, 0);
});

test('the crop takes the window\'s shape out of the webcam\'s picture, zoomed in where asked', () => {
  const t = addInset({ ...EMPTY_TIMELINE }, webcam, 0, { aspect: 1, zoom: 2, cropX: 0, cropY: 1 });
  const crop = insetCrop(t.insets[0], 1920, 1080);
  assert.deepEqual(crop, { x: 0, y: 540, w: 540, h: 540 });
  // A window pushed off the frame is brought back inside it.
  const off = changeInset(t, t.insets[0].id, { x: 2, y: -1 }).insets[0];
  const box = insetBox(off, 1920, 1080);
  assert.equal(box.x + box.w, 1920);
  assert.equal(box.y, 0);
});

test('an inset trims like music, and only the part in a stretch of the video is exported with it', () => {
  let t = addInset({ ...EMPTY_TIMELINE }, webcam, 10);
  const id = t.insets[0].id;
  t = trimInset(t, id, 'from', 20);
  assert.equal(t.insets[0].start, 20);
  assert.equal(t.insets[0].from, 10);
  t = trimInset(t, id, 'to', 50);
  assert.equal(t.insets[0].to, 40);
  assert.deepEqual(insetsDuring(t.insets, 30, 100).map(p => ({ offset: p.offset, from: p.from, length: p.length })), [{ offset: 0, from: 20, length: 20 }]);
  assert.deepEqual(insetsDuring(t.insets, 0, 25).map(p => ({ offset: p.offset, from: p.from, length: p.length })), [{ offset: 20, from: 10, length: 5 }]);
  assert.deepEqual(insetsDuring(t.insets, 60, 70), []);
  assert.equal(removeItem(t, id).insets.length, 0);
});

test('an inset moves with the footage it starts over, and is kept when saved and opened', () => {
  let t = addPieces({ ...EMPTY_TIMELINE }, [{ path: 'screen.mp4', from: 0, to: 100 }]);
  t = addInset(t, webcam, 0, { shape: 'circle', aspect: 16 / 9 });
  const intro = follow(t, addPieces(t, [{ path: 'intro.mp4', from: 0, to: 8 }], 0));
  assert.equal(intro.insets[0].start, 8);
  const saved = normaliseTimeline(JSON.parse(JSON.stringify(intro)));
  assert.deepEqual(saved.insets, intro.insets);
  // A circle is always round, whatever shape was asked for.
  assert.equal(saved.insets[0].aspect, 1);
  assert.equal(normaliseInset({ path: 'x.mp4' }, 'i'), null);
  assert.deepEqual(normaliseTimeline({ pieces: [] }).insets, []);
});
