import { describe, expect, it } from 'vitest';
import {
  closestApproach,
  closestPointOnSegment,
  gateCrossings,
  projectToAxis,
} from '../src/geo/segment.ts';
import { betweenFixesOverflight, distantTrace, offsetLine } from '../src/fixtures/synthetic.ts';
import { trackFrom } from './helpers.ts';

const T0 = 12 * 3600;

/** Horizontal positions are quantised to 0.001′ in IGC (≈1.9 m N/S, ≈1.2 m E/W). */
const QUANTISATION_M = 2;

describe('closestPointOnSegment', () => {
  it('projects onto the interior', () => {
    expect(closestPointOnSegment(5, 3, 0, 0, 10, 0)).toEqual({ t: 0.5, distM: 3 });
  });
  it('clamps to the endpoints', () => {
    expect(closestPointOnSegment(-4, 3, 0, 0, 10, 0)).toEqual({ t: 0, distM: 5 });
    expect(closestPointOnSegment(14, 3, 0, 0, 10, 0)).toEqual({ t: 1, distM: 5 });
  });
  it('handles a zero-length segment', () => {
    expect(closestPointOnSegment(3, 4, 0, 0, 0, 0)).toEqual({ t: 0, distM: 5 });
  });
});

describe('closestApproach', () => {
  it('returns the known lateral offset of a straight line', () => {
    const sc = offsetLine();
    const { track } = trackFrom(sc.igc);
    const a = closestApproach(track, [0, 0])!;
    expect(a.distM).toBeCloseTo(sc.offsetM, 0);
    expect(Math.abs(a.distM - sc.offsetM)).toBeLessThan(QUANTISATION_M);
    expect(a.tUtcS).toBeCloseTo(T0 + sc.abeamS, 0);
    expect(a.altM).toBe(sc.altAmslM);
  });

  it('finds an approach that falls between two fixes', () => {
    const sc = betweenFixesOverflight();
    const { track } = trackFrom(sc.igc);

    let nearestFix = Infinity;
    for (let i = 0; i < track.length; i++)
      nearestFix = Math.min(nearestFix, Math.hypot(track.e[i]!, track.n[i]!));
    expect(Math.abs(nearestFix - sc.nearestFixM)).toBeLessThan(QUANTISATION_M);

    const a = closestApproach(track, [0, 0])!;
    expect(a.distM).toBeLessThan(QUANTISATION_M);
    expect(Math.abs(a.tUtcS - (T0 + sc.closestS))).toBeLessThan(0.5);
    expect(a.frac).toBeGreaterThan(0.4);
    expect(a.frac).toBeLessThan(0.6);
  });

  it('returns nothing for a trace that never comes near', () => {
    const { track } = trackFrom(distantTrace().igc);
    expect(closestApproach(track, [0, 0], { maxDistM: 5000 })).toBeNull();
    expect(closestApproach(track, [0, 0])!.distM).toBeCloseTo(8000, -1);
  });

  it('respects a height ceiling', () => {
    const { track } = trackFrom(offsetLine().igc);
    expect(closestApproach(track, [0, 0], { ceilingM: 300 })).toBeNull();
    expect(closestApproach(track, [0, 0], { ceilingM: 400 })).not.toBeNull();
  });
});

describe('gateCrossings', () => {
  it('reports offset, height, time and direction at a transect', () => {
    const sc = offsetLine();
    const { track } = trackFrom(sc.igc);
    // Gate runs west→east through the origin; the track heads north 250 m east of centre.
    const crossings = gateCrossings(track, [-1000, 0], [1000, 0]);
    expect(crossings).toHaveLength(1);
    const c = crossings[0]!;
    expect(Math.abs(c.offsetFromMidM - sc.offsetM)).toBeLessThan(QUANTISATION_M);
    expect(c.altM).toBe(sc.altAmslM);
    expect(c.tUtcS).toBeCloseTo(T0 + sc.abeamS, 0);
    expect(c.direction).toBe(-1); // from the right of west→east (south) to its left (north)

    expect(gateCrossings(track, [1000, 0], [-1000, 0])[0]!.direction).toBe(1);
  });

  it('interpolates a crossing between fixes', () => {
    const { track } = trackFrom(betweenFixesOverflight().igc);
    const [c] = gateCrossings(track, [0, -500], [0, 500]);
    expect(Math.abs(c!.tUtcS - (T0 + 110))).toBeLessThan(0.5);
    expect(Math.abs(c!.offsetFromMidM)).toBeLessThan(QUANTISATION_M);
  });

  it('ignores a gate the track does not reach', () => {
    const { track } = trackFrom(offsetLine().igc);
    expect(gateCrossings(track, [-1000, 0], [100, 0])).toEqual([]);
  });
});

describe('projectToAxis', () => {
  it('gives along-track distance from A and cross-track positive to the left', () => {
    const { track } = trackFrom(offsetLine().igc);
    const { alongM, crossM } = projectToAxis(track, [0, -1000], [0, 1000]);
    const mid = 100; // abeam the origin
    expect(Math.abs(alongM[mid]! - 1000)).toBeLessThan(QUANTISATION_M);
    expect(Math.abs(crossM[mid]! + 250)).toBeLessThan(QUANTISATION_M); // east of a northbound axis is right
  });
});
