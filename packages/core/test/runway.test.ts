import { describe, expect, it } from 'vitest';
import {
  estimateRunway,
  estimateRunways,
  groundRollSegments,
  groupDesignators,
  runwayDesignator,
  type RollSegment,
} from '../src/index.ts';

const DEG = Math.PI / 180;

/** A roll along `bearing` through (ce, cn), `lengthM` long at `speed` m/s, 1 s logging. */
function roll(bearing: number, ce: number, cn: number, lengthM: number, speed: number, agl = 0) {
  const ue = Math.sin(bearing * DEG);
  const un = Math.cos(bearing * DEG);
  const steps = Math.round(lengthM / speed);
  const e: number[] = [];
  const n: number[] = [];
  const t: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const s = -lengthM / 2 + i * speed;
    e.push(ce + s * ue);
    n.push(cn + s * un);
    t.push(i);
  }
  return {
    track: { length: e.length, e, n, tUtcS: t },
    agl: e.map(() => agl),
  };
}

describe('groundRollSegments', () => {
  it('keeps fast movement on the ground near the field only', () => {
    const r = roll(106, 100, 0, 500, 15);
    const segs = groundRollSegments(r.track, r.agl, [0, 0]);
    expect(segs.length).toBe(r.track.length - 1);
    expect(segs[0]!.axisDeg).toBeCloseTo(106, 6);
    expect(segs[0]!.bearingDeg).toBeCloseTo(106, 6);
    // Reciprocal direction folds onto the same axis.
    const back = roll(286, 100, 0, 500, 15);
    expect(groundRollSegments(back.track, back.agl, [0, 0])[0]!.axisDeg).toBeCloseTo(106, 6);

    const taxi = roll(106, 100, 0, 100, 3);
    const lowPass = roll(106, 100, 0, 500, 15, 40);
    const far = roll(106, 5000, 0, 500, 15);
    const uncalibrated = roll(106, 100, 0, 500, 15, NaN);
    for (const x of [taxi, lowPass, far, uncalibrated]) {
      expect(groundRollSegments(x.track, x.agl, [0, 0])).toEqual([]);
    }
  });
});

describe('estimateRunway', () => {
  it('finds the dominant runway axis, its middle and rolled length despite a cross strip', () => {
    const segs: RollSegment[] = [];
    const add = (bearing: number, ce: number, cn: number, len: number, lateral: number) => {
      const r = roll(
        bearing,
        ce + lateral * Math.cos(bearing * DEG),
        cn - lateral * Math.sin(bearing * DEG),
        len,
        15,
      );
      segs.push(...groundRollSegments(r.track, r.agl, [0, 0]));
    };
    for (let i = 0; i < 20; i++) add(i % 2 ? 106 : 286, 100, 0, 500, (i % 5) * 5 - 10);
    for (let i = 0; i < 3; i++) add(20, -300, 300, 300, 0);

    const est = estimateRunway(segs)!;
    expect(est.axisDeg).toBeCloseTo(106, 0);
    expect(est.centre[0]).toBeCloseTo(100, -1);
    expect(est.centre[1]).toBeCloseTo(0, -1);
    expect(est.lengthM).toBeGreaterThan(440);
    expect(est.lengthM).toBeLessThan(500);
    expect(est.widthM).toBeLessThan(25);
    expect(est.share).toBeGreaterThan(0.85);
    expect(est.share).toBeLessThan(1);
    expect(est.towardsAxisShare).toBeCloseTo(0.5, 6);
  });

  it('handles a north–south runway across the 0/180 fold', () => {
    const segs: RollSegment[] = [];
    for (const b of [178, 2, 181, 359]) {
      const r = roll(b, 0, 0, 600, 12);
      segs.push(...groundRollSegments(r.track, r.agl, [0, 0]));
    }
    const est = estimateRunway(segs)!;
    expect(Math.min(est.axisDeg, 180 - est.axisDeg)).toBeLessThan(2);
    // Three of the four rolls head north (178° and 181° are southbound, 2° and 359° north).
    const north = est.axisDeg < 90 ? est.towardsAxisShare : 1 - est.towardsAxisShare;
    expect(north).toBeCloseTo(0.5, 6);
  });

  it('declines to guess from too few rolls', () => {
    const r = roll(106, 0, 0, 100, 15);
    expect(estimateRunway(groundRollSegments(r.track, r.agl, [0, 0]))).toBeNull();
  });
});

