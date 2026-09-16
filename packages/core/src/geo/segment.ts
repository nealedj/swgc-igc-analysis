import type { Fixes } from '../types.ts';
import type { PassChoice } from './corridor.ts';
import type { En, Enu } from './enu.ts';

/**
 * A trace in local ENU metres. `altM` is whichever height the caller is working in —
 * the datum is the caller's responsibility and must travel with the result.
 */
export interface EnuTrack {
  length: number;
  e: Float64Array;
  n: Float64Array;
  tUtcS: Float64Array;
  altM: Float64Array;
}

export function toEnuTrack(fixes: Fixes, enu: Enu, altM: ArrayLike<number>): EnuTrack {
  if (altM.length !== fixes.length) throw new RangeError('altM length must match fixes');
  const e = new Float64Array(fixes.length);
  const n = new Float64Array(fixes.length);
  for (let i = 0; i < fixes.length; i++) {
    const [ei, ni] = enu.toEnu(fixes.lat[i]!, fixes.lon[i]!);
    e[i] = ei;
    n[i] = ni;
  }
  return { length: fixes.length, e, n, tUtcS: fixes.tUtcS.slice(), altM: Float64Array.from(altM) };
}

/** Closest point to `p` on segment a→b. `t` ∈ [0, 1] is the fraction along the segment. */
export function closestPointOnSegment(
  pe: number,
  pn: number,
  ae: number,
  an: number,
  be: number,
  bn: number,
): { t: number; distM: number } {
  const de = be - ae;
  const dn = bn - an;
  const len2 = de * de + dn * dn;
  let t = len2 === 0 ? 0 : ((pe - ae) * de + (pn - an) * dn) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return { t, distM: Math.hypot(ae + t * de - pe, an + t * dn - pn) };
}

export interface ClosestApproachOptions {
  /** Ignore approaches farther than this. */
  maxDistM?: number;
  /** Ignore approaches where the interpolated height (in the track's datum) exceeds this. */
  ceilingM?: number;
  /**
   * Per-fix airborne mask (see `airborneMask`). A segment is eligible only when both
   * endpoints are airborne. Without it, an aircraft parked on the grid qualifies at 0 ft.
   */
  airborne?: Uint8Array;
}

export interface Approach {
  distM: number;
  tUtcS: number;
  altM: number;
  /** Segment start index; the point lies `frac` of the way to `index + 1`. */
  index: number;
  frac: number;
  e: number;
  n: number;
}

/**
 * Horizontal closest approach of the track to a point, solved on every segment rather
 * than at fixes — at 4 s logging a glider moves ~110 m between fixes.
 *
 * With `ceilingM`, a segment is judged at its own closest point; the result is the
 * nearest such point that is at or below the ceiling.
 */
export function closestApproach(
  track: EnuTrack,
  point: En,
  opts: ClosestApproachOptions = {},
): Approach | null {
  const { maxDistM = Infinity, ceilingM = Infinity, airborne } = opts;
  const [pe, pn] = point;
  let best: Approach | null = null;

  const consider = (index: number, frac: number, distM: number): void => {
    if (distM > maxDistM || (best !== null && distM >= best.distM)) return;
    const j = Math.min(index + 1, track.length - 1);
    const lerp = (arr: Float64Array): number => arr[index]! + (arr[j]! - arr[index]!) * frac;
    const altM = lerp(track.altM);
    if (!(altM <= ceilingM)) return;
    best = {
      distM,
      tUtcS: lerp(track.tUtcS),
      altM,
      index,
      frac,
      e: lerp(track.e),
      n: lerp(track.n),
    };
  };

  if (track.length === 1) {
    if (!airborne || airborne[0]) consider(0, 0, Math.hypot(track.e[0]! - pe, track.n[0]! - pn));
    return best;
  }
  for (let i = 0; i + 1 < track.length; i++) {
    if (airborne && !(airborne[i] && airborne[i + 1])) continue;
    const { t, distM } = closestPointOnSegment(
      pe,
      pn,
      track.e[i]!,
      track.n[i]!,
      track.e[i + 1]!,
      track.n[i + 1]!,
    );
    consider(i, t, distM);
  }
  return best;
}

export interface GateCrossing {
  tUtcS: number;
  altM: number;
  /** Signed distance from the gate midpoint along A→B; positive towards B. */
  offsetFromMidM: number;
  /** +1 when crossing from the left of A→B to the right, −1 for right to left. */
  direction: 1 | -1;
  index: number;
  frac: number;
}

/** Every crossing of the gate segment A→B, with time and height interpolated at the crossing. */
export function gateCrossings(
  track: EnuTrack,
  a: En,
  b: En,
  airborne?: Uint8Array,
): GateCrossing[] {
  const [ae, an] = a;
  const ge = b[0] - ae;
  const gn = b[1] - an;
  const gateLen = Math.hypot(ge, gn);
  const out: GateCrossing[] = [];
  if (gateLen === 0) return out;

  for (let i = 0; i + 1 < track.length; i++) {
    if (airborne && !(airborne[i] && airborne[i + 1])) continue;
    const pe = track.e[i]!;
    const pn = track.n[i]!;
    const se = track.e[i + 1]! - pe;
    const sn = track.n[i + 1]! - pn;
    const denom = cross(se, sn, ge, gn);
    if (denom === 0) continue; // parallel or degenerate
    const qe = ae - pe;
    const qn = an - pn;
    // p + t·s = a + u·g
    const t = cross(qe, qn, ge, gn) / denom;
    const u = cross(qe, qn, se, sn) / denom;
    // Half-open in t so a crossing exactly at a shared fix is counted once.
    if (t < 0 || t >= 1 || u < 0 || u > 1) continue;
    const j = i + 1;
    out.push({
      tUtcS: track.tUtcS[i]! + (track.tUtcS[j]! - track.tUtcS[i]!) * t,
      altM: track.altM[i]! + (track.altM[j]! - track.altM[i]!) * t,
      offsetFromMidM: (u - 0.5) * gateLen,
      // Left of A→B has positive cross(g, p − a). Moving left→right makes cross(s, g) positive.
      direction: denom > 0 ? 1 : -1,
      index: i,
      frac: t,
    });
  }
  return out;
}

/**
 * The one crossing a flight contributes to a gate: its first or last in the wanted direction
 * (+1 left→right of A→B, −1 right→left, 0 either). Crossings must be in time order.
 */
export function pickCrossing(
  crossings: readonly GateCrossing[],
  pass: PassChoice,
  direction: 1 | -1 | 0 = 0,
): GateCrossing | null {
  const wanted = direction === 0 ? crossings : crossings.filter((c) => c.direction === direction);
  return (pass === 'first' ? wanted[0] : wanted[wanted.length - 1]) ?? null;
}

/**
 * Along-track and cross-track coordinates relative to the axis A→B.
 * `alongM` is measured from A; `crossM` is positive to the left of A→B.
 */
export function projectToAxis(
  track: Pick<EnuTrack, 'length' | 'e' | 'n'>,
  a: En,
  b: En,
): { alongM: Float64Array; crossM: Float64Array } {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len === 0) throw new RangeError('Axis endpoints must differ');
  const ue = (b[0] - a[0]) / len;
  const un = (b[1] - a[1]) / len;
  const alongM = new Float64Array(track.length);
  const crossM = new Float64Array(track.length);
  for (let i = 0; i < track.length; i++) {
    const de = track.e[i]! - a[0];
    const dn = track.n[i]! - a[1];
    alongM[i] = de * ue + dn * un;
    crossM[i] = cross(ue, un, de, dn);
  }
  return { alongM, crossM };
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}
