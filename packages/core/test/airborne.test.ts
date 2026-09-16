import { describe, expect, it } from 'vitest';
import { AIRBORNE_DEFAULTS, airborneMask } from '../src/geo/airborne.ts';
import { closestApproach, toEnuTrack } from '../src/geo/segment.ts';
import { calibrateGroundDatum } from '../src/altitude/calibrate.ts';
import { deriveAltitudes } from '../src/altitude/derive.ts';
import { geoidSeparationM } from '../src/altitude/geoid.ts';
import { parseIgc } from '../src/igc/parse.ts';
import { circuit, FIXTURE_REF, parkedOnGrid } from '../src/fixtures/synthetic.ts';
import { enu } from './helpers.ts';

const N_REF = geoidSeparationM(FIXTURE_REF.lat, FIXTURE_REF.lon);
const FIELD = [0, 0] as const;

function prepare(igc: string) {
  const parsed = parseIgc(igc);
  const alts = deriveAltitudes(parsed.fixes, calibrateGroundDatum(parsed.fixes, FIXTURE_REF), {
    gnssDatum: 'ellipsoid',
  });
  const track = toEnuTrack(parsed.fixes, enu, alts.altAglFieldM);
  return { track, alts, airborne: airborneMask(track, alts.altAglFieldM, FIELD) };
}

describe('the ground-proximity trap', () => {
  // A point of interest 150 m from where aircraft park on the grid.
  const NEAR_GRID = [150, 0] as const;

  it('a parked aircraft satisfies a naive proximity test at 0 ft…', () => {
    const { track } = prepare(parkedOnGrid().igc);
    const naive = closestApproach(track, NEAR_GRID, { maxDistM: 200, ceilingM: 300 });
    expect(naive).not.toBeNull();
    expect(Math.abs(naive!.altM)).toBeLessThan(2);
  });

  it('…but is never airborne, so the airborne query returns nothing', () => {
    const { track, airborne } = prepare(parkedOnGrid().igc);
    expect(airborne.mask.every((v) => v === 0)).toBe(true);
    expect(airborne.windowStart).toBe(-1);
    expect(
      closestApproach(track, NEAR_GRID, { maxDistM: 200, ceilingM: 300, airborne: airborne.mask }),
    ).toBeNull();
  });

  it('excludes the ground roll and low final of a real circuit near the grid', () => {
    const { track, airborne } = prepare(circuit({ gnssOffsetM: N_REF }).igc);
    expect(airborne.method).toBe('height-and-position');
    expect(closestApproach(track, NEAR_GRID, { maxDistM: 200 })).not.toBeNull();
    expect(
      closestApproach(track, NEAR_GRID, { maxDistM: 200, airborne: airborne.mask }),
    ).toBeNull();
    // The nearest airborne point is where the final approach descends through minAglM.
    const a = closestApproach(track, NEAR_GRID, { airborne: airborne.mask })!;
    expect(a.altM).toBeGreaterThanOrEqual(AIRBORNE_DEFAULTS.minAglM - 1);
    expect(a.altM).toBeLessThan(AIRBORNE_DEFAULTS.minAglM + 5);
  });

  it('still reports an airborne pass at height near the same kind of point', () => {
    const { track, airborne } = prepare(circuit({ gnssOffsetM: N_REF }).igc);
    // 150 m east of the final approach track, halfway down final (~100 m above the field).
    const a = closestApproach(track, [150, -800], { maxDistM: 200, airborne: airborne.mask });
    expect(a).not.toBeNull();
    expect(Math.abs(a!.distM - 150)).toBeLessThan(2);
    expect(Math.abs(a!.altM - 102.5)).toBeLessThan(3);
  });
});

describe('airborneMask', () => {
  it('covers the flight between take-off and landing', () => {
    const { track, airborne } = prepare(circuit({ gnssOffsetM: N_REF }).igc);
    const t0 = track.tUtcS[0]!;
    const first = airborne.mask.indexOf(1);
    const last = airborne.mask.lastIndexOf(1);
    // Airborne once above 30 m on the climb-out (t≈81 s), until below 30 m on final (t≈442 s).
    expect(track.tUtcS[first]! - t0).toBeGreaterThan(75);
    expect(track.tUtcS[first]! - t0).toBeLessThan(90);
    expect(track.tUtcS[last]! - t0).toBeGreaterThan(435);
    expect(track.tUtcS[last]! - t0).toBeLessThan(448);
  });

  it('falls back to the groundspeed window when uncalibrated, and says so', () => {
    const parsed = parseIgc(circuit().igc);
    const track = toEnuTrack(parsed.fixes, enu, parsed.fixes.pressAltM);
    const r = airborneMask(track, null, FIELD);
    expect(r.method).toBe('groundspeed-only');
    expect(r.windowStart).toBeGreaterThan(55);
    expect(r.windowStart).toBeLessThan(65);
    expect(track.tUtcS[r.windowEnd]! - track.tUtcS[0]!).toBeGreaterThan(460);
  });
});
