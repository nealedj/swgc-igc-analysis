import { describe, expect, it } from 'vitest';
import { douglasPeucker, LOD_TOLERANCES_M, segmentDist2 } from '../src/geo/simplify.ts';
import { resampleByDistance, resampleToCount } from '../src/geo/resample.ts';
import { circuit } from '../src/fixtures/synthetic.ts';
import { trackFrom } from './helpers.ts';

const range = (n: number, f: (i: number) => number): Float64Array =>
  Float64Array.from({ length: n }, (_, i) => f(i));

describe('douglasPeucker', () => {
  it('collapses a straight line to its endpoints at every tolerance', () => {
    const xs = range(100, (i) => i * 10);
    const ys = range(100, (i) => i * 5);
    for (const tol of LOD_TOLERANCES_M)
      expect(Array.from(douglasPeucker(xs, ys, null, tol))).toEqual([0, 99]);
  });

  it('keeps short inputs intact', () => {
    expect(Array.from(douglasPeucker([0], [0], null, 5))).toEqual([0]);
    expect(Array.from(douglasPeucker([0, 1], [0, 1], null, 5))).toEqual([0, 1]);
  });

  it('produces monotonically fewer points and stays within tolerance on a circuit', () => {
    const { track } = trackFrom(circuit().igc);
    let prev = Infinity;
    for (const tol of LOD_TOLERANCES_M) {
      const kept = douglasPeucker(track.e, track.n, track.altM, tol);
      expect(kept.length).toBeLessThanOrEqual(prev);
      expect(kept[0]).toBe(0);
      expect(kept[kept.length - 1]).toBe(track.length - 1);
      prev = kept.length;

      for (let k = 0; k + 1 < kept.length; k++) {
        const a = kept[k]!;
        const b = kept[k + 1]!;
        for (let i = a + 1; i < b; i++) {
          const d2 = segmentDist2(
            track.e[i]!,
            track.n[i]!,
            track.altM[i]!,
            track.e[a]!,
            track.n[a]!,
            track.altM[a]!,
            track.e[b]!,
            track.n[b]!,
            track.altM[b]!,
          );
          expect(Math.sqrt(d2)).toBeLessThanOrEqual(tol + 1e-9);
        }
      }
    }
    expect(prev).toBeLessThan(track.length / 10);
  });

  it('preserves vertical detail when heights are supplied', () => {
    const xs = range(21, (i) => i * 50);
    const ys = new Float64Array(21);
    const zs = range(21, (i) => (i === 10 ? 50 : 0));
    expect(douglasPeucker(xs, ys, zs, 20)).toContain(10);
    expect(douglasPeucker(xs, ys, null, 20)).not.toContain(10);
  });

  // Both tests below take ~1 s natively but 10×+ longer under coverage instrumentation.
  it('survives maximally unbalanced splits without recursion limits', { timeout: 60_000 }, () => {
    // A zigzag splits one point at a time, so split depth = n, deeper than a recursive
    // implementation's call stack allows. It is also Douglas–Peucker's O(n²) worst case.
    const n = 15_000;
    const kept = douglasPeucker(
      range(n, (i) => i),
      range(n, (i) => (i % 2) * 10),
      null,
      1,
    );
    expect(kept.length).toBe(n);
  });

  it('simplifies the longest plausible flight', { timeout: 60_000 }, () => {
    // 8 hours at 1 Hz of 100 m thermalling circles drifting downwind.
    const n = 8 * 3600;
    const a = range(n, (i) => i * 0.2);
    const kept = douglasPeucker(
      Float64Array.from(a, (v, i) => 100 * Math.cos(v) + i * 0.5),
      Float64Array.from(a, (v) => 100 * Math.sin(v)),
      null,
      LOD_TOLERANCES_M[0],
    );
    expect(kept.length).toBeGreaterThan(1000);
    expect(kept.length).toBeLessThan(n / 2);
  });
});

describe('resampleByDistance', () => {
  it('produces fixed spacing including the final point', () => {
    const r = resampleByDistance([0, 1000], [0, 0], { t: [0, 100] }, 10);
    expect(r.length).toBe(101);
    for (let k = 1; k < r.length; k++) expect(r.e[k]! - r.e[k - 1]!).toBeCloseTo(10, 9);
    expect(r.channels.t[50]).toBeCloseTo(50, 9);
    expect(r.e[r.length - 1]).toBe(1000);
  });

  it('keeps a short final gap', () => {
    const r = resampleByDistance([0, 25], [0, 0], {}, 10);
    expect(Array.from(r.e)).toEqual([0, 10, 20, 25]);
  });

  it('weights by distance travelled, not time spent', () => {
    // Same 600 m of track: logged slowly (601 fixes) vs quickly (7 fixes).
    const slow = resampleByDistance(
      range(601, (i) => i),
      new Float64Array(601),
      {},
      10,
    );
    const fast = resampleByDistance(
      range(7, (i) => i * 100),
      new Float64Array(7),
      {},
      10,
    );
    expect(slow.length).toBe(fast.length);

    // Three thermalling turns of radius 100 m logged densely: count follows path length.
    const fixes = 3000;
    const turns = range(fixes, (i) => (i / (fixes - 1)) * 6 * Math.PI);
    const circle = resampleByDistance(
      Float64Array.from(turns, (a) => 100 * Math.cos(a)),
      Float64Array.from(turns, (a) => 100 * Math.sin(a)),
      {},
      10,
    );
    expect(Math.abs(circle.length - (6 * Math.PI * 100) / 10)).toBeLessThan(3);
  });

  it('skips zero-length segments (stationary fixes)', () => {
    const r = resampleByDistance([0, 0, 0, 100], [0, 0, 0, 0], { t: [0, 1, 2, 3] }, 50);
    expect(Array.from(r.e)).toEqual([0, 50, 100]);
    expect(r.channels.t[1]).toBeCloseTo(2.5, 9);
  });

  it('returns a single point for a stationary trace', () => {
    expect(resampleByDistance([5, 5, 5], [1, 1, 1], {}, 10).length).toBe(1);
  });
});

describe('resampleToCount', () => {
  it('returns exactly the requested number of equally spaced points', () => {
    const { track } = trackFrom(circuit().igc);
    const r = resampleToCount(track.e, track.n, { alt: track.altM }, 64);
    expect(r.length).toBe(64);
    expect(r.e[0]).toBe(track.e[0]);
    expect(r.n[63]).toBe(track.n[track.length - 1]);
    const step = r.distM[1]! - r.distM[0]!;
    for (let k = 1; k < 64; k++) expect(r.distM[k]! - r.distM[k - 1]!).toBeCloseTo(step, 6);
  });
});
