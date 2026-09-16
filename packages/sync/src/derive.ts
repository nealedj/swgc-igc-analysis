import { mkdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  calibrateGroundDatum,
  checkGroundDatum,
  deriveAltitudes,
  douglasPeucker,
  encodeTrace,
  fixEpochSeconds,
  inferGnssDatum,
  LOD_TOLERANCES_M,
  makeEnu,
  medianGeoidSeparationM,
  parseIgc,
  quantile,
  type GnssDatum,
  type LatLon,
} from '@swgc/core';
import { derivedTracePath } from '@swgc/db';
import { writeFileAtomic } from './download.ts';

/**
 * Bump whenever derivation logic or its defaults change: traces derived by an older version
 * are re-derived even though their IGC files have not changed.
 *   1 — initial
 *   2 — calibration over the whole airfield (1 km, < 5 m/s); explicit GNSS datum per trace
 *   3 — ground datums implausibly far from the field elevation are rejected (`checkGroundDatum`)
 */
export const DERIVE_VERSION = 3;

/**
 * With `auto` and no evidence in a trace (no HFALG header, not calibrated), GNSS altitude is
 * taken as geoid-referenced: every 2026 gliding.app trace with field evidence read ≈ field
 * elevation, not elevation + geoid separation. The basis is recorded as `fallback`.
 */
export const AUTO_GNSS_DATUM_FALLBACK: GnssDatum = 'geoid';

export interface FieldReference {
  ref: LatLon;
  /** Confirmed airfield elevation AMSL, metres. */
  elevationM?: number | undefined;
  gnssDatum: GnssDatum | 'auto';
}

/** Summary row for the `trace` table (everything except flight uuid, source hash and timestamps). */
export interface TraceSummary {
  fixCount: number;
  firstFixUtc: string | null;
  lastFixUtc: string | null;
  bboxMinLat: number | null;
  bboxMinLon: number | null;
  bboxMaxLat: number | null;
  bboxMaxLon: number | null;
  maxAltAmslM: number | null;
  minAltAmslM: number | null;
  maxAltAglFieldM: number | null;
  groundDatumM: number | null;
  datumMethod: string;
  datumChannel: string | null;
  onFieldFixCount: number | null;
  amslMethod: string;
  geoidSepM: number | null;
  impliedFieldAmslM: number | null;
  gnssDatum: GnssDatum | null;
  gnssDatumBasis: 'header' | 'field-elevation' | 'fallback' | 'configured' | null;
  loggerIntervalMedianS: number | null;
  lodFixCounts: string | null;
  parseStatus: 'ok' | 'no-fixes' | 'no-date' | 'error';
  parseWarnings: string | null;
  deriveVersion: number;
}

/** Where a trace's gzipped LOD blob lives; the layout is shared with the API. */
export const derivedPath = derivedTracePath;

export function emptySummary(
  parseStatus: TraceSummary['parseStatus'],
  parseWarnings: string | null,
  fixCount = 0,
): TraceSummary {
  return {
    fixCount,
    firstFixUtc: null,
    lastFixUtc: null,
    bboxMinLat: null,
    bboxMinLon: null,
    bboxMaxLat: null,
    bboxMaxLon: null,
    maxAltAmslM: null,
    minAltAmslM: null,
    maxAltAglFieldM: null,
    groundDatumM: null,
    datumMethod: 'none',
    datumChannel: null,
    onFieldFixCount: null,
    amslMethod: 'none',
    geoidSepM: null,
    impliedFieldAmslM: null,
    gnssDatum: null,
    gnssDatumBasis: null,
    loggerIntervalMedianS: null,
    lodFixCounts: null,
    parseStatus,
    parseWarnings,
    deriveVersion: DERIVE_VERSION,
  };
}

/**
 * Parse an IGC file, calibrate its altitude, and write the four gzipped LOD blobs.
 * `fallbackDate` (the flight record's date) is used when the file has no HFDTE header.
 */
