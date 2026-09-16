import { quantile } from '../stats/quantile.ts';
import type { En } from './enu.ts';

/**
 * Runway centrelines measured from the traces themselves: take-off and landing rolls are the
 * only fast movement on the ground, and they follow the runway. Grass sites have no surveyed
 * centreline, and club.json has no runway at all.
 */
export const RUNWAY_DEFAULTS = {
  /** Only rolls this close to the field reference. */
  maxDistM: 1500,
  /** On the ground: within this of the field datum at both ends of the segment. */
  maxAbsAglM: 4,
  /** Rolling, not taxiing or parked… */
  minSpeedMs: 8,
  /** …and not a low pass. */
  maxSpeedMs: 30,
  /**
   * Longest segment considered. LOD 0 merges a straight roll into one long segment (Douglas–Peucker
   * keeps it within 5 m of every logged fix), so this only guards against logging gaps.
   */
  maxGapS: 20,
  /** Segments within this of a strip's heading belong to it. */
  clusterTolDeg: 20,
  /** Fewer roll segments than this is not a measurement. */
  minSegments: 20,
  /**
   * How far a strip's true heading may lie from its designator. Designators are magnetic and
   * rounded, and club usage lags both: at Usk "28" is a 290° true strip and "06" a 066° one.
   */
  designatorTolDeg: 25,
  /**
   * A strip's rolls lie within this of its centreline. Further out, a roll on the right heading
   * belongs to another strip: a take-off veering off the main runway towards the short one.
   */
  maxAcrossM: 75,
  /** Rolls are cut into pieces this long along themselves to trace a strip's shape. */
  sampleStepM: 20,
  /** Spacing of the centreline drawn through a strip's rolls. */
  pathStepM: 50,
} as const;

export type RunwayOptions = { -readonly [K in keyof typeof RUNWAY_DEFAULTS]?: number };

const DEG = Math.PI / 180;

export interface RollSegment {
  /** Segment midpoint. */
  e: number;
  n: number;
  lengthM: number;
  /** Direction of travel, true, [0, 360). */
  bearingDeg: number;
  /** Direction folded into [0, 180): a runway has two ends. */
  axisDeg: number;
}

/** Ground-roll segments of one calibrated track. Uncalibrated tracks (NaN heights) give none. */
export function groundRollSegments(
  track: {
    length: number;
    e: ArrayLike<number>;
    n: ArrayLike<number>;
    tUtcS: ArrayLike<number>;
  },
  altAglFieldM: ArrayLike<number>,
  field: En,
  opts: RunwayOptions = {},
): RollSegment[] {
  const o = { ...RUNWAY_DEFAULTS, ...opts };
  const out: RollSegment[] = [];
  for (let i = 0; i + 1 < track.length; i++) {
    const e0 = track.e[i]!;
    const n0 = track.n[i]!;
    const e1 = track.e[i + 1]!;
    const n1 = track.n[i + 1]!;
    if (Math.hypot(e0 - field[0], n0 - field[1]) > o.maxDistM) continue;
    const dt = track.tUtcS[i + 1]! - track.tUtcS[i]!;
    if (!(dt > 0 && dt <= o.maxGapS)) continue;
    const d = Math.hypot(e1 - e0, n1 - n0);
    if (d / dt < o.minSpeedMs || d / dt > o.maxSpeedMs) continue;
    // NaN compares false, so uncalibrated heights never pass.
    if (!(Math.abs(altAglFieldM[i]!) <= o.maxAbsAglM)) continue;
    if (!(Math.abs(altAglFieldM[i + 1]!) <= o.maxAbsAglM)) continue;
    const deg = (Math.atan2(e1 - e0, n1 - n0) * 180) / Math.PI;
    out.push({
      e: (e0 + e1) / 2,
      n: (n0 + n1) / 2,
      lengthM: d,
      bearingDeg: (deg + 360) % 360,
      axisDeg: ((deg % 180) + 180) % 180,
    });
  }
  return out;
}

export interface RunwayEstimate {
  /** Middle of the rolled length, metres east/north of the field reference. */
  centre: En;
  /** True bearing of the centreline folded into [0, 180). The reciprocal is +180. */
  axisDeg: number;
  /** Rolled length along the centreline (2nd–98th percentile of roll positions). */
  lengthM: number;
  /** Lateral spread of rolls across the centreline (5th–95th percentile). */
  widthM: number;
  segments: number;
  /** Share of all roll distance on this runway; the rest is other strips and noise. */
  share: number;
  /**
   * Share of this runway's roll distance travelling towards `axisDeg` rather than its reciprocal.
   * Take-offs and landings both face into wind, so this is how often each end is in use.
   */
  towardsAxisShare: number;
  /** Indices of the roll segments measured. */
  indices: number[];
}

