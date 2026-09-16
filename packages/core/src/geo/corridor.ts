import { quantiles } from '../stats/quantile.ts';
import type { En } from './enu.ts';

/**
 * Corridor analysis (BRIEF §8, Mode B): each flight's pass along a reference axis is sampled at
 * the centre of every along-track bin, and the bins summarised as percentiles across flights.
 */
export const CORRIDOR_DEFAULTS = {
  /** Along-track bin length. */
  binM: 100,
  /** A fix farther than this either side of the axis is not flying the corridor. */
  halfWidthM: 750,
  /**
   * A segment counts only when it heads along the axis within this angle. Excludes base legs
   * crossing the extended centreline, downwind legs flown the other way, and circling.
   */
  headingTolDeg: 45,
  /**
   * Fixes further apart than this are not interpolated between: the pass is split there. Generous,
   * because LOD 0 merges straight flight into long segments (Douglas–Peucker keeps every logged fix
   * within 5 m of them): a synthetic final approach is one 50 s segment. This only stops
   * interpolation across genuine holes in the log.
   */
  maxGapS: 120,
  /** A pass must cover at least this much of the axis, so a brief clip of the corridor is ignored. */
  minCoverM: 300,
  /**
   * Percentiles are withheld from bins with fewer flights than this. Below about 20, p5 and p95
   * are simply the extreme flights: on the 2026 season the 5–12 flight bins 2.5 km out made the
   * ribbon hook sideways on one or two wide circuits.
   */
  minBinCount: 20,
} as const;

export type PassChoice = 'first' | 'last';

export interface CorridorOptions {
  binM?: number;
  halfWidthM?: number;
  headingTolDeg?: number;
  maxGapS?: number;
  minCoverM?: number;
  /**
   * A pass must end at or below this height above the field (metres): it ends in a landing. Tells
   * a final approach from a downwind leg flown the same way beside it. Off when undefined.
   */
  endBelowM?: number | undefined;
  /** Which qualifying pass a flight contributes when it flies the corridor more than once. */
  pass?: PassChoice;
}

export interface CorridorTrack {
  length: number;
  e: ArrayLike<number>;
  n: ArrayLike<number>;
  tUtcS: ArrayLike<number>;
  altAmslM: ArrayLike<number>;
  /** NaN for uncalibrated flights. */
  altAglFieldM: ArrayLike<number>;
}

/** One flight's samples at consecutive bin centres `fromBin … fromBin + length − 1`. */
export interface CorridorPass {
  fromBin: number;
  /** Signed offset from the axis, positive to the left of A→B (the direction of travel). */
  crossM: Float64Array;
  altAmslM: Float64Array;
  altAglFieldM: Float64Array;
  tUtcS: Float64Array;
}

export function corridorBinCount(a: En, b: En, binM: number): number {
  return Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / binM);
}

/**
 * The flight's chosen pass along the axis A→B, sampled at bin centres by interpolating between
 * fixes, or null when it never flies the corridor.
 *
 * A pass is a run of consecutive segments that are airborne at both ends, no longer than
 * `maxGapS`, inside `halfWidthM` at both ends, and heading along A→B within `headingTolDeg`.
 * Along-track distance therefore increases strictly within a pass, so each bin is sampled once.
 */
