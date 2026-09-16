import { describe, expect, it } from 'vitest';
import egm96 from 'egm96-universal';
import { calibrateGroundDatum, gnssUsable } from '../src/altitude/calibrate.ts';
import { deriveAltitudes, inferGnssDatum, medianGeoidSeparationM } from '../src/altitude/derive.ts';
import { geoidSeparationM } from '../src/altitude/geoid.ts';
import { GEOID_GRID } from '../src/altitude/geoid-grid.ts';
import { parseIgc } from '../src/igc/parse.ts';
import { quantile } from '../src/stats/quantile.ts';
import {
  circuit,
  fieldOverflight,
  FIXTURE_FIELD_ELEVATION_M as FIELD_ELEV,
  FIXTURE_REF,
  generateIgc,
  winchLaunchAway,
} from '../src/fixtures/synthetic.ts';

const N_REF = geoidSeparationM(FIXTURE_REF.lat, FIXTURE_REF.lon);
const PRESSURE_BIAS_M = 140; // roughly a 996 hPa day read on the ISA datum

describe('quantile', () => {
  it('interpolates linearly between order statistics', () => {
    expect(quantile([10, 0, 20, 30], 0)).toBe(0);
    expect(quantile([10, 0, 20, 30], 1)).toBe(30);
    expect(quantile([10, 0, 20, 30], 0.5)).toBe(15);
    expect(quantile([0, 10], 0.1)).toBeCloseTo(1, 12);
  });
  it('ignores NaN and returns NaN for empty input', () => {
    expect(quantile([NaN, 4, NaN], 0.5)).toBe(4);
    expect(quantile([], 0.5)).toBeNaN();
  });
});

describe('geoidSeparationM (EGM96)', () => {
  // Published values from GeographicLib GeoidEval (EGM96), retrieved 2026-09-13.
  it.each([
    [51.7, -2.9, 51.1138],
    [51.5, -0.1, 45.9242],
    [55.95, -3.19, 52.7254],
    [50.0, -5.0, 52.9433],
  ])('matches GeographicLib at (%d, %d)', (lat, lon, expected) => {
    expect(Math.abs(geoidSeparationM(lat, lon) - expected)).toBeLessThan(0.3);
  });

  it('reproduces the full NGA grid lookup across the region', () => {
    let seed = 1;
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 500; k++) {
      const lat = GEOID_GRID.latMin + rand() * (GEOID_GRID.latMax - GEOID_GRID.latMin);
      const lon = GEOID_GRID.lonMin + rand() * (GEOID_GRID.lonMax - GEOID_GRID.lonMin);
      expect(Math.abs(geoidSeparationM(lat, lon) - egm96.meanSeaLevel(lat, lon))).toBeLessThan(
        0.01,
      );
    }
  });

  it('is continuous across grid cell boundaries', () => {
    const edge = 51.75;
    expect(
      Math.abs(geoidSeparationM(edge - 1e-9, -2.9) - geoidSeparationM(edge + 1e-9, -2.9)),
    ).toBeLessThan(1e-4);
  });

  it('returns NaN outside the embedded region instead of guessing', () => {
    expect(geoidSeparationM(40, -2.9)).toBeNaN();
    expect(geoidSeparationM(51.7, 10)).toBeNaN();
  });
});

