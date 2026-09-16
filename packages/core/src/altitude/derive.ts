import type { Fixes } from '../types.ts';
import { channelValues, gnssUsable, type Calibration } from './calibrate.ts';
import { geoidSeparationM } from './geoid.ts';

/**
 * What a trace's GNSS altitude is measured from. The IGC specification asks for the WGS84
 * ellipsoid, but sources differ: the gliding.app files for 2026 (all FLARM-derived,
 * manufacturer code LXX, no HFALG header) record height above mean sea level — their
 * stationary on-field GNSS altitude has a median of 25 m on a 26 m airfield, where
 * ellipsoidal heights would read about 77 m. Assuming the wrong one shifts every AMSL height
 * by the geoid separation: ~51 m (~167 ft) in South Wales.
 */
export type GnssDatum = 'ellipsoid' | 'geoid';

/**
 * How `altAmslM` was obtained. Record it alongside every stored height.
 * - `gnss-egm96`: GNSS ellipsoidal height minus EGM96 geoid separation.
 * - `gnss-as-recorded`: GNSS height already relative to mean sea level; used unchanged.
 * - `pressure-field-calibrated`: field-calibrated pressure height plus the configured
 *   airfield elevation. Only as good as that elevation.
 * - `none`: no defensible AMSL height for this flight.
 */
export type AmslMethod = 'gnss-egm96' | 'gnss-as-recorded' | 'pressure-field-calibrated' | 'none';

export interface DerivedAltitudes {
  /** Metres above mean sea level. NaN when unavailable. */
  altAmslM: Float64Array;
  /** Metres above the airfield ground datum (per-flight calibration). NaN when uncalibrated. */
  altAglFieldM: Float64Array;
  amslMethod: AmslMethod;
  /** Median EGM96 separation along the trace, metres (applied only for `gnss-egm96`). */
  geoidSepM: number;
  /**
   * The airfield elevation this flight implies (its GNSS ground datum converted to AMSL).
   * A per-flight measurement of the field's height, for checking the configured value.
   */
  impliedFieldAmslM: number | null;
}

export interface DeriveOptions {
  /** What the GNSS altitude channel is relative to. Deliberately required: there is no safe default. */
  gnssDatum: GnssDatum;
  /** Confirmed airfield elevation AMSL in metres. Needed only for the pressure fallback. */
  fieldElevationM?: number | undefined;
}

export function deriveAltitudes(
  fixes: Fixes,
  calib: Calibration,
  opts: DeriveOptions,
): DerivedAltitudes {
  const len = fixes.length;
  const altAglFieldM = new Float64Array(len).fill(NaN);
  const altAmslM = new Float64Array(len).fill(NaN);

  if (calib.method === 'field-p10') {
    const alt = channelValues(fixes, calib.channel);
    for (let i = 0; i < len; i++) altAglFieldM[i] = alt[i]! - calib.datumM;
  }

  let amslMethod: AmslMethod = 'none';
  const geoidSepM = medianGeoidSeparationM(fixes);
  let impliedFieldAmslM: number | null = null;

  if (gnssUsable(fixes)) {
    if (opts.gnssDatum === 'geoid') {
      for (let i = 0; i < len; i++) altAmslM[i] = fixes.gnssAltM[i]!;
      amslMethod = 'gnss-as-recorded';
    } else if (Number.isFinite(geoidSepM)) {
      for (let i = 0; i < len; i++) {
        altAmslM[i] = fixes.gnssAltM[i]! - geoidSeparationM(fixes.lat[i]!, fixes.lon[i]!);
      }
      if (altAmslM.every(Number.isFinite)) amslMethod = 'gnss-egm96';
      else altAmslM.fill(NaN);
    }
    if (amslMethod !== 'none' && calib.method === 'field-p10' && calib.channel === 'gnss') {
      impliedFieldAmslM = calib.datumM - (amslMethod === 'gnss-egm96' ? geoidSepM : 0);
    }
  }

  if (amslMethod === 'none' && calib.method === 'field-p10' && opts.fieldElevationM !== undefined) {
    for (let i = 0; i < len; i++) altAmslM[i] = altAglFieldM[i]! + opts.fieldElevationM;
    amslMethod = 'pressure-field-calibrated';
  }

  return { altAmslM, altAglFieldM, amslMethod, geoidSepM, impliedFieldAmslM };
}

/** Median EGM96 separation over the trace's fixes; NaN if empty or any fix is outside the grid. */
export function medianGeoidSeparationM(fixes: Fixes): number {
  if (fixes.length === 0) return NaN;
  const seps = new Float64Array(fixes.length);
  for (let i = 0; i < fixes.length; i++) {
    seps[i] = geoidSeparationM(fixes.lat[i]!, fixes.lon[i]!);
    if (Number.isNaN(seps[i]!)) return NaN;
  }
  return seps.sort()[fixes.length >> 1]!;
}