/** Axial difference between two directions in [0, 180), in [0, 90]. */
function axialDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 180;
  return d > 90 ? 180 - d : d;
}

/**
 * The peak of a length-weighted histogram of roll axes in 5° bins, smoothed over neighbouring
 * bins (circularly) so a heading on a bin edge is not split. Null when the histogram is empty.
 */
function axisPeak(
  segments: readonly RollSegment[],
  keep: (s: RollSegment) => boolean,
): number | null {
  const hist = new Float64Array(36);
  for (const s of segments)
    if (keep(s)) hist[Math.min(35, Math.floor(s.axisDeg / 5))]! += s.lengthM;
  let peak: number | null = null;
  let best = 0;
  for (let b = 0; b < 36; b++) {
    const v = hist[(b + 35) % 36]! + 2 * hist[b]! + hist[(b + 1) % 36]!;
    if (v > best) {
      best = v;
      peak = b * 5 + 2.5;
    }
  }
  return peak;
}

/** A weighted principal-axis fit of the chosen roll segments. */
function fitStrip(
  segments: readonly RollSegment[],
  indices: number[],
  totalM: number,
): RunwayEstimate {
  const cluster = indices.map((i) => segments[i]!);
  let w = 0;
  let me = 0;
  let mn = 0;
  for (const s of cluster) {
    w += s.lengthM;
    me += s.e * s.lengthM;
    mn += s.n * s.lengthM;
  }
  me /= w;
  mn /= w;
  let cee = 0;
  let cnn = 0;
  let cen = 0;
  for (const s of cluster) {
    const de = s.e - me;
    const dn = s.n - mn;
    cee += s.lengthM * de * de;
    cnn += s.lengthM * dn * dn;
    cen += s.lengthM * de * dn;
  }
  // Principal axis angle from east, counter-clockwise; bearing is clockwise from north.
  const theta = 0.5 * Math.atan2(2 * cen, cee - cnn);
  const ue = Math.cos(theta);
  const un = Math.sin(theta);
  const along = cluster.map((s) => (s.e - me) * ue + (s.n - mn) * un);
  const across = cluster.map((s) => (s.n - mn) * ue - (s.e - me) * un);
  const lo = quantile(along, 0.02);
  const hi = quantile(along, 0.98);
  const mid = (lo + hi) / 2;
  const bearing = 90 - (theta * 180) / Math.PI;
  const axisDeg = ((bearing % 180) + 180) % 180;
  let towards = 0;
  for (const s of cluster) {
    if (Math.abs(((s.bearingDeg - axisDeg + 540) % 360) - 180) < 90) towards += s.lengthM;
  }

  return {
    centre: [me + mid * ue, mn + mid * un],
    axisDeg,
    lengthM: hi - lo,
    widthM: quantile(across, 0.95) - quantile(across, 0.05),
    segments: cluster.length,
    share: w / totalM,
    towardsAxisShare: towards / w,
    indices,
  };
}

const totalLength = (segments: readonly RollSegment[]): number =>
  segments.reduce((a, s) => a + s.lengthM, 0);

/**
 * The dominant runway: the peak of a length-weighted histogram of roll directions, then a
 * weighted principal-axis fit to the rolls within `clusterTolDeg` of it.
 */
export function estimateRunway(
  segments: readonly RollSegment[],
  opts: RunwayOptions = {},
): RunwayEstimate | null {
  const o = { ...RUNWAY_DEFAULTS, ...opts };
  if (segments.length < o.minSegments) return null;
  const peak = axisPeak(segments, () => true);
  if (peak === null) return null;
  const indices: number[] = [];
  segments.forEach((s, i) => {
    if (axialDiff(s.axisDeg, peak) <= o.clusterTolDeg) indices.push(i);
  });
  if (indices.length < o.minSegments) return null;
  return fitStrip(segments, indices, totalLength(segments));
}

const DESIGNATOR = /^(0[1-9]|[12]\d|3[0-6])$/;

