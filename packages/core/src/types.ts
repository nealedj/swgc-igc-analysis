/** A WGS84 position in decimal degrees. */
export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * Parsed fixes as a struct of arrays. Every array has `length` entries.
 *
 * `tUtcS` is seconds since UTC midnight of the flight date (from HFDTE), with midnight
 * rollover applied, so it is strictly increasing and may exceed 86,400.
 * Altitudes are exactly as recorded — neither is height above ground. See `altitude/`.
 */
export interface Fixes {
  length: number;
  tUtcS: Float64Array;
  lat: Float64Array;
  lon: Float64Array;
  /** Pressure altitude, metres, ISA 1013.25 hPa datum. */
  pressAltM: Int32Array;
  /** GNSS altitude, metres, normally WGS84 ellipsoidal height. */
  gnssAltM: Int32Array;
}

export type ParseWarningCode =
  'malformed-b-record' | 'time-went-backwards' | 'midnight-rollover' | 'missing-date' | 'no-fixes';

export interface ParseWarning {
  code: ParseWarningCode;
  /** 1-based line number in the file, when the warning is about a specific line. */
  line?: number;
  message: string;
}

export interface ParseStats {
  lines: number;
  bRecords: number;
  accepted: number;
  vFixes: number;
  malformed: number;
  backwards: number;
  rollovers: number;
}

export interface ParsedIgc {
  /** Flight date as `YYYY-MM-DD` from HFDTE, or null when absent/unparseable. */
  date: string | null;
  headers: Record<string, string>;
  fixes: Fixes;
  warnings: ParseWarning[];
  stats: ParseStats;
}
