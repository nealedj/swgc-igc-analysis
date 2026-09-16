import type { Fixes, LatLon } from '../types.ts';
import { makeEnu } from '../geo/enu.ts';
import { quantile } from '../stats/quantile.ts';

/**
 * Chosen against the 2026 season (1,828 traces), scoring each option's datum against the
 * median altitude of the same trace's stationary on-field fixes:
 *
 *   300 m, no speed gate (original rule)  94.5% calibrated, error p90 7.5 m, p99 50 m
 *   300 m, < 15 m/s                       19.5% — club.json's reference point is ~400 m from
 *                                         where aircraft actually stand, so the only fixes
 *                                         within 300 m are take-off and landing rolls
 *   1000 m, < 15 m/s                      93.8%, p90 6.5 m, p99 12.9 m
 *   1000 m, < 5 m/s   (chosen)            86.1%, p90 3.4 m, p99 10.2 m
 *   1000 m, no speed gate                 99.1%, p99 209 m (overflights "calibrated")
 */
export const CALIBRATION_DEFAULTS = {
  /**
   * Fixes within this distance of the airfield reference are candidates for the ground datum.
   * Large enough to cover the whole airfield from a reference point anywhere on it.
   */
  radiusM: 1000,
  /** Quantile of candidate altitudes taken as the datum: robust to climb-out inside the radius. */
  percentile: 0.1,
  /** Fewer candidates than this and the flight is not calibrated. */
  minFixes: 5,
  /**
   * Candidates must also be below this groundspeed — standing or taxiing on the field. Without
   * it a trace that only overflies the field (logger started late, or a flight that landed
   * away) would be "calibrated" to its overflight height.
   */
  maxGroundSpeedMs: 5,
  /** GNSS is used when at least this fraction of fixes have a non-zero GNSS altitude. */
  minGnssFraction: 0.9,
} as const;

export type AltitudeChannel = 'gnss' | 'pressure';

export interface CalibrationOptions {
  radiusM?: number;
  percentile?: number;
  minFixes?: number;
  maxGroundSpeedMs?: number;
  /** Force a channel instead of choosing automatically. */
  channel?: AltitudeChannel;
}

export type Calibration =
  | {
      method: 'field-p10';
      channel: AltitudeChannel;
      /** Ground datum in the channel's own reference, as recorded (GNSS datum varies by source; ISA for pressure). */
      datumM: number;
      onFieldCount: number;
    }
  | {
      method: 'none';
      channel: AltitudeChannel;
      /** `implausible-datum`: see `checkGroundDatum`. */
      reason: 'too-few-on-field-fixes' | 'implausible-datum';
      onFieldCount: number;
      /** The datum that was measured and rejected, for `implausible-datum`. */
      rejectedDatumM?: number;
    };

/** True when the logger recorded GNSS altitude (some write 00000 throughout). */
export function gnssUsable(
  fixes: Fixes,
  minFraction: number = CALIBRATION_DEFAULTS.minGnssFraction,
): boolean {
  if (fixes.length === 0) return false;
  let nonZero = 0;
  for (let i = 0; i < fixes.length; i++) if (fixes.gnssAltM[i] !== 0) nonZero++;
  return nonZero / fixes.length >= minFraction;
}

export function channelValues(fixes: Fixes, channel: AltitudeChannel): Int32Array {
  return channel === 'gnss' ? fixes.gnssAltM : fixes.pressAltM;
}

/**
 * Per-flight self-calibration of the ground datum: the 10th percentile of altitude over
 * slow fixes on the airfield (see `CALIBRATION_DEFAULTS`). Heights relative to this datum are
 * height above **airfield level**, measured rather than assumed.
 *
 * Flights without enough on-field fixes are reported as `method: 'none'` — exclude them
 * from height statistics rather than guessing.
 */
export function calibrateGroundDatum(
  fixes: Fixes,
  field: LatLon,
  opts: CalibrationOptions = {},
): Calibration {
  const { radiusM, percentile, minFixes, maxGroundSpeedMs } = { ...CALIBRATION_DEFAULTS, ...opts };
  const channel = opts.channel ?? (gnssUsable(fixes) ? 'gnss' : 'pressure');
  const alt = channelValues(fixes, channel);
  const enu = makeEnu(field);

  const e = new Float64Array(fixes.length);
  const n = new Float64Array(fixes.length);
  for (let i = 0; i < fixes.length; i++) [e[i], n[i]] = enu.toEnu(fixes.lat[i]!, fixes.lon[i]!);

  const candidates: number[] = [];
  for (let i = 0; i < fixes.length; i++) {
    if (Math.hypot(e[i]!, n[i]!) > radiusM) continue;
    if (groundSpeedAt(i, e, n, fixes.tUtcS) > maxGroundSpeedMs) continue;
    candidates.push(alt[i]!);
  }

  if (candidates.length < minFixes) {
    return {
      method: 'none',
      channel,
      reason: 'too-few-on-field-fixes',
      onFieldCount: candidates.length,
    };
  }
  return {
    method: 'field-p10',
    channel,
    datumM: quantile(candidates, percentile),
    onFieldCount: candidates.length,
  };
}

/** Central-difference groundspeed at fix i (one-sided at the ends). */
function groundSpeedAt(i: number, e: Float64Array, n: Float64Array, t: Float64Array): number {
  const a = Math.max(0, i - 1);
  const b = Math.min(e.length - 1, i + 1);
  const dt = t[b]! - t[a]!;
  if (dt <= 0) return 0;
  return Math.hypot(e[b]! - e[a]!, n[b]! - n[a]!) / dt;
}