export function deriveTrace(
  igcFile: string,
  uuid: string,
  fallbackDate: string,
  field: FieldReference,
  derivedDir: string,
): TraceSummary {
  const parsed = parseIgc(new Uint8Array(readFileSync(igcFile)));
  const warnings = parsed.warnings.length ? JSON.stringify(parsed.warnings.slice(0, 20)) : null;
  if (parsed.fixes.length < 2) return emptySummary('no-fixes', warnings, parsed.fixes.length);
  const date = parsed.date ?? fallbackDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return emptySummary('no-date', warnings, parsed.fixes.length);
  }

  const { fixes } = parsed;
  const measured = calibrateGroundDatum(fixes, field.ref);
  const geoidSepM = medianGeoidSeparationM(fixes);
  const datum =
    field.gnssDatum === 'auto'
      ? inferGnssDatum({
          headerAlg: parsed.headers['ALG'],
          calib: measured,
          fieldElevationM: field.elevationM,
          geoidSepM,
          fallback: AUTO_GNSS_DATUM_FALLBACK,
        })
      : { datum: field.gnssDatum, basis: 'configured' as const };
  const calib = checkGroundDatum(measured, {
    gnssDatum: datum.datum,
    fieldElevationM: field.elevationM,
    geoidSepM,
  });
  const rejectedDatum =
    calib.method === 'none' && calib.reason === 'implausible-datum'
      ? {
          code: 'implausible-datum',
          message: `Ground datum ${calib.rejectedDatumM!.toFixed(1)} m rejected: the airfield should read about ${field.elevationM} m. Flight left uncalibrated.`,
        }
      : null;
  const alts = deriveAltitudes(fixes, calib, {
    gnssDatum: datum.datum,
    fieldElevationM: field.elevationM,
  });
  const tEpochS = fixEpochSeconds(date, fixes.tUtcS);

  // Simplify in field-centred metres, keeping vertical detail from the best height available.
  const enu = makeEnu(field.ref);
  const e = new Float64Array(fixes.length);
  const n = new Float64Array(fixes.length);
  const z = new Float64Array(fixes.length);
  for (let i = 0; i < fixes.length; i++) {
    [e[i], n[i]] = enu.toEnu(fixes.lat[i]!, fixes.lon[i]!);
    const amsl = alts.altAmslM[i]!;
    z[i] = Number.isFinite(amsl) ? amsl : fixes.pressAltM[i]!;
  }

  mkdirSync(derivedDir, { recursive: true });
  const input = {
    tEpochS,
    lat: fixes.lat,
    lon: fixes.lon,
    altAmslM: alts.altAmslM,
    altAglFieldM: alts.altAglFieldM,
  };
  const lodCounts = LOD_TOLERANCES_M.map((tol, lod) => {
    const kept = douglasPeucker(e, n, z, tol);
    writeFileAtomic(
      derivedPath(derivedDir, uuid, lod),
      gzipSync(encodeTrace(input, kept), { level: 9 }),
    );
    return kept.length;
  });

  const intervals = new Float64Array(fixes.length - 1);
  for (let i = 1; i < fixes.length; i++) intervals[i - 1] = fixes.tUtcS[i]! - fixes.tUtcS[i - 1]!;

  return {
    fixCount: fixes.length,
    firstFixUtc: new Date(tEpochS[0]! * 1000).toISOString(),
    lastFixUtc: new Date(tEpochS[tEpochS.length - 1]! * 1000).toISOString(),
    bboxMinLat: minOf(fixes.lat),
    bboxMinLon: minOf(fixes.lon),
    bboxMaxLat: maxOf(fixes.lat),
    bboxMaxLon: maxOf(fixes.lon),
    maxAltAmslM: maxOf(alts.altAmslM),
    minAltAmslM: minOf(alts.altAmslM),
    maxAltAglFieldM: maxOf(alts.altAglFieldM),
    groundDatumM: calib.method === 'field-p10' ? calib.datumM : null,
    datumMethod: calib.method,
    datumChannel: calib.channel,
    onFieldFixCount: calib.onFieldCount,
    amslMethod: alts.amslMethod,
    geoidSepM: Number.isFinite(geoidSepM) ? geoidSepM : null,
    // A rejected datum still reports the field elevation it implies, so a wrongly configured
    // FIELD_ELEVATION_M shows up as a measured/configured mismatch rather than silently
    // uncalibrating every flight.
    impliedFieldAmslM:
      alts.impliedFieldAmslM ??
      (rejectedDatum && calib.method === 'none'
        ? calib.rejectedDatumM! - (datum.datum === 'ellipsoid' ? geoidSepM : 0)
        : null),
    gnssDatum: alts.amslMethod.startsWith('gnss') ? datum.datum : null,
    gnssDatumBasis: alts.amslMethod.startsWith('gnss') ? datum.basis : null,
    loggerIntervalMedianS: quantile(intervals, 0.5),
    lodFixCounts: JSON.stringify(lodCounts),
    parseStatus: 'ok',
    parseWarnings: rejectedDatum
      ? JSON.stringify([...parsed.warnings.slice(0, 20), rejectedDatum])
      : warnings,
    deriveVersion: DERIVE_VERSION,
  };
}

function minOf(a: ArrayLike<number>): number | null {
  let m = Infinity;
  for (let i = 0; i < a.length; i++) if (a[i]! < m) m = a[i]!;
  return Number.isFinite(m) ? m : null;
}

function maxOf(a: ArrayLike<number>): number | null {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) if (a[i]! > m) m = a[i]!;
  return Number.isFinite(m) ? m : null;
}
