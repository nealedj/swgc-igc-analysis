export interface Resampled<K extends string> {
  length: number;
  e: Float64Array;
  n: Float64Array;
  /** Along-track distance of each output point from the start, metres. */
  distM: Float64Array;
  channels: Record<K, Float64Array>;
}

/**
 * Resample a path to fixed along-track spacing, linearly interpolating position and every
 * extra channel (time, height, lat/lon…).
 *
 * Fixes are time-sampled, so a thermalling glider contributes far more fixes per metre than
 * a cruising one. Always resample by distance before any density aggregation, or the
 * picture shows where aircraft flew slowly rather than where they flew.
 *
 * The final point is always included, so the last gap may be shorter than `spacingM`.
 */
export function resampleByDistance<K extends string>(
  e: ArrayLike<number>,
  n: ArrayLike<number>,
  channels: Record<K, ArrayLike<number>>,
  spacingM: number,
): Resampled<K> {
  if (!(spacingM > 0)) throw new RangeError('spacingM must be positive');
  const cum = cumulativeDistance(e, n);
  const total = cum.length > 0 ? cum[cum.length - 1]! : 0;
  const count =
    cum.length === 0 ? 0 : Math.floor(total / spacingM) + 1 + (total % spacingM > 1e-9 ? 1 : 0);
  const targets = new Float64Array(count);
  for (let k = 0; k < count; k++) targets[k] = Math.min(k * spacingM, total);
  return sampleAt(e, n, channels, cum, targets);
}

/** Resample to exactly `count` points equally spaced along the path (e.g. 64 for clustering). */
export function resampleToCount<K extends string>(
  e: ArrayLike<number>,
  n: ArrayLike<number>,
  channels: Record<K, ArrayLike<number>>,
  count: number,
): Resampled<K> {
  if (!Number.isInteger(count) || count < 2) throw new RangeError('count must be an integer ≥ 2');
  const cum = cumulativeDistance(e, n);
  if (cum.length === 0) throw new RangeError('Cannot resample an empty path');
  const total = cum[cum.length - 1]!;
  const targets = new Float64Array(count);
  for (let k = 0; k < count; k++) targets[k] = (total * k) / (count - 1);
  return sampleAt(e, n, channels, cum, targets);
}

function cumulativeDistance(e: ArrayLike<number>, n: ArrayLike<number>): Float64Array {
  if (e.length !== n.length) throw new RangeError('e and n lengths differ');
  const cum = new Float64Array(e.length);
  for (let i = 1; i < e.length; i++) {
    cum[i] = cum[i - 1]! + Math.hypot(e[i]! - e[i - 1]!, n[i]! - n[i - 1]!);
  }
  return cum;
}

function sampleAt<K extends string>(
  e: ArrayLike<number>,
  n: ArrayLike<number>,
  channels: Record<K, ArrayLike<number>>,
  cum: Float64Array,
  targets: Float64Array,
): Resampled<K> {
  const keys = Object.keys(channels) as K[];
  for (const k of keys) {
    if (channels[k].length !== e.length) throw new RangeError(`Channel ${k} length differs`);
  }
  const m = targets.length;
  const outE = new Float64Array(m);
  const outN = new Float64Array(m);
  const outCh = Object.fromEntries(keys.map((k) => [k, new Float64Array(m)])) as Record<
    K,
    Float64Array
  >;

  let seg = 0;
  for (let k = 0; k < m; k++) {
    const d = targets[k]!;
    // Advance to the segment containing d; skips zero-length segments.
    while (seg + 2 < cum.length && cum[seg + 1]! < d) seg++;
    const i = seg;
    const j = Math.min(seg + 1, cum.length - 1);
    const segLen = cum[j]! - cum[i]!;
    const f = segLen > 0 ? Math.min(1, Math.max(0, (d - cum[i]!) / segLen)) : 0;
    outE[k] = e[i]! + (e[j]! - e[i]!) * f;
    outN[k] = n[i]! + (n[j]! - n[i]!) * f;
    for (const key of keys) {
      const src = channels[key];
      outCh[key][k] = src[i]! + (src[j]! - src[i]!) * f;
    }
  }
  return { length: m, e: outE, n: outN, distM: targets, channels: outCh };
}
