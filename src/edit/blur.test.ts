import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blurAt, blurFilters, blursDuring, lineExpression, normaliseBlur, placeBlur, tidyBlur, type BlurItem } from './blur.ts';

const still = (): BlurItem => tidyBlur({ id: 'b', start: 10, length: 4, w: 0.2, h: 0.2, shape: 'oval', strength: 0.01, points: [{ at: 0, x: 0.5, y: 0.5 }] });

test('a still blur moves as a whole, and a following one gets a position at each moment', () => {
  let b = placeBlur(still(), 2, 0.3, 0.4, false);
  assert.deepEqual(b.points, [{ at: 0, x: 0.3, y: 0.4 }]);
  b = placeBlur(b, 3, 0.7, 0.4, true);
  assert.equal(b.points.length, 2);
  const mid = blurAt(b, 1.5);
  assert.ok(Math.abs(mid.x - 0.5) < 1e-9 && Math.abs(mid.y - 0.4) < 1e-9);
  assert.deepEqual(blurAt(b, 9), { x: 0.7, y: 0.4 }, 'it stays at the last place');
  // Dragging again at the same moment moves that position rather than adding one.
  b = placeBlur(b, 3.02, 0.6, 0.4, true);
  assert.equal(b.points.length, 2);
  assert.equal(b.points[1].x, 0.6);
  // Not following, the whole path moves together.
  const shifted = placeBlur(b, 0, 0.4, 0.4, false);
  assert.deepEqual(shifted.points.map(p => +p.x.toFixed(6)), [0.4, 0.7]);
});

test('a blur is kept inside the frame and within sensible limits', () => {
  const b = tidyBlur({ ...still(), w: 0.4, points: [{ at: -1, x: 0, y: 2 }], strength: 5, length: 0 });
  assert.deepEqual(b.points[0], { at: 0, x: 0.2, y: 0.9 });
  assert.equal(b.strength, 0.04);
  assert.equal(b.length, 0.2);
  assert.equal(normaliseBlur({ start: 'x' }, 'n'), null);
  assert.equal(normaliseBlur({ start: 1, length: 2 }, 'n')!.points.length, 1, 'a blur always has somewhere to be');
});

test('the export draws the box where the preview does', () => {
  const b = placeBlur(placeBlur(still(), 0, 0.25, 0.5, true), 4, 0.75, 0.5, true);
  const expr = lineExpression(b.points.map(p => ({ at: p.at, value: p.x })));
  const run = (t: number) => Function('t', 'lt', 'if_', `return ${expr.replaceAll('if(', 'if_(')}`)(t, (a: number, c: number) => (a < c ? 1 : 0), (c: number, a: number, d: number) => (c ? a : d));
  for (const t of [-1, 0, 1, 2.5, 4, 6]) assert.ok(Math.abs(run(t) - blurAt(b, t).x) < 1e-9, `at ${t}`);
  const chains = blurFilters([{ ...b, start: -1 }], 1920, 1080, '[in]', '[out]');
  assert.equal(chains.length, 3);
  assert.match(chains[1], /^\[blursrc0\]crop=384:216:'clip\(/);
  assert.match(chains[1], /boxblur=lr=19:lp=2:cr=19:cp=2,format=yuva420p,geq=/);
  assert.match(chains[2], /enable='between\(t,-1,3\)'\[out\]$/);
  assert.deepEqual(blurFilters([], 1920, 1080, '[in]', '[out]'), ['[in]null[out]']);
});

test('only the blurs in a stretch go into it, on its own clock', () => {
  const b = still();
  assert.deepEqual(blursDuring([b], 0, 10), []);
  assert.equal(blursDuring([b], 12, 20)[0].start, -2);
  assert.equal(blursDuring([b], 14, 20).length, 0);
});
