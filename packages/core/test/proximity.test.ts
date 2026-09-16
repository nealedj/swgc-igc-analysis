import { describe, expect, it } from 'vitest';
import {
  airborneMask,
  closestAirborneApproach,
  closestApproach,
  type EnuTrack,
} from '../src/index.ts';

const FIELD_ELEVATION_M = 80;

/** Keyframes [t s, e m, n m, height above field m] → a track in field-centred ENU, altM AMSL. */
function track(frames: ReadonlyArray<readonly [number, number, number, number]>) {
  const t: EnuTrack = {
    length: frames.length,
    tUtcS: Float64Array.from(frames, (f) => f[0]),
    e: Float64Array.from(frames, (f) => f[1]),
    n: Float64Array.from(frames, (f) => f[2]),
    altM: Float64Array.from(frames, (f) => f[3] + FIELD_ELEVATION_M),
  };
  return { track: t, agl: Float64Array.from(frames, (f) => f[3]) };
}

/**
 * What Douglas–Peucker leaves of a winch-less departure: parked, a ground roll north, then one
 * straight segment from the roll to 200 m up the climb-out, then away.
 */
const simplifiedDeparture = track([
  [0, 0, -600, 0],
  [30, 0, -600, 0],
  [45, 0, -300, 0],
  [75, 0, 900, 200],
  [135, 0, 3000, 400],
  [195, 0, 5000, 400],
]);

describe('closestAirborneApproach', () => {
  it('finds the airborne part of a segment that starts on the ground', () => {
    const { track: t, agl } = simplifiedDeparture;
    const hit = closestAirborneApproach(t, agl, [0, 0], [20, 300], { maxDistM: 50 })!;
    expect(hit.distM).toBeCloseTo(20, 1);
    expect(hit.altAglFieldM).toBeCloseTo(100, 0);
    expect(hit.tUtcS).toBeCloseTo(60, 0);
    expect(hit.airborneMethod).toBe('height-and-position');

    // The fix-endpoint rule loses the whole segment, because its first fix is on the ground.
    const { mask } = airborneMask(t, agl, [0, 0]);
    expect(closestApproach(t, [20, 300], { maxDistM: 50, airborne: mask })).toBeNull();
  });

  it('never counts the ground roll or the parked aircraft', () => {
    const { track: t, agl } = simplifiedDeparture;
    expect(closestAirborneApproach(t, agl, [0, 0], [0, -450], { maxDistM: 100 })).toBeNull();
    expect(closestAirborneApproach(t, agl, [0, 0], [0, -600], { maxDistM: 100 })).toBeNull();
  });

  it('applies minAglM at interpolated heights', () => {
    const { track: t, agl } = simplifiedDeparture;
    // Abeam the point the climb is ~25 m above the field.
    const low = closestAirborneApproach(t, agl, [0, 0], [30, -150], { maxDistM: 35 })!;
    expect(low.distM).toBeCloseTo(30, 0);
    expect(low.altAglFieldM).toBeCloseTo(25, 0);
    // With a 30 m threshold the nearest airborne point is ~42 m away.
    const strict = { maxDistM: 50, airborne: { minAglM: 30 } };
    expect(closestAirborneApproach(t, agl, [0, 0], [30, -150], strict)!.distM).toBeCloseTo(42.4, 0);
    expect(
      closestAirborneApproach(t, agl, [0, 0], [30, -150], { ...strict, maxDistM: 35 }),
    ).toBeNull();
  });

  it('applies the ceiling in the track datum', () => {
    const { track: t, agl } = simplifiedDeparture;
    const at = (ceilingM: number) =>
      closestAirborneApproach(t, agl, [0, 0], [20, 300], { maxDistM: 50, ceilingM });
    expect(at(FIELD_ELEVATION_M + 50)).toBeNull();
    expect(at(FIELD_ELEVATION_M + 110)!.distM).toBeCloseTo(20, 1);
  });

  it('falls back to the flight window for uncalibrated traces, and says so', () => {
    const { track: t } = simplifiedDeparture;
    const hit = closestAirborneApproach(t, null, [0, 0], [0, -450], { maxDistM: 100 })!;
    expect(hit.distM).toBeCloseTo(0, 6);
    expect(hit.airborneMethod).toBe('groundspeed-only');
  });

  it('returns nothing for a trace with no flight', () => {
    const { track: t, agl } = track([
      [0, 10, 10, 0],
      [600, 10, 11, 0],
    ]);
    expect(closestAirborneApproach(t, agl, [0, 0], [10, 10], { maxDistM: 100 })).toBeNull();
    expect(closestAirborneApproach(t, null, [0, 0], [10, 10], { maxDistM: 100 })).toBeNull();
  });
});
