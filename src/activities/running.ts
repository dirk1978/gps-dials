import { COUNTER_H, FOLLOW, LEFT, MAP_H, MAP_W, layout, type Spec } from './layout.ts';
import type { ActivityDef } from './types.ts';

export const running: ActivityDef = {
  id: 'running',
  name: 'Running',
  fitSports: [1, 11, 17],
  channels: ['pace', 'speed', 'averageSpeed', 'heartRate', 'heartZone', 'cadence', 'power', 'powerZone', 'gradient', 'altitude', 'ascent', 'temperature', 'distance', 'remaining', 'progress', 'rideTime', 'lapNumber', 'lapTime', 'lastLap', 'bestLap', 'lapGap', 'lapDistance', 'lapPace', 'splitKm', 'splitMile', 'clipTime', 'timeOfDay', 'date'],
  examples: [
    ['pace', 'dial'],
    ['heartRate', 'dial'],
    ['cadence', 'arc'],
    ['gradient', 'vsi'],
    ['heartRate', 'zones'],
    ['power', 'zones'],
    ['pace', 'tape'],
    ['heartRate', 'graph'],
    ['pace', 'laps'],
    ['pace', 'lapbars'],
    ['lapGap', 'counter'],
    ['altitude', 'graph', { graphAxis: 'distance' }],
    ['pace', 'stats'],
    ['heartRate', 'stats'],
    ['ascent', 'bar'],
    ['progress', 'bar'],
    ['splitKm', 'counter'],
    ['splitMile', 'counter'],
  ],
  // A map and a heart rate graph frame the top corners, with the numbers in one even strip along the
  // bottom, keeping the middle clear for the runner. Pace is how runners read speed, so there's no
  // speed dial saying the same thing. Cadence and power zones are set for cycling, so only heart rate
  // changes colour.
  layout: layout('Running', [
    ['distance', 'map', LEFT, 0.025, MAP_W, MAP_H, { ...FOLLOW, mapZoom: 17.5 }],
    ['heartRate', 'graph', 1 - LEFT - MAP_W, 0.025, MAP_W, MAP_H, { showValue: false }, [{ channel: 'altitude', display: 'graph', style: { graphAxis: 'distance', showValue: false } }]],
    ...strip([
      ['rideTime', 'counter'],
      ['distance', 'counter'],
      ['pace', 'counter'],
      ['heartRate', 'counter', { useZones: true }, [{ channel: 'speed', display: 'counter' }]],
      ['cadence', 'counter', { unit: 'spm', useZones: false }, [{ channel: 'ascent', display: 'counter' }]],
      ['power', 'counter', { useZones: false }, [{ channel: 'ascent', display: 'counter' }, { channel: 'gradient', display: 'counter', style: { showSign: true } }]],
    ]),
  ]),

};

/** Boxes of equal width across the bottom, edge to edge with a small gap between. */
function strip(boxes: [Spec[0], Spec[1], Spec[6]?, Spec[7]?][]): Spec[] {
  const gap = 0.006;
  const width = (1 - 2 * LEFT - gap * (boxes.length - 1)) / boxes.length;
  return boxes.map(([channel, display, style, instead], i) => [channel, display, LEFT + i * (width + gap), 0.975 - COUNTER_H, width, COUNTER_H, style, instead]);
}
