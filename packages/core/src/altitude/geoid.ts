import { GEOID_GRID } from './geoid-grid.ts';

/**
 * EGM96 geoid separation N in metres (geoid above the WGS84 ellipsoid), by bilinear
 * interpolation of the NGA 15′ grid. AMSL ≈ ellipsoidal height − N.
 *
 * Covers the British Isles only (see `GEOID_GRID` bounds); returns NaN outside it rather
 * than guessing. In South Wales N is about +51 m, so raw GNSS overreads AMSL by ~165 ft.
 */
export function geoidSeparationM(lat: number, lon: number): number {
  const { latMin, lonMin, stepDeg, rows, cols, cm } = GEOID_GRID;
  const y = (lat - latMin) / stepDeg;
  const x = (lon - lonMin) / stepDeg;
  if (!(y >= 0 && x >= 0 && y <= rows - 1 && x <= cols - 1)) return NaN;

  const r0 = Math.min(Math.floor(y), rows - 2);
  const c0 = Math.min(Math.floor(x), cols - 2);
  const fy = y - r0;
  const fx = x - c0;
  const v = (r: number, c: number): number => cm[r * cols + c]!;

  const south = v(r0, c0) * (1 - fx) + v(r0, c0 + 1) * fx;
  const north = v(r0 + 1, c0) * (1 - fx) + v(r0 + 1, c0 + 1) * fx;
  return (south * (1 - fy) + north * fy) / 100;
}