describe('calibrateGroundDatum', () => {
  it('recovers a constant GNSS geoid offset from on-field fixes', () => {
    const p = parseIgc(circuit({ pressureBiasM: PRESSURE_BIAS_M, gnssOffsetM: N_REF }).igc);
    const c = calibrateGroundDatum(p.fixes, FIXTURE_REF);
    expect(c.method).toBe('field-p10');
    if (c.method !== 'field-p10') return;
    expect(c.channel).toBe('gnss');
    expect(Math.abs(c.datumM - (FIELD_ELEV + N_REF))).toBeLessThan(2);
  });

  it('recovers a constant pressure bias', () => {
    const p = parseIgc(circuit({ pressureBiasM: PRESSURE_BIAS_M, gnssOffsetM: N_REF }).igc);
    const c = calibrateGroundDatum(p.fixes, FIXTURE_REF, { channel: 'pressure' });
    expect(
      c.method === 'field-p10' && Math.abs(c.datumM - (FIELD_ELEV + PRESSURE_BIAS_M)),
    ).toBeLessThan(2);
  });

  it('falls back to pressure when the logger records no GNSS altitude', () => {
    const p = parseIgc(circuit({ pressureBiasM: PRESSURE_BIAS_M, gnssZero: true }).igc);
    expect(gnssUsable(p.fixes)).toBe(false);
    const c = calibrateGroundDatum(p.fixes, FIXTURE_REF);
    expect(c.channel).toBe('pressure');
    expect(
      c.method === 'field-p10' && Math.abs(c.datumM - (FIELD_ELEV + PRESSURE_BIAS_M)),
    ).toBeLessThan(2);
  });

  it('is not pulled up by a climb-out inside the radius', () => {
    const p = parseIgc(winchLaunchAway({ pressureBiasM: PRESSURE_BIAS_M }).igc);
    const c = calibrateGroundDatum(p.fixes, FIXTURE_REF, { channel: 'pressure' });
    expect(c.method).toBe('field-p10');
    expect(c.onFieldCount).toBeGreaterThanOrEqual(30);
    expect(
      c.method === 'field-p10' && Math.abs(c.datumM - (FIELD_ELEV + PRESSURE_BIAS_M)),
    ).toBeLessThan(2);
  });

  it('refuses to calibrate on an overflight of the field', () => {
    const p = parseIgc(fieldOverflight().igc);
    expect(calibrateGroundDatum(p.fixes, FIXTURE_REF)).toMatchObject({
      method: 'none',
      reason: 'too-few-on-field-fixes',
    });
  });

  it('refuses to calibrate with fewer than five on-field fixes', () => {
    const igc = generateIgc({
      ref: FIXTURE_REF,
      date: '2026-06-14',
      startUtcS: 43200,
      intervalS: 1,
      keyframes: [
        [0, 0, 0, FIELD_ELEV],
        [3, 0, 0, FIELD_ELEV],
      ],
    });
    expect(calibrateGroundDatum(parseIgc(igc).fixes, FIXTURE_REF)).toMatchObject({
      method: 'none',
      onFieldCount: 4,
    });
  });
});

describe('deriveAltitudes', () => {
  const maxOf = (a: Float64Array): number => a.reduce((m, v) => Math.max(m, v), -Infinity);

  it('gives height above field and EGM96 AMSL from an ellipsoid-referenced GNSS trace', () => {
    const p = parseIgc(circuit({ pressureBiasM: PRESSURE_BIAS_M, gnssOffsetM: N_REF }).igc);
    const d = deriveAltitudes(p.fixes, calibrateGroundDatum(p.fixes, FIXTURE_REF), {
      gnssDatum: 'ellipsoid',
    });
    expect(d.amslMethod).toBe('gnss-egm96');
    expect(Math.abs(maxOf(d.altAglFieldM) - 400)).toBeLessThan(2);
    expect(Math.abs(maxOf(d.altAmslM) - (FIELD_ELEV + 400))).toBeLessThan(2);
    expect(Math.abs(d.impliedFieldAmslM! - FIELD_ELEV)).toBeLessThan(2);
    expect(d.geoidSepM).toBeCloseTo(N_REF, 1);
  });

  it('uses geoid-referenced GNSS heights unchanged', () => {
    const p = parseIgc(circuit({ gnssOffsetM: 0 }).igc);
    const d = deriveAltitudes(p.fixes, calibrateGroundDatum(p.fixes, FIXTURE_REF), {
      gnssDatum: 'geoid',
    });
    expect(d.amslMethod).toBe('gnss-as-recorded');
    expect(Math.abs(maxOf(d.altAmslM) - (FIELD_ELEV + 400))).toBeLessThan(2);
    expect(Math.abs(d.impliedFieldAmslM! - FIELD_ELEV)).toBeLessThan(2);
    // Height above field does not depend on the GNSS datum at all.
    expect(Math.abs(maxOf(d.altAglFieldM) - 400)).toBeLessThan(2);
  });

  it('the wrong datum assumption moves every AMSL height by the geoid separation', () => {
    const p = parseIgc(circuit({ gnssOffsetM: 0 }).igc);
    const calib = calibrateGroundDatum(p.fixes, FIXTURE_REF);
    const right = deriveAltitudes(p.fixes, calib, { gnssDatum: 'geoid' });
    const wrong = deriveAltitudes(p.fixes, calib, { gnssDatum: 'ellipsoid' });
    expect(maxOf(right.altAmslM) - maxOf(wrong.altAmslM)).toBeCloseTo(N_REF, 0);
  });

  it('uses the configured field elevation for pressure-only traces', () => {
    const p = parseIgc(circuit({ pressureBiasM: PRESSURE_BIAS_M, gnssZero: true }).igc);
    const calib = calibrateGroundDatum(p.fixes, FIXTURE_REF);
    const d = deriveAltitudes(p.fixes, calib, {
      gnssDatum: 'ellipsoid',
      fieldElevationM: FIELD_ELEV,
    });
    expect(d.amslMethod).toBe('pressure-field-calibrated');
    expect(Math.abs(maxOf(d.altAmslM) - (FIELD_ELEV + 400))).toBeLessThan(2);
    expect(d.impliedFieldAmslM).toBeNull();

    const noElev = deriveAltitudes(p.fixes, calib, { gnssDatum: 'ellipsoid' });
    expect(noElev.amslMethod).toBe('none');
    expect(noElev.altAmslM.every(Number.isNaN)).toBe(true);
  });

  it('leaves height above field unavailable for uncalibrated flights', () => {
    const p = parseIgc(fieldOverflight({ gnssOffsetM: N_REF }).igc);
    const d = deriveAltitudes(p.fixes, calibrateGroundDatum(p.fixes, FIXTURE_REF), {
      gnssDatum: 'ellipsoid',
    });
    expect(d.altAglFieldM.every(Number.isNaN)).toBe(true);
    expect(d.amslMethod).toBe('gnss-egm96'); // AMSL does not depend on field calibration
  });
});

