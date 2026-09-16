import { describe, expect, it } from 'vitest';
import { nearestTracePoint } from '../src/map/tracePoint.ts';
import type { PackedPath } from '../src/state/packTraces.ts';

const origin = { lat: 51.7, lon: -2.8 };
/** Three fixes, 10 s apart, climbing 100 m per fix. */
const trace: PackedPath = {
  uuid: 'f',
  path: Float32Array.of(0, 0, 0.001, 0, 0.002, 0.001),
  xyz: Float32Array.of(0, 0, 100, 0.001, 0, 200, 0.002, 0.001, 300),
  agl: Float32Array.of(74, 174, 274),
  t: Float64Array.of(1000, 1010, 1020),
  bbox: [0, 0, 0, 0],
};
/** The flat map: 1 px per 0.0001°, y down. */
const flat = ([lon, lat]: [number, number, number]) => [
  (lon - origin.lon) * 10_000,
  -(lat - origin.lat) * 10_000,
];

describe('nearestTracePoint', () => {
  it('drops the pointer onto the nearest segment and interpolates heights and time', () => {
    const p = nearestTracePoint(trace, origin, [5, 3], flat, null)!;
    expect(p.lon).toBeCloseTo(origin.lon + 0.0005, 6);
    expect(p.lat).toBeCloseTo(origin.lat, 6);
    expect(p.altAmslM).toBeCloseTo(150, 3);
    expect(p.altAglFieldM).toBeCloseTo(124, 3);
    expect(p.tEpochS).toBeCloseTo(1005, 6);

    const beyond = nearestTracePoint(trace, origin, [40, -30], flat, null)!;
    expect(beyond.altAmslM).toBeCloseTo(300, 3);
    expect(beyond.tEpochS).toBe(1020);
  });

  it('finds the part of the track under the pointer in 3D, where height lifts it up the screen', () => {
    // 1 px up the screen per 10 m, exaggerated 2×.
    const tilted = ([lon, lat, z]: [number, number, number]) => [
      (lon - origin.lon) * 10_000,
      -(lat - origin.lat) * 10_000 - z / 10,
    ];
    // The second segment runs from (10, −40) to (20, −70) on screen; its middle is (15, −55).
    const p = nearestTracePoint(trace, origin, [15, -55], tilted, 2)!;
    expect(p.altAmslM).toBeCloseTo(250, 3);
    expect(p.tEpochS).toBeCloseTo(1015, 6);
  });

  it('has no height above the field for an uncalibrated flight', () => {
    const p = nearestTracePoint({ ...trace, agl: null }, origin, [5, 0], flat, null)!;
    expect(p.altAglFieldM).toBeNull();
    expect(p.altAmslM).toBeCloseTo(150, 3);
  });
});
