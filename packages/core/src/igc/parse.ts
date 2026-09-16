import type { Fixes, ParsedIgc, ParseStats, ParseWarning } from '../types.ts';
import { decodeLatin1 } from './decode.ts';

const DAY_S = 86_400;
const HALF_DAY_S = 43_200;
/** Minimum length of a B record: fields run to column 35 (exclusive). */
const B_RECORD_MIN_LENGTH = 35;
/** Stored warnings are capped; `stats` keeps the true counts. */
export const MAX_STORED_WARNINGS = 100;

const DIGITS = /^\d+$/;
const SIGNED_ALT = /^-?\d+$/;
const HFDTE = /^HFDTE(?:DATE:)?(\d{2})(\d{2})(\d{2})/;

/**
 * Parse an IGC file. Only B records produce fixes; H records populate `headers`.
 *
 * Never throws on file content: malformed records are skipped and reported in `warnings`.
 * Accepts raw bytes (decoded as latin-1) or an already-decoded string.
 */
export function parseIgc(input: Uint8Array | string): ParsedIgc {
  const text = typeof input === 'string' ? input : decodeLatin1(input);
  const lines = text.split(/\r?\n/);

  const warnings: ParseWarning[] = [];
  const stats: ParseStats = {
    lines: lines.length,
    bRecords: 0,
    accepted: 0,
    vFixes: 0,
    malformed: 0,
    backwards: 0,
    rollovers: 0,
  };
  const warn = (w: ParseWarning): void => {
    if (warnings.length < MAX_STORED_WARNINGS) warnings.push(w);
  };

  const headers: Record<string, string> = {};
  let date: string | null = null;

  // Grow-on-demand plain arrays, copied to typed arrays at the end.
  const t: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  const press: number[] = [];
  const gnss: number[] = [];

  let dayOffset = 0;
  let prevT = -Infinity;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    const kind = line.charCodeAt(0);

    if (kind === 0x48 /* H */) {
      const m = HFDTE.exec(line);
      if (m && date === null) date = parseDate(m[1]!, m[2]!, m[3]!);
      const code = line.slice(2, 5);
      if (code.length === 3 && !(code in headers)) {
        const colon = line.indexOf(':');
        headers[code] = (colon >= 0 ? line.slice(colon + 1) : line.slice(5)).trim();
      }
      continue;
    }
    if (kind !== 0x42 /* B */) continue;

    stats.bRecords++;
    const fix = parseBRecord(line);
    if (fix === null) {
      stats.malformed++;
      warn({
        code: 'malformed-b-record',
        line: lineNo,
        message: `Malformed B record: ${JSON.stringify(line)}`,
      });
      continue;
    }
    if (fix.validity === 'V') {
      stats.vFixes++;
      continue;
    }

    let tS = fix.timeS + dayOffset;
    if (tS < prevT - HALF_DAY_S) {
      dayOffset += DAY_S;
      tS += DAY_S;
      stats.rollovers++;
      warn({ code: 'midnight-rollover', line: lineNo, message: 'Time crossed UTC midnight' });
    }
    if (tS <= prevT) {
      // Duplicate or out-of-order fix; keep time strictly increasing.
      stats.backwards++;
      if (tS < prevT) {
        warn({
          code: 'time-went-backwards',
          line: lineNo,
          message: `Fix time ${tS}s before previous ${prevT}s`,
        });
      }
      continue;
    }
    prevT = tS;

    t.push(tS);
    lat.push(fix.lat);
    lon.push(fix.lon);
    press.push(fix.pressAltM);
    gnss.push(fix.gnssAltM);
  }

  stats.accepted = t.length;
  if (date === null) warn({ code: 'missing-date', message: 'No parseable HFDTE header' });
  if (t.length === 0) warn({ code: 'no-fixes', message: 'No valid B-record fixes' });

  const fixes: Fixes = {
    length: t.length,
    tUtcS: Float64Array.from(t),
    lat: Float64Array.from(lat),
    lon: Float64Array.from(lon),
    pressAltM: Int32Array.from(press),
    gnssAltM: Int32Array.from(gnss),
  };
  return { date, headers, fixes, warnings, stats };
}

interface BRecord {
  timeS: number;
  lat: number;
  lon: number;
  validity: 'A' | 'V';
  pressAltM: number;
  gnssAltM: number;
}

/**
 * Fixed-width B record: time 1–7, latitude 7–15, longitude 15–24, validity 24,
 * pressure altitude 25–30, GNSS altitude 30–35 (0-based, end-exclusive).
 */
export function parseBRecord(line: string): BRecord | null {
  if (line.length < B_RECORD_MIN_LENGTH || line[0] !== 'B') return null;

  const time = line.slice(1, 7);
  if (!DIGITS.test(time)) return null;
  const hh = Number(time.slice(0, 2));
  const mm = Number(time.slice(2, 4));
  const ss = Number(time.slice(4, 6));
  if (hh > 23 || mm > 59 || ss > 59) return null;

  const lat = parseAngle(line.slice(7, 9), line.slice(9, 14), line[14]!, 'N', 'S', 90);
  const lon = parseAngle(line.slice(15, 18), line.slice(18, 23), line[23]!, 'E', 'W', 180);
  if (lat === null || lon === null) return null;

  const validity = line[24];
  if (validity !== 'A' && validity !== 'V') return null;

  const pressRaw = line.slice(25, 30);
  const gnssRaw = line.slice(30, 35);
  if (!SIGNED_ALT.test(pressRaw) || !SIGNED_ALT.test(gnssRaw)) return null;

  return {
    timeS: hh * 3600 + mm * 60 + ss,
    lat,
    lon,
    validity,
    pressAltM: Number(pressRaw),
    gnssAltM: Number(gnssRaw),
  };
}

/** Degrees + thousandths of minutes (`MMmmm`) + hemisphere letter → signed decimal degrees. */
function parseAngle(
  degStr: string,
  minStr: string,
  hemi: string,
  pos: string,
  neg: string,
  maxDeg: number,
): number | null {
  if (!DIGITS.test(degStr) || !DIGITS.test(minStr)) return null;
  if (hemi !== pos && hemi !== neg) return null;
  const minutes = Number(minStr) / 1000;
  if (minutes >= 60) return null;
  const value = Number(degStr) + minutes / 60;
  if (value > maxDeg) return null;
  return hemi === neg ? -value : value;
}

function parseDate(dd: string, mm: string, yy: string): string | null {
  const day = Number(dd);
  const month = Number(mm);
  const year = 2000 + Number(yy);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return `${year}-${mm}-${dd}`;
}

/** Epoch seconds for each fix, given the flight date (`YYYY-MM-DD`) the times are relative to. */
export function fixEpochSeconds(date: string, tUtcS: Float64Array): Float64Array {
  const midnight = Date.parse(`${date}T00:00:00Z`) / 1000;
  if (Number.isNaN(midnight)) throw new RangeError(`Invalid date: ${date}`);
  const out = new Float64Array(tUtcS.length);
  for (let i = 0; i < tUtcS.length; i++) out[i] = midnight + tUtcS[i]!;
  return out;
}
