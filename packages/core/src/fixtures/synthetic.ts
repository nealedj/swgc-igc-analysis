import type { LatLon } from '../types.ts';
import { makeEnu } from '../geo/enu.ts';

/**
 * Synthetic IGC traces with known geometry, for tests here and in later packages.
 *
 * Paths are keyframes in ENU metres about a reference point, linearly interpolated.
 * Keyframe heights are *true* AMSL; the generator adds pressure bias and geoid offset
 * so the tests can check those are removed.
 */

/** [seconds since start, east m, north m, true altitude AMSL m] */
export type Keyframe = readonly [tS: number, e: number, n: number, altAmslM: number];

export interface SyntheticSpec {
  ref: LatLon;
  /** `YYYY-MM-DD`, written as HFDTE. */
  date: string;
  /** UTC seconds of day of the first fix. May be such that the trace crosses midnight. */
  startUtcS: number;
  intervalS: number;
  keyframes: readonly Keyframe[];
  /** Added to true altitude in the pressure channel (QNH ≠ 1013.25). */
  pressureBiasM?: number;
  /** Added to true altitude in the GNSS channel (geoid separation). */
  gnssOffsetM?: number;
  /** Write 00000 for GNSS altitude, as some loggers do. */
  gnssZero?: boolean;
  /** Deterministic horizontal jitter amplitude, metres. */
  jitterM?: number;
  /** Fix indices written with validity `V`. */
  vFixIndices?: readonly number[];
  /** Raw lines inserted after the fix at each index. */
  insertAfterFix?: ReadonlyArray<readonly [index: number, line: string]>;
  headerLines?: readonly string[];
}

export function positionAt(
  keyframes: readonly Keyframe[],
  tS: number,
): { e: number; n: number; altM: number } {
  const first = keyframes[0];
  if (!first) throw new RangeError('keyframes must not be empty');
  if (tS <= first[0]) return { e: first[1], n: first[2], altM: first[3] };
  for (let k = 1; k < keyframes.length; k++) {
    const b = keyframes[k]!;
    if (tS <= b[0]) {
      const a = keyframes[k - 1]!;
      const f = (tS - a[0]) / (b[0] - a[0]);
      return {
        e: a[1] + (b[1] - a[1]) * f,
        n: a[2] + (b[2] - a[2]) * f,
        altM: a[3] + (b[3] - a[3]) * f,
      };
    }
  }
  const last = keyframes[keyframes.length - 1]!;
  return { e: last[1], n: last[2], altM: last[3] };
}

export function generateIgc(spec: SyntheticSpec): string {
  const enu = makeEnu(spec.ref);
  const durationS = spec.keyframes[spec.keyframes.length - 1]![0];
  const vFix = new Set(spec.vFixIndices ?? []);
  const inserts = new Map<number, string[]>();
  for (const [i, line] of spec.insertAfterFix ?? [])
    inserts.set(i, [...(inserts.get(i) ?? []), line]);

  const [yyyy, mm, dd] = spec.date.split('-');
  const lines = [
    'AXXXSYNTHETIC',
    `HFDTEDATE:${dd}${mm}${yyyy!.slice(2)},01`,
    'HFPLTPILOTINCHARGE:Synthetic Pilot',
    'HFGTYGLIDERTYPE:Synthetic',
    ...(spec.headerLines ?? []),
  ];

  const count = Math.floor(durationS / spec.intervalS) + 1;
  for (let k = 0; k < count; k++) {
    const tS = k * spec.intervalS;
    const p = positionAt(spec.keyframes, tS);
    const j = spec.jitterM ?? 0;
    const { lat, lon } = enu.fromEnu(p.e + j * Math.sin(k * 1.7), p.n + j * Math.cos(k * 2.3));
    const press = p.altM + (spec.pressureBiasM ?? 0);
    const gnss = spec.gnssZero ? 0 : p.altM + (spec.gnssOffsetM ?? 0);
    const utc = (spec.startUtcS + tS) % 86_400;
    lines.push(
      'B' +
        formatTime(utc) +
        formatAngle(lat, 2, 'N', 'S') +
        formatAngle(lon, 3, 'E', 'W') +
        (vFix.has(k) ? 'V' : 'A') +
        formatAlt(press) +
        formatAlt(gnss),
    );
    for (const extra of inserts.get(k) ?? []) lines.push(extra);
  }
  return lines.join('\r\n') + '\r\n';
}

function formatTime(s: number): string {
  const t = Math.floor(s);
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((v) => pad(v, 2)).join('');
}

/** DDMMmmmN / DDDMMmmmE, rounding to the nearest thousandth of a minute. */
function formatAngle(value: number, degDigits: number, pos: string, neg: string): string {
  const thousandths = Math.round(Math.abs(value) * 60_000);
  const deg = Math.floor(thousandths / 60_000);
  const minT = thousandths - deg * 60_000;
  return pad(deg, degDigits) + pad(minT, 5) + (value < 0 ? neg : pos);
}

