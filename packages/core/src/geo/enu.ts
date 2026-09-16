import type { LatLon } from '../types.ts';

/** WGS84 ellipsoid. */
export const WGS84_A = 6_378_137;
export const WGS84_F = 1 / 298.257223563;
const E2 = WGS84_F * (2 - WGS84_F);
const DEG = Math.PI / 180;

/** Metres east/north of a reference point. */
export type En = readonly [e: number, n: number];

export interface Enu {
  readonly ref: LatLon;
  toEnu(lat: number, lon: number): [e: number, n: number];
  fromEnu(e: number, n: number): LatLon;
}

/**
 * Local east/north tangent-plane projection about `ref`, via ECEF on the WGS84 ellipsoid
 * (points taken at zero ellipsoidal height; the up component is discarded).
 *
 * Horizontal distances are orthographic projections onto the tangent plane, so the
 * scale error is 1 − cos(d/R): about 1 cm at 3 km and 1 m at 36 km. Ample for
 * small-area work around an airfield.
 */
export function makeEnu(ref: LatLon): Enu {
  const sinLat0 = Math.sin(ref.lat * DEG);
  const cosLat0 = Math.cos(ref.lat * DEG);
  const sinLon0 = Math.sin(ref.lon * DEG);
  const cosLon0 = Math.cos(ref.lon * DEG);
  const [x0, y0, z0] = geodeticToEcef(ref.lat, ref.lon, 0);

  const toEnu = (lat: number, lon: number): [number, number] => {
    const [x, y, z] = geodeticToEcef(lat, lon, 0);
    const dx = x - x0;
    const dy = y - y0;
    const dz = z - z0;
    const e = -sinLon0 * dx + cosLon0 * dy;
    const n = -sinLat0 * cosLon0 * dx - sinLat0 * sinLon0 * dy + cosLat0 * dz;
    return [e, n];
  };

  const fromEnu = (e: number, n: number): LatLon => {
    // Find the ellipsoid point whose tangent-plane projection is (e, n): the up
    // component is unknown, so iterate — converges to sub-millimetre in a few steps.
    let u = 0;
    let lat = ref.lat;
    let lon = ref.lon;
    for (let iter = 0; iter < 6; iter++) {
      const x = x0 - sinLon0 * e - sinLat0 * cosLon0 * n + cosLat0 * cosLon0 * u;
      const y = y0 + cosLon0 * e - sinLat0 * sinLon0 * n + cosLat0 * sinLon0 * u;
      const z = z0 + cosLat0 * n + sinLat0 * u;
      [lat, lon] = ecefToLatLon(x, y, z);
      const [xs, ys, zs] = geodeticToEcef(lat, lon, 0);
      u = cosLat0 * cosLon0 * (xs - x0) + cosLat0 * sinLon0 * (ys - y0) + sinLat0 * (zs - z0);
    }
    return { lat, lon };
  };

  return { ref, toEnu, fromEnu };
}

export function geodeticToEcef(lat: number, lon: number, h: number): [number, number, number] {
  const sinLat = Math.sin(lat * DEG);
  const cosLat = Math.cos(lat * DEG);
  const nu = WGS84_A / Math.sqrt(1 - E2 * sinLat * sinLat);
  return [
    (nu + h) * cosLat * Math.cos(lon * DEG),
    (nu + h) * cosLat * Math.sin(lon * DEG),
    (nu * (1 - E2) + h) * sinLat,
  ];
}

function ecefToLatLon(x: number, y: number, z: number): [number, number] {
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);
  let lat = Math.atan2(z, p * (1 - E2));
  for (let i = 0; i < 5; i++) {
    const sinLat = Math.sin(lat);
    const nu = WGS84_A / Math.sqrt(1 - E2 * sinLat * sinLat);
    const h = p / Math.cos(lat) - nu;
    lat = Math.atan2(z, p * (1 - (E2 * nu) / (nu + h)));
  }
  return [lat / DEG, lon / DEG];
}

/** Great-circle distance on a sphere of radius WGS84_A. For sanity checks, not analysis. */
export function haversineM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * WGS84_A * Math.asin(Math.min(1, Math.sqrt(s)));
}