export interface GnssDatumInference {
  datum: GnssDatum;
  /** `header`: HFALG record. `field-elevation`: ground datum matched the known field height. */
  basis: 'header' | 'field-elevation' | 'fallback';
}

export interface GnssDatumEvidence {
  /** Value of the `HFALG` header (IGC 2016+: `GEO` or `ELL`), if present. */
  headerAlg?: string | null | undefined;
  calib: Calibration;
  /** Confirmed airfield elevation AMSL, metres. */
  fieldElevationM?: number | undefined;
  /** Median geoid separation along the trace (`medianGeoidSeparationM`). */
  geoidSepM: number;
  /** Used when neither the header nor the field provides evidence. */
  fallback: GnssDatum;
}

/**
 * Decide what a trace's GNSS altitude is relative to, from the strongest evidence available:
 * 1. the `HFALG` header, when the logger declares it;
 * 2. the trace's own ground datum — standing on a field of known elevation, a geoid-referenced
 *    trace reads ≈ elevation and an ellipsoid-referenced one ≈ elevation + N. Accepted only
 *    when the datum is within N/4 (~13 m here) of one of them — well outside the ground-datum
 *    error (p99 ≈ 10 m on 2026 data) yet far from the ambiguous midpoint;
 * 3. otherwise the caller's fallback, reported as such.
 */
export function inferGnssDatum(e: GnssDatumEvidence): GnssDatumInference {
  const alg = e.headerAlg?.trim().toUpperCase();
  if (alg?.startsWith('GEO') || alg?.startsWith('MSL')) return { datum: 'geoid', basis: 'header' };
  if (alg?.startsWith('ELL')) return { datum: 'ellipsoid', basis: 'header' };

  const { calib, fieldElevationM: elevation, geoidSepM: n } = e;
  if (
    calib.method === 'field-p10' &&
    calib.channel === 'gnss' &&
    elevation !== undefined &&
    Number.isFinite(n) &&
    Math.abs(n) >= 10
  ) {
    const toGeoid = Math.abs(calib.datumM - elevation);
    const toEllipsoid = Math.abs(calib.datumM - (elevation + n));
    if (Math.min(toGeoid, toEllipsoid) < Math.abs(n) / 4) {
      return { datum: toGeoid <= toEllipsoid ? 'geoid' : 'ellipsoid', basis: 'field-elevation' };
    }
  }
  return { datum: e.fallback, basis: 'fallback' };
}

/**
 * A GNSS ground datum further than this from the height the airfield should read at is
 * rejected. On the 2026 season 1,570 of 1,572 GNSS datums lie within 25 m of the 26 m field
 * (p99 error ≈ 10 m). The two outside, at 287 m and 556 m, came from thermals logged at 20–70 s
 * intervals: fixes a whole circle apart over the field looked stationary. Kept below N/2
 * (~25 m in South Wales) so a trace read in the wrong datum is caught too.
 */
export const DATUM_TOLERANCE_M = 25;

export interface GroundDatumCheck {
  /** The datum the trace's GNSS altitude was taken to be relative to. */
  gnssDatum: GnssDatum;
  /** Confirmed airfield elevation AMSL, metres. Without it nothing can be checked. */
  fieldElevationM?: number | undefined;
  /** Median geoid separation along the trace (`medianGeoidSeparationM`). */
  geoidSepM: number;
  toleranceM?: number | undefined;
}

/**
 * Reject a GNSS ground datum that cannot be the airfield: standing on a field of known
 * elevation, the datum should read ≈ elevation (geoid) or ≈ elevation + N (ellipsoid).
 * A rejected flight becomes uncalibrated — no height above the field — rather than carrying
 * heights hundreds of metres out. Pressure datums (ISA, weather-dependent) pass unchecked.
 */
export function checkGroundDatum(calib: Calibration, c: GroundDatumCheck): Calibration {
  if (calib.method !== 'field-p10' || calib.channel !== 'gnss') return calib;
  if (c.fieldElevationM === undefined) return calib;
  const expected = c.fieldElevationM + (c.gnssDatum === 'ellipsoid' ? c.geoidSepM : 0);
  if (!Number.isFinite(expected)) return calib;
  if (Math.abs(calib.datumM - expected) <= (c.toleranceM ?? DATUM_TOLERANCE_M)) return calib;
  return {
    method: 'none',
    channel: calib.channel,
    reason: 'implausible-datum',
    onFieldCount: calib.onFieldCount,
    rejectedDatumM: calib.datumM,
  };
}