/** "06", "28", "36": two digits, 01–36. */
export const isRunwayDesignator = (d: string): boolean => DESIGNATOR.test(d);

/**
 * Designators grouped by strip, in first-mention order: reciprocals (18 apart, "10" and "28")
 * are one strip; a designator alone ("06") is a strip the club uses one way.
 */
export function groupDesignators(designators: readonly string[]): string[][] {
  const groups: string[][] = [];
  for (const d of designators) {
    if (!isRunwayDesignator(d)) throw new RangeError(`"${d}" is not a runway designator (01–36)`);
    const group = groups.find((g) => g.some((x) => Math.abs(Number(x) - Number(d)) % 18 === 0));
    if (!group) groups.push([d]);
    else if (!group.includes(d)) group.push(d);
  }
  return groups;
}

export interface RunwayEnd {
  /** Where the rolls run out at this end. */
  point: En;
  /** Heading of the strip at this end, folded into [0, 180): what a landing lines up on. */
  axisDeg: number;
}

export interface RunwayShape {
  /** Centreline through the rolls, from the end behind `axisDeg` to the end ahead of it. */
  path: En[];
  /** The ends behind and ahead of `axisDeg`. */
  ends: [RunwayEnd, RunwayEnd];
}

export interface RunwayStripEstimate extends RunwayEstimate, RunwayShape {
  /** The club's designators for this strip, e.g. ["10", "28"] or ["06"]. */
  designators: string[];
}

function weightedMedian(values: readonly number[], weights: readonly number[]): number {
  const order = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const half = weights.reduce((a, w) => a + w, 0) / 2;
  let acc = 0;
  for (const i of order) {
    acc += weights[i]!;
    if (acc >= half) return values[i]!;
  }
  return values[order[order.length - 1]!] ?? 0;
}

/**
 * A strip's shape. The centreline follows the weighted median of the rolls across the strip,
 * `pathStepM` apart. Each end's heading is fitted to the rolls in the half of the strip nearest
 * it: on a curved strip (Usk's 06 starts at 045° and ends at 085°) that, not the chord, is what
 * an aircraft landing there lines up on.
 */
export function describeStrip(
  segments: readonly RollSegment[],
  est: RunwayEstimate,
  opts: RunwayOptions = {},
): RunwayShape {
  const o = { ...RUNWAY_DEFAULTS, ...opts };
  // LOD 0 merges a straight roll into one long segment: cut each into short pieces along itself.
  const samples: RollSegment[] = [];
  for (const i of est.indices) {
    const s = segments[i]!;
    const k = Math.max(1, Math.round(s.lengthM / o.sampleStepM));
    const se = Math.sin(s.bearingDeg * DEG);
    const sn = Math.cos(s.bearingDeg * DEG);
    for (let j = 0; j < k; j++) {
      const t = ((j + 0.5) / k - 0.5) * s.lengthM;
      samples.push({ ...s, e: s.e + t * se, n: s.n + t * sn, lengthM: s.lengthM / k });
    }
  }
  const [ce, cn] = est.centre;
  const ue = Math.sin(est.axisDeg * DEG);
  const un = Math.cos(est.axisDeg * DEG);
  const along = samples.map((s) => (s.e - ce) * ue + (s.n - cn) * un);
  const across = samples.map((s) => (s.e - ce) * un - (s.n - cn) * ue);
  const lo = quantile(along, 0.02);
  const hi = quantile(along, 0.98);
  const at = (a: number, x: number): En => [ce + a * ue + x * un, cn + a * un - x * ue];

  const bins = Math.max(1, Math.ceil((hi - lo) / o.pathStepM));
  const step = (hi - lo) / bins;
  const byBin: number[][] = Array.from({ length: bins }, () => []);
  along.forEach((a, i) => {
    if (a >= lo && a <= hi) byBin[Math.min(bins - 1, Math.floor((a - lo) / step))]!.push(i);
  });
  const raw = byBin.map((idx) =>
    idx.length
      ? weightedMedian(
          idx.map((i) => across[i]!),
          idx.map((i) => samples[i]!.lengthM),
        )
      : null,
  );
  const known = raw.flatMap((v, b) => (v === null ? [] : [[b, v] as const]));
  const filled = raw.map(
    (v, b) =>
      v ??
      known.reduce((x, y) => (Math.abs(y[0] - b) < Math.abs(x[0] - b) ? y : x), [b, 0] as const)[1],
  );
  const smooth = filled.map((_, b) => {
    const w = filled.slice(Math.max(0, b - 1), b + 2);
    return w.reduce((x, y) => x + y, 0) / w.length;
  });
  const path: En[] = [
    at(lo, smooth[0]!),
    ...smooth.map((x, b) => at(lo + (b + 0.5) * step, x)),
    at(hi, smooth[bins - 1]!),
  ];

  const mid = (lo + hi) / 2;
  const end = (behind: boolean): RunwayEnd => {
    const half = along.flatMap((a, i) => ((behind ? a <= mid : a >= mid) ? [i] : []));
    if (half.length < 2) return { point: at(behind ? lo : hi, 0), axisDeg: est.axisDeg };
    const fit = fitStrip(samples, half, 1);
    const ve = Math.sin(fit.axisDeg * DEG);
    const vn = Math.cos(fit.axisDeg * DEG);
    const h = fit.lengthM / 2;
    const p1: En = [fit.centre[0] - h * ve, fit.centre[1] - h * vn];
    const p2: En = [fit.centre[0] + h * ve, fit.centre[1] + h * vn];
    const far = (p: En): number => Math.hypot(p[0] - ce, p[1] - cn);
    return { point: far(p1) > far(p2) ? p1 : p2, axisDeg: fit.axisDeg };
  };
  return { path, ends: [end(true), end(false)] };
}

