import { describe, expect, it } from 'vitest';
import {
  CORRIDOR_DEFAULTS,
  corridorBinCount,
  corridorPass,
  flightPathMask,
  gateCrossings,
  percentilesOf,
  pickCrossing,
  quantiles,
  summariseCorridor,
  synthetic,
  type CorridorTrack,
  type En,
} from '../src/index.ts';
import type { Keyframe } from '../src/fixtures/synthetic.ts';

const { positionAt } = synthetic;

/** Keyframes [t s, e m, n m, height above field m] sampled every `intervalS`; AMSL is +80 m. */
function track(frames: readonly Keyframe[], intervalS = 4, calibrated = true): CorridorTrack {
  const t0 = frames[0]![0];
  const t1 = frames[frames.length - 1]![0];
  const times: number[] = [];
  for (let t = t0; t <= t1; t += intervalS) times.push(t);
  const at = times.map((t) => positionAt(frames, t));
  return {
    length: times.length,
    tUtcS: Float64Array.from(times),
    e: Float64Array.from(at, (p) => p.e),
    n: Float64Array.from(at, (p) => p.n),
    altAmslM: Float64Array.from(at, (p) => p.altM + 80),
    altAglFieldM: Float64Array.from(at, (p) => (calibrated ? p.altM : NaN)),
  };
}

// A final approach from the south onto the field: A 3 km south, B at the field. 30 bins of 100 m.
const A: En = [0, -3000];
const B: En = [0, 0];

/** Northbound at 25 m/s, `eastM` east of the centreline, descending 300 → 0 m above the field. */
const approach = (eastM: number, t0 = 0): Keyframe[] => [
  [t0, eastM, -3000, 300],
  [t0 + 120, eastM, 0, 0],
];

describe('corridorPass', () => {
  it('samples every bin centre at the known offset and interpolated height', () => {
    const pass = corridorPass(track(approach(50)), undefined, A, B)!;
    expect(corridorBinCount(A, B, 100)).toBe(30);
    expect(pass.fromBin).toBe(0);
    expect(pass.crossM).toHaveLength(30);
    for (let k = 0; k < 30; k++) {
      // East of a northbound track is to the right: negative.
      expect(pass.crossM[k]).toBeCloseTo(-50, 6);
      const along = (k + 0.5) * 100;
      expect(pass.altAglFieldM[k]).toBeCloseTo(300 * (1 - along / 3000), 6);
      expect(pass.altAmslM[k]).toBeCloseTo(380 * 1 - (300 * along) / 3000, 6);
      expect(pass.tUtcS[k]).toBeCloseTo((along / 3000) * 120, 6);
    }
  });

  it('interpolates between sparse fixes rather than snapping to them', () => {
    // 20 s logging: 500 m between fixes, five bins per segment.
    const pass = corridorPass(track(approach(-120), 20), undefined, A, B)!;
    expect(pass.crossM).toHaveLength(30);
    expect(pass.altAglFieldM[7]).toBeCloseTo(300 * (1 - 750 / 3000), 6);
    expect(pass.crossM[7]).toBeCloseTo(120, 6);
  });

  it('ignores base legs crossing the centreline and traffic flying the other way', () => {
    const base = track([
      [0, -1500, -1500, 250],
      [120, 1500, -1500, 250],
    ]);
    expect(corridorPass(base, undefined, A, B)).toBeNull();
    const reciprocal = track([
      [0, 20, 0, 300],
      [120, 20, -3000, 300],
    ]);
    expect(corridorPass(reciprocal, undefined, A, B)).toBeNull();
  });

  it('ignores flights outside the half-width, brief clips, and gaps too long to interpolate', () => {
    expect(corridorPass(track(approach(800)), undefined, A, B)).toBeNull();
    const clip = track([
      [0, -2000, -2400, 300],
      [8, -600, -2200, 300],
      [16, 0, -2000, 300],
      [24, 1400, -1800, 300],
    ]);
    // Heads north-east at ~55° from the axis at best: never eligible.
    expect(corridorPass(clip, undefined, A, B)).toBeNull();
    const shortRun = track([
      [0, 0, -3000, 300],
      [8, 0, -2800, 300],
      [16, 2000, -2800, 300],
    ]);
    expect(corridorPass(shortRun, undefined, A, B, { minCoverM: 300 })).toBeNull();
    const hole = track(
      [
        [0, 0, -3000, 300],
        [300, 0, 0, 0],
      ],
      300,
    );
    expect(CORRIDOR_DEFAULTS.maxGapS).toBeLessThan(300);
    expect(corridorPass(hole, undefined, A, B)).toBeNull();
  });

  it('counts only airborne segments', () => {
    const t = track(approach(0));
    const mask = new Uint8Array(t.length);
    expect(corridorPass(t, mask, A, B)).toBeNull();
    // Airborne only for the first half: the pass stops mid-corridor.
    for (let i = 0; i < t.length; i++) mask[i] = t.n[i]! <= -1500 ? 1 : 0;
    const pass = corridorPass(t, mask, A, B)!;
    expect(pass.fromBin).toBe(0);
    expect(pass.crossM).toHaveLength(15);
  });

  it('contributes one pass per flight, first or last', () => {
    // Approach 100 m west, go around to the south, approach again 30 m east.
    const frames: Keyframe[] = [
      ...approach(-100),
      [200, 2000, 500, 300],
      [400, 30, -3500, 300],
      [420, 30, -3000, 300],
      [540, 30, 0, 0],
    ];
    const t = track(frames);
    expect(corridorPass(t, undefined, A, B, { pass: 'first' })!.crossM[10]).toBeCloseTo(100, 6);
    expect(corridorPass(t, undefined, A, B, { pass: 'last' })!.crossM[10]).toBeCloseTo(-30, 6);
  });

  it('starts part-way along when the flight joins the corridor late', () => {
    const late = track([
      [0, 0, -1234, 150],
      [50, 0, 0, 0],
    ]);
    const pass = corridorPass(late, undefined, A, B)!;
    // First bin centre at or after 1,766 m along: bin 18 (centre 1,850 m).
    expect(pass.fromBin).toBe(18);
    expect(pass.crossM).toHaveLength(12);
  });
});

