import test from 'node:test';
import assert from 'node:assert/strict';
import { peaks, stripFrames } from './strips.ts';

test('takes about one frame every second and a half, within limits', () => {
  assert.equal(stripFrames(30), 20);
  assert.equal(stripFrames(2), 6);
  assert.equal(stripFrames(1580), 120);
});

test('finds the loudest moment in each part of a sound', () => {
  const samples = new Int16Array([0, 16384, -32768, 0, 100, -100, 8192, 0]);
  assert.deepEqual(peaks(samples, 4), [0.5, 1, 100 / 32768, 0.25]);
  assert.deepEqual(peaks(new Int16Array([16384]), 4), [0.5]);
  assert.deepEqual(peaks(new Int16Array(0)), []);
});