describe('estimateRunways', () => {
  const rolls = (): RollSegment[] => {
    const segs: RollSegment[] = [];
    const add = (bearing: number, ce: number, cn: number, len: number) => {
      const r = roll(bearing, ce, cn, len, 15);
      segs.push(...groundRollSegments(r.track, r.agl, [0, 0]));
    };
    // Main strip, mostly westbound; a short strip 424 m west, used north-eastbound only.
    for (let i = 0; i < 20; i++) add(i % 5 ? 290 : 110, 100, 0, 450);
    for (let i = 0; i < 4; i++) add(66, -324, 0, 500);
    // Take-offs veering off the main strip at 084°: nearer 06's heading than 10's, off its line.
    for (let i = 0; i < 4; i++) add(84, 400, 30, 200);
    return segs;
  };

  it('measures each strip the club names, including a short one used one way', () => {
    const segs = rolls();
    const strips = estimateRunways(segs, ['10', '28', '06']);
    expect(strips.map((s) => s.designators)).toEqual([['10', '28'], ['06']]);
    const [main, short] = strips as [(typeof strips)[0], (typeof strips)[0]];
    expect(main.axisDeg).toBeCloseTo(110, 0);
    expect(main.towardsAxisShare).toBeCloseTo(0.2, 2);
    expect(short.axisDeg).toBeCloseTo(66, 0);
    expect(short.centre[0]).toBeCloseTo(-324, -1);
    expect(short.centre[1]).toBeCloseTo(0, -1);
    expect(short.lengthM).toBeGreaterThan(430);
    expect(short.towardsAxisShare).toBeCloseTo(1, 6);
    expect(short.indices.every((i) => segs[i]!.e < 0)).toBe(true);
    expect(main.share + short.share).toBeLessThan(1);
    // A straight strip's ends share its heading; the end behind 110° is the western one.
    expect(main.ends[0].axisDeg).toBeCloseTo(110, 0);
    expect(main.ends[1].axisDeg).toBeCloseTo(110, 0);
    expect(main.ends[0].point[0]).toBeLessThan(main.centre[0]);
    expect(main.ends[1].point[0]).toBeGreaterThan(main.centre[0]);
  });

  it('follows a curved strip, taking each end’s heading from the rolls nearest it', () => {
    const segs: RollSegment[] = [];
    // Rolls from the south-west end at 045°, turning steadily to 090° over 450 m.
    for (let r = 0; r < 12; r++) {
      const e: number[] = [];
      const n: number[] = [];
      const t: number[] = [];
      let x = -600 + (r % 3) * 4;
      let y = -200;
      for (let i = 0; i <= 30; i++) {
        e.push(x);
        n.push(y);
        t.push(i);
        const b = (45 + (45 * i) / 30) * DEG;
        x += 15 * Math.sin(b);
        y += 15 * Math.cos(b);
      }
      const track = { length: e.length, e, n, tUtcS: t };
      segs.push(
        ...groundRollSegments(
          track,
          e.map(() => 0),
          [0, 0],
        ),
      );
    }
    const [strip] = estimateRunways(segs, ['06']);
    const [sw, ne] = strip!.ends;
    expect(sw.axisDeg).toBeGreaterThan(48);
    expect(sw.axisDeg).toBeLessThan(62);
    expect(ne.axisDeg).toBeGreaterThan(72);
    expect(ne.axisDeg).toBeLessThan(88);
    expect(Math.hypot(sw.point[0] + 600, sw.point[1] + 200)).toBeLessThan(40);
    // The centreline bows away from the chord between its ends.
    const path = strip!.path;
    const [p0, pm, p1] = [path[0]!, path[Math.floor(path.length / 2)]!, path[path.length - 1]!];
    const bow =
      Math.abs((pm[0] - p0[0]) * (p1[1] - p0[1]) - (pm[1] - p0[1]) * (p1[0] - p0[0])) /
      Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    expect(path.length).toBeGreaterThan(6);
    expect(bow).toBeGreaterThan(15);
  });

  it('leaves out strips nobody rolls on, and groups reciprocal designators', () => {
    expect(estimateRunways(rolls(), ['16', '34'])).toEqual([]);
    expect(groupDesignators(['10', '28', '06'])).toEqual([['10', '28'], ['06']]);
    expect(groupDesignators(['36', '18', '18'])).toEqual([['36', '18']]);
    expect(() => groupDesignators(['6'])).toThrow(/01–36/);
    expect(() => groupDesignators(['37'])).toThrow(/01–36/);
  });
});

describe('runwayDesignator', () => {
  it('names a landing direction the way a runway is painted', () => {
    expect(runwayDesignator(106.1)).toBe('11');
    expect(runwayDesignator(286.1)).toBe('29');
    expect(runwayDesignator(2)).toBe('36');
    expect(runwayDesignator(356)).toBe('36');
    expect(runwayDesignator(44)).toBe('04');
    expect(runwayDesignator(-10)).toBe('35');
  });
});