function formatAlt(m: number): string {
  const v = Math.round(m);
  return v < 0 ? '-' + pad(-v, 4) : pad(v, 5);
}

function pad(v: number, width: number): string {
  return String(v).padStart(width, '0');
}

// ---------------------------------------------------------------------------
// Named scenarios. The reference point is arbitrary and synthetic — not the Usk datum.

export const FIXTURE_REF: LatLon = { lat: 51.7, lon: -2.9 };
export const FIXTURE_DATE = '2026-06-14';
/** Synthetic airfield elevation AMSL for the scenarios, metres. */
export const FIXTURE_FIELD_ELEVATION_M = 80;

const base = { ref: FIXTURE_REF, date: FIXTURE_DATE, startUtcS: 12 * 3600, intervalS: 1 } as const;
const E = FIXTURE_FIELD_ELEVATION_M;

export interface Scenario {
  spec: SyntheticSpec;
  igc: string;
}

function scenario(spec: SyntheticSpec): Scenario {
  return { spec, igc: generateIgc(spec) };
}

/** Northbound straight line 250 m east of the origin at 380 m AMSL, 30 m/s, abeam the origin at t=100 s. */
export function offsetLine(): Scenario & { offsetM: number; altAmslM: number; abeamS: number } {
  return {
    ...scenario({
      ...base,
      keyframes: [
        [0, 250, -3000, 380],
        [200, 250, 3000, 380],
      ],
    }),
    offsetM: 250,
    altAmslM: 380,
    abeamS: 100,
  };
}

/**
 * Eastbound overflight of the origin at 28 m/s with 4 s logging: fixes fall 56 m either
 * side of the origin, so the true closest approach (0 m, t=110 s) lies mid-segment.
 */
export function betweenFixesOverflight(): Scenario & { closestS: number; nearestFixM: number } {
  return {
    ...scenario({
      ...base,
      intervalS: 4,
      keyframes: [
        [0, -3080, 0, 280],
        [224, 3192, 0, 280],
      ],
    }),
    closestS: 110,
    nearestFixM: 56,
  };
}

/** Never within 5 km of the origin. */
export function distantTrace(): Scenario {
  return scenario({
    ...base,
    keyframes: [
      [0, 8000, -3000, 380],
      [200, 8000, 3000, 380],
    ],
  });
}

/** Stationary on the grid at the origin for 10 minutes, with GPS jitter. */
export function parkedOnGrid(): Scenario {
  return scenario({
    ...base,
    jitterM: 1,
    keyframes: [
      [0, 0, 0, E],
      [600, 0, 0, E],
    ],
  });
}

/**
 * Keyframes (heights AGL added to the field elevation): parked, ground roll north,
 * climb-out, left-hand circuit, final approach from the south, landing roll, parked.
 */
export const CIRCUIT_KEYFRAMES: readonly Keyframe[] = (
  [
    [0, 0, 0, 0],
    [60, 0, 0, 0],
    [75, 0, 250, 0],
    [105, 0, 1000, 150],
    [165, 0, 2500, 400],
    [215, -1500, 2500, 400],
    [348, -1500, -1500, 300],
    [398, 0, -1500, 200],
    [448, 0, -100, 5],
    [468, 0, 150, 0],
    [528, 0, 150, 0],
  ] as const
).map(([t, e, n, agl]) => [t, e, n, E + agl] as const);

export interface CircuitOptions {
  pressureBiasM?: number;
  gnssOffsetM?: number;
  gnssZero?: boolean;
}

/** A complete local flight from and back to the field. */
export function circuit(opts: CircuitOptions = {}): Scenario {
  return scenario({ ...base, jitterM: 0.5, keyframes: CIRCUIT_KEYFRAMES, ...opts });
}

/**
 * Winch launch: 30 s on the ground, then a steep climb to 300 m AGL while still within
 * 250 m of the field, then away without returning. Most on-field fixes are climbing.
 */
export function winchLaunchAway(opts: CircuitOptions = {}): Scenario {
  return scenario({
    ...base,
    keyframes: [
      [0, 0, 0, E],
      [30, 0, 0, E],
      [70, 0, 250, E + 300],
      [130, 0, 2000, E + 400],
    ],
    ...opts,
  });
}

/** Passes over the field at 400 m AGL without ever being on the ground there. */
export function fieldOverflight(opts: CircuitOptions = {}): Scenario {
  return scenario({
    ...base,
    keyframes: [
      [0, -3000, 0, E + 400],
      [200, 3000, 0, E + 400],
    ],
    ...opts,
  });
}

/** Starts at 23:58:00 UTC and ends at 00:05:00 the next day. */
export function midnightCrossing(): Scenario {
  return scenario({
    ...base,
    startUtcS: 23 * 3600 + 58 * 60,
    keyframes: [
      [0, -3000, 0, 500],
      [420, 3000, 0, 500],
    ],
  });
}
