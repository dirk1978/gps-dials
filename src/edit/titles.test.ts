import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { TITLE_TEMPLATES, drawTitle, normaliseStyle, titleBounds, titlesDuring, type TitleCtx, type TitleItem } from './titles.ts';

const title = (style = TITLE_TEMPLATES[0], extra: Partial<TitleItem> = {}): TitleItem => ({ id: 't1', start: 10, length: 4, text: 'Clent Hills', subtitle: 'Day one', style, ...extra });

function painted(item: TitleItem, into: number, width = 640, height = 360): { count: number; box: { x0: number; y0: number; x1: number; y1: number } } {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  drawTitle(ctx as unknown as TitleCtx, item, width, height, into);
  const { data } = ctx.getImageData(0, 0, width, height);
  let count = 0;
  const box = { x0: width, y0: height, x1: 0, y1: 0 };
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) continue;
    count++;
    const p = (i - 3) / 4;
    const x = p % width;
    const y = Math.floor(p / width);
    box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y);
  }
  return { count, box };
}

test('every template draws, and stays inside the frame and its own bounds', () => {
  for (const style of TITLE_TEMPLATES) {
    const item = title(style);
    const { count, box } = painted(item, 2);
    assert.ok(count > 200, style.name);
    const ctx = createCanvas(640, 360).getContext('2d') as unknown as TitleCtx;
    const bounds = titleBounds(ctx, item, 640, 360);
    assert.ok(box.x0 >= bounds.x && box.y0 >= bounds.y && box.x1 < bounds.x + bounds.w && box.y1 < bounds.y + bounds.h, style.name);
    assert.ok(bounds.w % 2 === 0 && bounds.h % 2 === 0, style.name);
  }
});

test('motions bring a title in and take it out', () => {
  const fade = title({ ...TITLE_TEMPLATES[0], motionIn: 'fade', motionOut: 'fade', motionTime: 1 });
  assert.equal(painted(fade, 0).count, 0);
  assert.ok(painted(fade, 0.5).count > 0);
  assert.ok(painted(fade, 2).count > 0);
  assert.equal(painted(fade, 4).count, 0);
  assert.equal(painted(fade, 5).count, 0);
  const wipe = title({ ...TITLE_TEMPLATES[2], motionIn: 'wipe', motionTime: 1 });
  assert.ok(painted(wipe, 0.3).count < painted(wipe, 2).count);
  // With no panel, only the letters show, so fewer of them means less drawn.
  const typed = title({ ...TITLE_TEMPLATES[6], shape: 'none', motionTime: 2 });
  assert.ok(painted(typed, 0.4).count < painted(typed, 2.5).count);
});

test('slides move the title as it arrives', () => {
  const slide = title({ ...TITLE_TEMPLATES[0], motionIn: 'slide-left', motionTime: 1 });
  assert.ok(painted(slide, 0.3).box.x0 < painted(slide, 2).box.x0);
});

test('places put the title where asked', () => {
  const top = painted(title({ ...TITLE_TEMPLATES[0], place: 'top-left' }), 2).box;
  const low = painted(title({ ...TITLE_TEMPLATES[0], place: 'lower-left' }), 2).box;
  const right = painted(title({ ...TITLE_TEMPLATES[0], place: 'top-right' }), 2).box;
  assert.ok(top.y1 < 180 && low.y0 > 180 && right.x0 > 320);
});

test('finds which titles show during a piece', () => {
  const items = [title(undefined, { id: 'a', start: 2, length: 4 }), title(undefined, { id: 'b', start: 9, length: 2 })];
  assert.deepEqual(titlesDuring(items, 4, 10).map(t => [t.item.id, t.offset, t.into, t.length]), [['a', 0, 2, 2], ['b', 5, 0, 1]]);
  assert.deepEqual(titlesDuring(items, 6, 9), []);
});

test('fills in a saved style with anything missing', () => {
  const style = normaliseStyle({ name: 'Mine', accent: '#123456', size: 'big' });
  assert.equal(style.name, 'Mine');
  assert.equal(style.accent, '#123456');
  assert.equal(typeof style.size, 'number');
});
