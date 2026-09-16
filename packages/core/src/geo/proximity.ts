import { AIRBORNE_DEFAULTS, flightWindow, type AirborneOptions } from './airborne.ts';
import type { En } from './enu.ts';
import { closestPointOnSegment, type Approach, type EnuTrack } from './segment.ts';

export interface AirborneApproachOptions {
  /** Only approaches within this horizontal distance count. */
  maxDistM: number;
  /** Ignore approaches where the interpolated `track.altM` exceeds this (same datum). */
  ceilingM?: number | undefined;
  /** Length of the pieces a candidate segment is cut into when applying the airborne rule. */
  stepM?: number | undefined;
  airborne?: AirborneOptions | undefined;
}

export interface AirborneApproach extends Approach {
  /** Interpolated height above the field datum at the approach; NaN when uncalibrated. */
  altAglFieldM: number;
  /** `groundspeed-only` for uncalibrated flights: weaker, and must be surfaced as such. */
  airborneMethod: 'height-and-position' | 'groundspeed-only';
}

/** Upper bound on pieces per segment, so a corrupt kilometres-long jump cannot stall a query. */
const MAX_PIECES = 10_000;

/**
 * Closest *airborne* horizontal approach of a track to a point — the proximity query.
 *
 * `closestApproach` with an `airborneMask` drops every segment that has a grounded endpoint.
 * That is exact on raw 1–4 s fixes, but on a Douglas–Peucker-simplified trace a single segment
 * can run from the take-off roll to hundreds of metres up the climb-out, and the whole
 * low-level departure would vanish from the query. Here each candidate segment is cut into
 * `stepM` pieces and the airborne rule (`airborneMask`: inside the flight window, and above
 * `minAglM` or outside `fieldRadiusM`) is applied at interpolated positions and heights, so
 * only the part genuinely on or near the ground is excluded.
 *
 * `field` is the airfield reference in the track's ENU frame.
 */
export function closestAirborneApproach(
  track: EnuTrack,
  altAglFieldM: ArrayLike<number> | null,
  field: En,
  point: En,
  opts: AirborneApproachOptions,
): AirborneApproach | null {
  const { minAglM, fieldRadiusM, minGroundSpeedMs, sustainS } = {
    ...AIRBORNE_DEFAULTS,
    ...opts.airborne,
  };
  const { maxDistM, ceilingM, stepM = 5 } = opts;
  if (!(stepM > 0)) throw new RangeError('stepM must be positive');

  const [windowStart, windowEnd] = flightWindow(track, minGroundSpeedMs, sustainS);
  if (windowStart < 0) return null;

  let calibrated = false;
  if (altAglFieldM) {
    for (let i = 0; i < altAglFieldM.length && !calibrated; i++) {
      calibrated = !Number.isNaN(altAglFieldM[i]!);
    }
  }
  const airborneMethod = calibrated ? 'height-and-position' : 'groundspeed-only';
  const [pe, pn] = point;
  const [fe, fn] = field;
  const isAirborne = (e: number, n: number, agl: number): boolean =>
    !calibrated || agl >= minAglM || Math.hypot(e - fe, n - fn) > fieldRadiusM;

  let best: AirborneApproach | null = null;
  for (let i = windowStart; i < windowEnd; i++) {
    const ae = track.e[i]!;
    const an = track.n[i]!;
    const de = track.e[i + 1]! - ae;
    const dn = track.n[i + 1]! - an;
    const whole = closestPointOnSegment(pe, pn, ae, an, ae + de, an + dn);
    if (whole.distM > maxDistM || (best !== null && whole.distM >= best.distM)) continue;

    const lerp = (arr: ArrayLike<number>, f: number): number =>
      arr[i]! + (arr[i + 1]! - arr[i]!) * f;
    const aglAt = (f: number): number => (calibrated ? lerp(altAglFieldM!, f) : NaN);
    const pieces = Math.min(MAX_PIECES, Math.max(1, Math.ceil(Math.hypot(de, dn) / stepM)));

    let f0 = 0;
    let air0 = isAirborne(ae, an, aglAt(0));
    for (let j = 1; j <= pieces; j++) {
      const f1 = j / pieces;
      const air1 = isAirborne(ae + de * f1, an + dn * f1, aglAt(f1));
      if (air0 && air1) {
        const { t, distM } = closestPointOnSegment(
          pe,
          pn,
          ae + de * f0,
          an + dn * f0,
          ae + de * f1,
          an + dn * f1,
        );
        const frac = f0 + (f1 - f0) * t;
        const altM = lerp(track.altM, frac);
        if (
          distM <= maxDistM &&
          (best === null || distM < best.distM) &&
          (ceilingM === undefined || altM <= ceilingM)
        ) {
          best = {
            distM,
            tUtcS: lerp(track.tUtcS, frac),
            altM,
            altAglFieldM: aglAt(frac),
            index: i,
            frac,
            e: ae + de * frac,
            n: an + dn * frac,
            airborneMethod,
          };
        }
      }
      f0 = f1;
      air0 = air1;
    }
  }
  return best;
}