/**
 * Every strip the club names. Each group of designators (`groupDesignators`) is searched within
 * `designatorTolDeg` of its heading for the peak of roll directions; each roll then joins the
 * strip whose peak is nearest, if within `clusterTolDeg` of that peak or `designatorTolDeg` of
 * the strip's designator (so a curved strip keeps the rolls at its far-turned end). Rolls more
 * than `maxAcrossM` off the strip's line are dropped as belonging elsewhere, and the rest are
 * fitted and described (`describeStrip`). Strips with too few rolls are left out. Busiest first.
 */
export function estimateRunways(
  segments: readonly RollSegment[],
  designators: readonly string[],
  opts: RunwayOptions = {},
): RunwayStripEstimate[] {
  const o = { ...RUNWAY_DEFAULTS, ...opts };
  const groups = groupDesignators(designators);
  const nominals = groups.map((g) => (Number(g[0]) * 10) % 180);
  const peaks = nominals.map((nominal) =>
    axisPeak(segments, (s) => axialDiff(s.axisDeg, nominal) <= o.designatorTolDeg),
  );
  const members: number[][] = groups.map(() => []);
  segments.forEach((s, i) => {
    let best = -1;
    let bestDiff = Infinity;
    peaks.forEach((p, k) => {
      if (p === null) return;
      const d = axialDiff(s.axisDeg, p);
      const eligible =
        d <= o.clusterTolDeg || axialDiff(s.axisDeg, nominals[k]!) <= o.designatorTolDeg;
      if (eligible && d < bestDiff) {
        best = k;
        bestDiff = d;
      }
    });
    if (best >= 0) members[best]!.push(i);
  });

  const totalM = totalLength(segments);
  const out: RunwayStripEstimate[] = [];
  groups.forEach((designatorsOfStrip, k) => {
    const peak = peaks[k];
    const idx = members[k]!;
    if (peak === null || peak === undefined || idx.length < o.minSegments) return;
    // Offsets across the peak heading, around their weighted median: robust to the minority of
    // rolls that sit on another strip's line.
    const ue = Math.sin(peak * DEG);
    const un = Math.cos(peak * DEG);
    const across = idx.map((i) => segments[i]!.e * un - segments[i]!.n * ue);
    const middle = weightedMedian(
      across,
      idx.map((i) => segments[i]!.lengthM),
    );
    const kept = idx.filter((_, j) => Math.abs(across[j]! - middle) <= o.maxAcrossM);
    if (kept.length < o.minSegments) return;
    const est = fitStrip(segments, kept, totalM);
    out.push({ ...est, ...describeStrip(segments, est, o), designators: designatorsOfStrip });
  });
  return out.sort((a, b) => b.share - a.share);
}

/** Runway designator for a true landing direction: "11" for 106°, "36" for 002°. */
export function runwayDesignator(bearingDeg: number): string {
  const n = Math.round((((bearingDeg % 360) + 360) % 360) / 10) || 36;
  return String(n).padStart(2, '0');
}