describe('inferGnssDatum', () => {
  const calibFor = (gnssOffsetM: number) => {
    const p = parseIgc(circuit({ gnssOffsetM }).igc);
    return { p, calib: calibrateGroundDatum(p.fixes, FIXTURE_REF) };
  };

  it('trusts an HFALG header over everything else', () => {
    const { calib } = calibFor(N_REF);
    const base = {
      calib,
      fieldElevationM: FIELD_ELEV,
      geoidSepM: N_REF,
      fallback: 'ellipsoid' as const,
    };
    expect(inferGnssDatum({ ...base, headerAlg: 'GEO' })).toEqual({
      datum: 'geoid',
      basis: 'header',
    });
    expect(inferGnssDatum({ ...base, headerAlg: ' ell ' })).toEqual({
      datum: 'ellipsoid',
      basis: 'header',
    });
  });

  it('recognises each datum from the ground altitude on a field of known elevation', () => {
    for (const [offset, datum] of [
      [0, 'geoid'],
      [N_REF, 'ellipsoid'],
    ] as const) {
      const { p, calib } = calibFor(offset);
      expect(
        inferGnssDatum({
          calib,
          fieldElevationM: FIELD_ELEV,
          geoidSepM: medianGeoidSeparationM(p.fixes),
          fallback: datum === 'geoid' ? 'ellipsoid' : 'geoid',
        }),
      ).toEqual({ datum, basis: 'field-elevation' });
    }
  });

  it('falls back, and says so, when the evidence is missing or ambiguous', () => {
    const { calib } = calibFor(N_REF);
    expect(inferGnssDatum({ calib, geoidSepM: N_REF, fallback: 'geoid' })).toEqual({
      datum: 'geoid',
      basis: 'fallback',
    });
    // Ground datum ~ halfway between the two hypotheses.
    expect(
      inferGnssDatum({
        calib,
        fieldElevationM: FIELD_ELEV + N_REF / 2,
        geoidSepM: N_REF,
        fallback: 'geoid',
      }),
    ).toMatchObject({ basis: 'fallback' });
    const uncalibrated = calibrateGroundDatum(parseIgc(fieldOverflight().igc).fixes, FIXTURE_REF);
    expect(
      inferGnssDatum({
        calib: uncalibrated,
        fieldElevationM: FIELD_ELEV,
        geoidSepM: N_REF,
        fallback: 'geoid',
      }),
    ).toMatchObject({ basis: 'fallback' });
  });
});
