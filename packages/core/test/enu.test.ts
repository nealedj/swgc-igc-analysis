import { describe, expect, it } from 'vitest';
import { geodeticToEcef, haversineM, makeEnu } from '../src/geo/enu.ts';
import { FIXTURE_REF } from '../src/fixtures/synthetic.ts';

describe('makeEnu', () => {
  const enu = makeEnu(FIXTURE_REF);

  it('maps the reference to the origin', () => {
    const [e, n] = enu.toEnu(FIXTURE_REF.lat, FIXTURE_REF.lon);
    expect(Math.abs(e)).toBeLessThan(1e-6);
    expect(Math.abs(n)).toBeLessThan(1e-6);
  });

  it.each([
    [0, 0],
    [1000, 0],
    [0, -1000],
    [-12_000, 7_500],
    [30_000, 30_000],
  ])('round-trips (%d, %d) to under a millimetre', (e, n) => {
    const { lat, lon } = enu.fromEnu(e, n);
    const [e2, n2] = enu.toEnu(lat, lon);
    expect(Math.abs(e2 - e)).toBeLessThan(1e-3);
    expect(Math.abs(n2 - n)).toBeLessThan(1e-3);
  });

  it('matches true ellipsoidal distance within 1e-4 out to 20 km', () => {
    // The straight-line ECEF chord between two ellipsoid points differs from the geodesic
    // by under a centimetre at 20 km, so it is an exact reference here.
    const [x0, y0, z0] = geodeticToEcef(FIXTURE_REF.lat, FIXTURE_REF.lon, 0);
    for (const [e, n] of [
      [1000, 0],
      [0, 1000],
      [-700, 700],
      [14_142, 14_142],
    ] as const) {
      const p = enu.fromEnu(e, n);
      const [x, y, z] = geodeticToEcef(p.lat, p.lon, 0);
      const chord = Math.hypot(x - x0, y - y0, z - z0);
      expect(Math.abs(Math.hypot(e, n) - chord) / chord).toBeLessThan(1e-4);
      // Sanity: a spherical approximation is within half a percent.
      expect(Math.abs(haversineM(FIXTURE_REF, p) - chord) / chord).toBeLessThan(5e-3);
    }
  });

  it('points north and east', () => {
    const north = enu.fromEnu(0, 1000);
    const east = enu.fromEnu(1000, 0);
    expect(north.lat).toBeGreaterThan(FIXTURE_REF.lat);
    expect(north.lon).toBeCloseTo(FIXTURE_REF.lon, 9);
    expect(east.lon).toBeGreaterThan(FIXTURE_REF.lon);
  });
});
