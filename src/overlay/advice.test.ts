import test from 'node:test';
import assert from 'node:assert/strict';
import { adviseExport, type ClipFacts } from './advice.ts';

const action4: Omit<ClipFacts, 'seconds'> = { width: 3840, height: 2160, fps: 50, codec: 'hevc', kbps: 110000 };
const go3: Omit<ClipFacts, 'seconds'> = { width: 2720, height: 1536, fps: 29.97, codec: 'h264', kbps: 45000 };
const neo: Omit<ClipFacts, 'seconds'> = { width: 3840, height: 2160, fps: 29.97, codec: 'hevc', kbps: 50000 };

test('suggests the footage that makes up most of the video', () => {
  const advice = adviseExport([{ ...action4, seconds: 60 }, { ...go3, seconds: 20 }, { ...neo, seconds: 10 }], ['h264', 'hevc'])!;
  assert.deepEqual(advice.settings, { resolution: '2160', fps: '50', codec: 'hevc', bitrate: '100' });
  assert.ok(Math.abs(advice.share - 60 / 90) < 1e-9);
  assert.match(advice.summary, /^67% of your video is 4K at 50 fps, filmed in H\.265 at about 110 Mbps\. Suggested: 4K, 50 fps, H\.265 at 100 Mbps\.$/);
});

test('weighs clips by how much of each is used, not how many there are', () => {
  const advice = adviseExport([{ ...action4, seconds: 5 }, { ...action4, seconds: 5 }, { ...go3, seconds: 40 }], ['h264', 'hevc'])!;
  assert.deepEqual(advice.settings, { resolution: '1440', fps: '30', codec: 'h264', bitrate: '40' });
});

test('uses H.264 at a higher rate where this PC has no H.265 encoder', () => {
  const advice = adviseExport([{ ...neo, seconds: 30 }], ['h264'])!;
  assert.deepEqual(advice.settings, { resolution: '2160', fps: '30', codec: 'h264', bitrate: '60' });
  assert.match(advice.summary, /^All of your video is 4K at 30 fps.*can't write H\.265/);
});

test('portrait footage is sized by its shorter side, and nothing to go on gives no advice', () => {
  const advice = adviseExport([{ width: 1080, height: 1920, fps: 59.94, codec: 'h264', kbps: 18000, seconds: 10 }], ['h264'])!;
  assert.deepEqual(advice.settings, { resolution: '1080', fps: '60', codec: 'h264', bitrate: '20' });
  assert.equal(adviseExport([], ['h264']), null);
  assert.equal(adviseExport([{ ...action4, seconds: 0 }], ['h264']), null);
});