describe('corridorPass endBelowM', () => {
  it('keeps passes that end in a landing and drops a level leg flown the same way', () => {
    expect(corridorPass(track(approach(0)), undefined, A, B, { endBelowM: 60 })).not.toBeNull();
    const downwind = track([
      [0, 600, -3000, 300],
      [120, 600, 0, 250],
    ]);
    expect(corridorPass(downwind, undefined, A, B)).not.toBeNull();
    expect(corridorPass(downwind, undefined, A, B, { endBelowM: 60 })).toBeNull();
    // Judged where the pass leaves the axis, not beyond it.
    const overrun = track([
      [0, 0, -3000, 300],
      [120, 0, 0, 30],
      [160, 0, 1000, 300],
    ]);
    expect(corridorPass(overrun, undefined, A, B, { endBelowM: 60 })).not.toBeNull();
    expect(corridorPass(overrun, undefined, A, B, { endBelowM: 20 })).toBeNull();
  });
});

describe('summariseCorridor', () => {
  it('computes percentiles per bin across flights, withholding thin bins', () => {
    const passes = Array.from({ length: 21 }, (_, i) =>
      corridorPass(track(approach(i * 10 - 100)), undefined, A, B)!,
    );
    passes.push(
      corridorPass(
        track(
          approach(0).map(([t, e, n, h]) => [t, e, n, h] as const),
          4,
          false,
        ),
        undefined,
        A,
        B,
      )!,
    );
    const bins = summariseCorridor(passes, 30, 100);
    expect(bins).toHaveLength(30);
    const b = bins[12]!;
    expect(b.alongM).toBe(1250);
    expect(b.n).toBe(22);
    expect(b.nHeight).toBe(21);
    expect(b.crossM!.p50).toBeCloseTo(0, 6);
    expect(b.crossM!.p5).toBeCloseTo(
      quantiles([...Array.from({ length: 21 }, (_, i) => 100 - i * 10), 0], [0.05])[0]!,
      6,
    );
    expect(b.altAglFieldM!.p50).toBeCloseTo(300 * (1 - 1250 / 3000), 6);

    const thin = summariseCorridor(passes.slice(0, 4), 30, 100);
    expect(thin[0]).toMatchObject({ n: 4, crossM: null, altAglFieldM: null });
  });

  it('percentilesOf ignores NaN and needs a minimum count', () => {
    expect(percentilesOf([NaN, NaN], 1)).toBeNull();
    expect(percentilesOf([1, 2, 3, 4, 5], 5)).toEqual({
      p5: 1.2,
      p25: 2,
      p50: 3,
      p75: 4,
      p95: 4.8,
    });
    expect(percentilesOf([1, 2, NaN], 3)).toBeNull();
  });
});

describe('pickCrossing', () => {
  it('chooses the first or last crossing in the wanted direction', () => {
    // East-west gate across the approach; the flight crosses northbound, southbound, northbound.
    const t = track([
      [0, 0, -2000, 300],
      [60, 0, 0, 200],
      [120, 100, -2000, 200],
      [180, 200, 0, 100],
    ]);
    const enu = {
      length: t.length,
      e: t.e as Float64Array,
      n: t.n as Float64Array,
      tUtcS: t.tUtcS as Float64Array,
      altM: t.altAglFieldM as Float64Array,
    };
    const crossings = gateCrossings(enu, [-500, -1000], [500, -1000]);
    expect(crossings.map((c) => c.direction)).toEqual([-1, 1, -1]);
    expect(pickCrossing(crossings, 'first')!.offsetFromMidM).toBeCloseTo(0, 6);
    expect(pickCrossing(crossings, 'last')!.offsetFromMidM).toBeCloseTo(150, 6);
    expect(pickCrossing(crossings, 'last', 1)!.offsetFromMidM).toBeCloseTo(50, 6);
    expect(pickCrossing([], 'last')).toBeNull();
  });
});

describe('flightPathMask', () => {
  it('keeps segments with an airborne end, and drops rolls and parked fixes', () => {
    // parked, parked, roll end, airborne, airborne, touchdown, roll, parked
    const mask = flightPathMask(Uint8Array.from([0, 0, 0, 1, 1, 0, 0, 0]));
    expect([...mask]).toEqual([0, 0, 1, 1, 1, 1, 0, 0]);
    const segments = [...mask].slice(0, -1).map((m, i) => (m && mask[i + 1] ? 1 : 0));
    // Lift-off (2→3), the climb, touchdown (4→5); never the rolls either side.
    expect(segments).toEqual([0, 0, 1, 1, 1, 0, 0]);
  });

  it('lets a corridor pass include a final approach logged as one segment to the ground', () => {
    const t = track(
      [
        [0, 0, -3000, 300],
        [120, 0, 0, 0],
      ],
      120,
    );
    const strict = Uint8Array.from([1, 0]);
    expect(corridorPass(t, strict, A, B)).toBeNull();
    expect(corridorPass(t, flightPathMask(strict), A, B)!.crossM).toHaveLength(30);
  });
});
