import { gateCrossings, makeEnu, pickCrossing, type LatLon, type PassChoice } from '@swgc/core';
import { flightPathOf, type TrackCache } from './proximity.ts';
import { round1 } from './query.ts';

/** `ltr`: from the left of A→B to the right, facing from A towards B. */
export type GateDirection = 'any' | 'ltr' | 'rtl';

export interface GateSegment {
  a: LatLon;
  b: LatLon;
}

export interface GateQuery extends GateSegment {
  pass: PassChoice;
  direction: GateDirection;
}

export interface CrossingJson {
  /** Metres from the gate midpoint along A→B; positive towards B. */
  offsetM: number;
  time: string;
  altAmslM: number | null;
  altAglFieldM: number | null;
  direction: 'ltr' | 'rtl';
}

export type GateOutcome =
  { kind: 'hit'; crossing: CrossingJson } | { kind: 'miss' } | { kind: 'uncalibrated' };

/**
 * The crossing a flight contributes to a gate: airborne segments only, interpolated at the
 * crossing point. Calibrated flights only — "how low" needs a height above the field.
 */
export function evaluateGate(
  cache: TrackCache,
  uuid: string,
  derivedAt: string,
  field: LatLon,
  g: GateQuery,
): GateOutcome {
  const tr = cache.get(uuid, derivedAt, field);
  if (!tr.calibrated) return { kind: 'uncalibrated' };
  const enu = makeEnu(field);
  const crossings = gateCrossings(
    { length: tr.e.length, e: tr.e, n: tr.n, tUtcS: tr.tEpochS, altM: tr.altAglFieldM },
    enu.toEnu(g.a.lat, g.a.lon),
    enu.toEnu(g.b.lat, g.b.lon),
    flightPathOf(tr),
  );
  const c = pickCrossing(
    crossings,
    g.pass,
    g.direction === 'ltr' ? 1 : g.direction === 'rtl' ? -1 : 0,
  );
  if (!c) return { kind: 'miss' };
  const amsl = tr.altAmslM[c.index]! + (tr.altAmslM[c.index + 1]! - tr.altAmslM[c.index]!) * c.frac;
  return {
    kind: 'hit',
    crossing: {
      offsetM: round1(c.offsetFromMidM)!,
      time: new Date(Math.round(c.tUtcS * 1000)).toISOString(),
      altAmslM: round1(amsl),
      altAglFieldM: round1(c.altM),
      direction: c.direction === 1 ? 'ltr' : 'rtl',
    },
  };
}

/** Length and true bearing of A→B, in the field's tangent plane. */
export function segmentGeometry(
  s: GateSegment,
  field: LatLon,
): { lengthM: number; bearingDeg: number } {
  const enu = makeEnu(field);
  const [ae, an] = enu.toEnu(s.a.lat, s.a.lon);
  const [be, bn] = enu.toEnu(s.b.lat, s.b.lon);
  const deg = (Math.atan2(be - ae, bn - an) * 180) / Math.PI;
  return { lengthM: Math.hypot(be - ae, bn - an), bearingDeg: (deg + 360) % 360 };
}