export function corridorPass(
  track: CorridorTrack,
  airborne: Uint8Array | undefined,
  a: En,
  b: En,
  opts: CorridorOptions = {},
): CorridorPass | null {
  const o = { ...CORRIDOR_DEFAULTS, pass: 'last' as PassChoice, ...opts };
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len === 0) throw new RangeError('Axis endpoints must differ');
  const bins = Math.floor(len / o.binM);
  if (bins < 1) return null;
  const axisLen = bins * o.binM;
  const ue = (b[0] - a[0]) / len;
  const un = (b[1] - a[1]) / len;
  const cosTol = Math.cos((o.headingTolDeg * Math.PI) / 180);

  const n = track.length;
  const s = new Float64Array(n);
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const de = track.e[i]! - a[0];
    const dn = track.n[i]! - a[1];
    s[i] = de * ue + dn * un;
    d[i] = ue * dn - un * de;
  }

  const eligible = (i: number): boolean => {
    if (airborne && !(airborne[i] && airborne[i + 1])) return false;
    const dt = track.tUtcS[i + 1]! - track.tUtcS[i]!;
    if (!(dt > 0 && dt <= o.maxGapS)) return false;
    if (Math.abs(d[i]!) > o.halfWidthM || Math.abs(d[i + 1]!) > o.halfWidthM) return false;
    const ds = s[i + 1]! - s[i]!;
    if (!(ds > 0) || ds < cosTol * Math.hypot(ds, d[i + 1]! - d[i]!)) return false;
    return s[i + 1]! >= 0 && s[i]! <= axisLen;
  };

  // Runs of eligible segments [first, last], with the along-track span they cover.
  let chosen: [number, number] | null = null;
  let runStart = -1;
  const endsLow = (last: number): boolean => {
    if (o.endBelowM === undefined) return true;
    const end = Math.min(s[last + 1]!, axisLen);
    const f = (end - s[last]!) / (s[last + 1]! - s[last]!);
    const h = track.altAglFieldM;
    return h[last]! + (h[last + 1]! - h[last]!) * f <= o.endBelowM;
  };
  const close = (last: number): void => {
    if (runStart < 0) return;
    const cover = Math.min(s[last + 1]!, axisLen) - Math.max(s[runStart]!, 0);
    if (cover >= o.minCoverM && endsLow(last) && (o.pass === 'last' || chosen === null)) {
      chosen = [runStart, last];
    }
    runStart = -1;
  };
  for (let i = 0; i + 1 < n; i++) {
    if (eligible(i)) {
      if (runStart < 0) runStart = i;
    } else {
      close(i - 1);
    }
  }
  close(n - 2);
  if (chosen === null) return null;

  // Assigned inside `close`, which control-flow narrowing cannot see.
  const [first, last] = chosen as [number, number];
  const lo = Math.max(s[first]!, 0);
  const hi = Math.min(s[last + 1]!, axisLen);
  const fromBin = Math.max(0, Math.ceil(lo / o.binM - 0.5));
  const toBin = Math.min(bins - 1, Math.floor(hi / o.binM - 0.5));
  const count = Math.max(0, toBin - fromBin + 1);
  const out: CorridorPass = {
    fromBin,
    crossM: new Float64Array(count),
    altAmslM: new Float64Array(count),
    altAglFieldM: new Float64Array(count),
    tUtcS: new Float64Array(count),
  };
  let j = first;
  for (let k = 0; k < count; k++) {
    const centre = (fromBin + k + 0.5) * o.binM;
    while (j < last && s[j + 1]! < centre) j++;
    const f = (centre - s[j]!) / (s[j + 1]! - s[j]!);
    const lerp = (arr: ArrayLike<number>): number => arr[j]! + (arr[j + 1]! - arr[j]!) * f;
    out.crossM[k] = lerp(d);
    out.altAmslM[k] = lerp(track.altAmslM);
    out.altAglFieldM[k] = lerp(track.altAglFieldM);
    out.tUtcS[k] = lerp(track.tUtcS);
  }
  return out;
}

export interface Percentiles {
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export const PERCENTILE_LEVELS = [0.05, 0.25, 0.5, 0.75, 0.95] as const;

/** p5/p25/p50/p75/p95 of the non-NaN values, or null when fewer than `minCount` remain. */
export function percentilesOf(values: ArrayLike<number>, minCount = 1): Percentiles | null {
  const [p5, p25, p50, p75, p95] = quantiles(values, PERCENTILE_LEVELS);
  let count = 0;
  for (let i = 0; i < values.length; i++) if (!Number.isNaN(values[i]!)) count++;
  if (count < Math.max(1, minCount)) return null;
  return { p5: p5!, p25: p25!, p50: p50!, p75: p75!, p95: p95! };
}

export interface CorridorBin {
  index: number;
  /** Bin centre, metres along A→B. */
  alongM: number;
  /** Flights sampled in this bin. */
  n: number;
  /** Of those, flights with a height above the field datum. */
  nHeight: number;
  crossM: Percentiles | null;
  altAmslM: Percentiles | null;
  altAglFieldM: Percentiles | null;
}

/** Percentiles across flights for every bin. Bins with too few flights carry counts only. */
export function summariseCorridor(
  passes: readonly CorridorPass[],
  bins: number,
  binM: number,
  minBinCount: number = CORRIDOR_DEFAULTS.minBinCount,
): CorridorBin[] {
  const cross = Array.from({ length: bins }, () => [] as number[]);
  const amsl = Array.from({ length: bins }, () => [] as number[]);
  const agl = Array.from({ length: bins }, () => [] as number[]);
  for (const p of passes) {
    for (let k = 0; k < p.crossM.length; k++) {
      const bin = p.fromBin + k;
      if (bin < 0 || bin >= bins) continue;
      cross[bin]!.push(p.crossM[k]!);
      amsl[bin]!.push(p.altAmslM[k]!);
      agl[bin]!.push(p.altAglFieldM[k]!);
    }
  }
  return cross.map((c, i) => {
    const nHeight = agl[i]!.filter((v) => !Number.isNaN(v)).length;
    return {
      index: i,
      alongM: (i + 0.5) * binM,
      n: c.length,
      nHeight,
      crossM: percentilesOf(c, minBinCount),
      altAmslM: percentilesOf(amsl[i]!, minBinCount),
      altAglFieldM: percentilesOf(agl[i]!, minBinCount),
    };
  });
}
