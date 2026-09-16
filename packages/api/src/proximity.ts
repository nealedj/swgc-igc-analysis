import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  AIRBORNE_DEFAULTS,
  airborneMask,
  closestAirborneApproach,
  decodeTrace,
  flightPathMask,
  LOD_TOLERANCES_M,
  makeEnu,
  type LatLon,
} from '@swgc/core';
import { derivedTracePath } from '@swgc/db';
import { round1 } from './query.ts';

/**
 * Proximity runs on LOD 0: Douglas–Peucker at 5 m keeps every fix within 5 m (3D) of the
 * logged path, which is inside GNSS error and far cheaper than re-parsing IGC files.
 */
export const PROXIMITY_LOD = 0;

export type HeightDatum = 'amsl' | 'field';

export interface CachedTrack {
  derivedAt: string;
  e: Float64Array;
  n: Float64Array;
  tEpochS: Float64Array;
  altAmslM: Float64Array;
  altAglFieldM: Float64Array;
  calibrated: boolean;
  /** Filled in on first use by `flightPathOf`. */
  flightPath?: Uint8Array | undefined;
}

/**
 * The track's flight-path mask for corridor and gate geometry (see `flightPathMask`): airborne
 * about the field reference, plus the segments into touchdown and out of lift-off. Computed once.
 */
export function flightPathOf(tr: CachedTrack): Uint8Array {
  tr.flightPath ??= flightPathMask(
    airborneMask(
      { length: tr.e.length, e: tr.e, n: tr.n, tUtcS: tr.tEpochS },
      tr.calibrated ? tr.altAglFieldM : null,
      [0, 0],
    ).mask,
  );
  return tr.flightPath;
}

/**
 * Decoded LOD-0 tracks in field-centred ENU, keyed by flight and invalidated when the sync
 * re-derives a trace or the field reference changes. A season is ~25 MB decoded.
 */
export class TrackCache {
  readonly #derivedDir: string;
  readonly #maxEntries: number;
  readonly #entries = new Map<string, CachedTrack>();
  #frame = '';

  constructor(derivedDir: string, maxEntries = 5000) {
    this.#derivedDir = derivedDir;
    this.#maxEntries = maxEntries;
  }

  get(uuid: string, derivedAt: string, field: LatLon): CachedTrack {
    const frame = `${field.lat},${field.lon}`;
    if (frame !== this.#frame) {
      this.#entries.clear();
      this.#frame = frame;
    }
    const hit = this.#entries.get(uuid);
    if (hit && hit.derivedAt === derivedAt) {
      this.#entries.delete(uuid);
      this.#entries.set(uuid, hit);
      return hit;
    }

    const bytes = gunzipSync(readFileSync(derivedTracePath(this.#derivedDir, uuid, PROXIMITY_LOD)));
    const t = decodeTrace(bytes);
    const enu = makeEnu(field);
    const e = new Float64Array(t.fixCount);
    const n = new Float64Array(t.fixCount);
    let calibrated = false;
    for (let i = 0; i < t.fixCount; i++) {
      [e[i], n[i]] = enu.toEnu(t.lat[i]!, t.lon[i]!);
      calibrated ||= !Number.isNaN(t.altAglFieldM[i]!);
    }
    const entry: CachedTrack = {
      derivedAt,
      e,
      n,
      tEpochS: t.tEpochS,
      altAmslM: Float64Array.from(t.altAmslM),
      altAglFieldM: Float64Array.from(t.altAglFieldM),
      calibrated,
    };
    this.#entries.delete(uuid);
    this.#entries.set(uuid, entry);
    if (this.#entries.size > this.#maxEntries) {
      this.#entries.delete(this.#entries.keys().next().value!);
    }
    return entry;
  }
}

export interface ProximityQuery {
  point: LatLon;
  radiusM: number;
  /** In `datum`. */
  ceilingM: number | undefined;
  datum: HeightDatum;
  /** Uncalibrated flights can only use the groundspeed window, which counts take-off rolls. */
  includeUncalibrated: boolean;
}

export interface ApproachJson {
  distM: number;
  time: string;
  altAmslM: number | null;
  altAglFieldM: number | null;
  airborneMethod: 'height-and-position' | 'groundspeed-only';
}

export type ProximityOutcome =
  { kind: 'hit'; approach: ApproachJson } | { kind: 'miss' } | { kind: 'uncalibrated' };

export function evaluateProximity(
  cache: TrackCache,
  uuid: string,
  derivedAt: string,
  field: LatLon,
  q: ProximityQuery,
): ProximityOutcome {
  const tr = cache.get(uuid, derivedAt, field);
  if (!tr.calibrated && !q.includeUncalibrated) return { kind: 'uncalibrated' };
  const point = makeEnu(field).toEnu(q.point.lat, q.point.lon);
  const hit = closestAirborneApproach(
    {
      length: tr.e.length,
      e: tr.e,
      n: tr.n,
      tUtcS: tr.tEpochS,
      altM: q.datum === 'field' ? tr.altAglFieldM : tr.altAmslM,
    },
    tr.calibrated ? tr.altAglFieldM : null,
    [0, 0],
    point,
    { maxDistM: q.radiusM, ceilingM: q.ceilingM },
  );
  if (!hit) return { kind: 'miss' };
  const lerp = (a: Float64Array): number =>
    a[hit.index]! + (a[hit.index + 1]! - a[hit.index]!) * hit.frac;
  return {
    kind: 'hit',
    approach: {
      distM: round1(hit.distM)!,
      time: new Date(Math.round(hit.tUtcS * 1000)).toISOString(),
      altAmslM: round1(lerp(tr.altAmslM)),
      altAglFieldM: round1(hit.altAglFieldM),
      airborneMethod: hit.airborneMethod,
    },
  };
}

/** What a proximity result was computed with, returned alongside it. */
export function proximityDefinition() {
  return {
    lod: PROXIMITY_LOD,
    lodToleranceM: LOD_TOLERANCES_M[PROXIMITY_LOD]!,
    airborne: AIRBORNE_DEFAULTS,
  };
}
