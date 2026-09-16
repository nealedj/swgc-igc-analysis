import type { En } from './enu.ts';
import type { EnuTrack } from './segment.ts';

/**
 * Defaults for the definition of "airborne". Shared by tests, sync and UI so the rule
 * is stated once. Every proximity query must use a position-plus-height definition:
 * at Usk the grid is within a few hundred metres of points of interest.
 */
export const AIRBORNE_DEFAULTS = {
  /**
   * Minimum height above the field datum for a fix near the field to count as airborne.
   * Low enough to keep the bottom of final approach, which is what proximity queries near the
   * field are for. On the 2026 season, in-window fixes within 1 km moving slower than 18 m/s
   * (ground rolls) lie between −10 and +10 m; of the ~3,300 fixes between 10 and 30 m, 97 %
   * move at approach speed. The old 30 m threshold discarded all of them.
   */
  minAglM: 10,
  /**
   * Fixes farther than this from the field reference count as airborne regardless of height.
   * Must cover the whole airfield: on the 2026 season a 300 m radius around club.json's
   * reference marked 4,171 on-ground fixes in 1,338 flights as airborne (take-off and landing
   * rolls beyond 300 m); 1,000 m leaves 16 fixes in 4 flights.
   */
  fieldRadiusM: 1000,
  /** Groundspeed that marks the aircraft as moving under its own momentum. */
  minGroundSpeedMs: 10,
  /** The flight window starts/ends with a run above `minGroundSpeedMs` lasting at least this long. */
  sustainS: 10,
} as const;

export interface AirborneOptions {
  minAglM?: number;
  fieldRadiusM?: number;
  minGroundSpeedMs?: number;
  sustainS?: number;
}

export interface AirborneResult {
  /** 1 where the fix is airborne. */
  mask: Uint8Array;
  /**
   * `height-and-position` when field-datum heights were available; `groundspeed-only`
   * when not (uncalibrated flight) — weaker, and must be surfaced as such.
   */
  method: 'height-and-position' | 'groundspeed-only';
  /** First and last fix of the take-off→landing window, or -1 when no flight was detected. */
  windowStart: number;
  windowEnd: number;
}

/**
 * A fix is airborne iff it lies inside the take-off→landing window (sustained groundspeed)
 * AND (its height above the field datum ≥ `minAglM` OR it is outside `fieldRadiusM`).
 *
 * `altAglFieldM` may be null or contain NaN for uncalibrated flights; those fall back to the
 * window alone and report `groundspeed-only`.
 */
export function airborneMask(
  track: Pick<EnuTrack, 'length' | 'e' | 'n' | 'tUtcS'>,
  altAglFieldM: ArrayLike<number> | null,
  field: En,
  opts: AirborneOptions = {},
): AirborneResult {
  const { minAglM, fieldRadiusM, minGroundSpeedMs, sustainS } = { ...AIRBORNE_DEFAULTS, ...opts };
  const n = track.length;
  const mask = new Uint8Array(n);
  const [windowStart, windowEnd] = flightWindow(track, minGroundSpeedMs, sustainS);

  const calibrated =
    altAglFieldM !== null && Array.from(altAglFieldM).some((v) => !Number.isNaN(v));
  const method = calibrated ? 'height-and-position' : 'groundspeed-only';
  if (windowStart < 0) return { mask, method, windowStart, windowEnd };

  for (let i = windowStart; i <= windowEnd; i++) {
    if (!calibrated) {
      mask[i] = 1;
      continue;
    }
    const agl = altAglFieldM[i]!;
    const outside = Math.hypot(track.e[i]! - field[0], track.n[i]! - field[1]) > fieldRadiusM;
    mask[i] = outside || agl >= minAglM ? 1 : 0;
  }
  return { mask, method, windowStart, windowEnd };
}

/**
 * Take-off→landing window as fix indices: start of the first and end of the last run of
 * segments faster than `minSpeed` lasting ≥ `sustainS`. [-1, -1] when no flight is detected.
 */
export function flightWindow(
  track: Pick<EnuTrack, 'length' | 'e' | 'n' | 'tUtcS'>,
  minSpeed: number,
  sustainS: number,
): [number, number] {
  let start = -1;
  let end = -1;
  let runStart = -1;
  let runDur = 0;

  const closeRun = (endIdx: number): void => {
    if (runStart >= 0 && runDur >= sustainS) {
      if (start < 0) start = runStart;
      end = endIdx;
    }
    runStart = -1;
    runDur = 0;
  };

  for (let i = 0; i + 1 < track.length; i++) {
    const dt = track.tUtcS[i + 1]! - track.tUtcS[i]!;
    const d = Math.hypot(track.e[i + 1]! - track.e[i]!, track.n[i + 1]! - track.n[i]!);
    if (dt > 0 && d / dt > minSpeed) {
      if (runStart < 0) runStart = i;
      runDur += dt;
    } else {
      closeRun(i);
    }
  }
  closeRun(track.length - 1);
  return [start, end];
}

/**
 * Fix mask for flight-path geometry: a fix counts when it or a neighbour is airborne, so a segment
 * (both ends set) qualifies when either endpoint is airborne. That keeps the final descent to
 * touchdown and the first climb after lift-off — on simplified or sparsely logged traces often one
 * long segment from 200 m to the ground — while rolls and parked fixes, with no airborne
 * neighbour, stay out. For corridor and gate geometry; point proximity keeps the strict mask.
 */
export function flightPathMask(airborne: Uint8Array): Uint8Array {
  const out = new Uint8Array(airborne.length);
  for (let i = 0; i < airborne.length; i++) {
    out[i] = airborne[i] || airborne[i - 1] || airborne[i + 1] ? 1 : 0;
  }
  return out;
}
