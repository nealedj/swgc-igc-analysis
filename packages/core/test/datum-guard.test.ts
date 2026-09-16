import { describe, expect, it } from 'vitest';
import {
  calibrateGroundDatum,
  checkGroundDatum,
  DATUM_TOLERANCE_M,
  geoidSeparationM,
  parseIgc,
  synthetic,
} from '../src/index.ts';
import type { Keyframe } from '../src/fixtures/synthetic.ts';

const { FIXTURE_REF, FIXTURE_DATE, FIXTURE_FIELD_ELEVATION_M: E } = synthetic;
const N = geoidSeparationM(FIXTURE_REF.lat, FIXTURE_REF.lon);

/**
 * Thermalling over the field, logged every 30 s: each circle takes exactly 30 s, so every
 * fix lands on the same spot and looks stationary — the pattern behind the 556 m datum.
 */
function sparseThermalOverField() {
  const keyframes: Keyframe[] = [];
  for (let k = 0; k <= 12; k++) {
    const alt = E + 500 + 15 * k;
    keyframes.push(
      [30 * k, 0, 0, alt],
      [30 * k + 10, 150, 0, alt + 5],
      [30 * k + 20, 150, 150, alt + 10],
    );
  }
  return parseIgc(
    synthetic.generateIgc({
      ref: FIXTURE_REF,
      date: FIXTURE_DATE,
      startUtcS: 12 * 3600,
      intervalS: 30,
      keyframes,
      gnssOffsetM: 0,
    }),
  ).fixes;
}

describe('checkGroundDatum', () => {
  it('rejects a datum measured on airborne fixes that only looked stationary', () => {
    const measured = calibrateGroundDatum(sparseThermalOverField(), FIXTURE_REF);
    expect(measured.method).toBe('field-p10');

    const checked = checkGroundDatum(measured, {
      gnssDatum: 'geoid',
      fieldElevationM: E,
      geoidSepM: N,
    });
    expect(checked).toMatchObject({ method: 'none', reason: 'implausible-datum', channel: 'gnss' });
    expect(checked.method === 'none' && checked.rejectedDatumM).toBeGreaterThan(E + 500);
  });

  it('keeps a datum measured on the ground, in either GNSS datum', () => {
    const geoid = calibrateGroundDatum(
      parseIgc(synthetic.circuit({ gnssOffsetM: 0 }).igc).fixes,
      FIXTURE_REF,
    );
    expect(checkGroundDatum(geoid, { gnssDatum: 'geoid', fieldElevationM: E, geoidSepM: N })).toBe(
      geoid,
    );

    const ellipsoid = calibrateGroundDatum(
      parseIgc(synthetic.circuit({ gnssOffsetM: N }).igc).fixes,
      FIXTURE_REF,
    );
    expect(
      checkGroundDatum(ellipsoid, { gnssDatum: 'ellipsoid', fieldElevationM: E, geoidSepM: N }),
    ).toBe(ellipsoid);
    // Read in the wrong datum, the same trace is ~N out: caught, because the tolerance is < N/2.
    expect(DATUM_TOLERANCE_M).toBeLessThan(N / 2);
    expect(
      checkGroundDatum(ellipsoid, { gnssDatum: 'geoid', fieldElevationM: E, geoidSepM: N }).method,
    ).toBe('none');
  });

  it('cannot check without a field elevation, a GNSS datum, or a calibration', () => {
    const bad = calibrateGroundDatum(sparseThermalOverField(), FIXTURE_REF);
    expect(checkGroundDatum(bad, { gnssDatum: 'geoid', geoidSepM: N })).toBe(bad);

    const pressure = calibrateGroundDatum(
      parseIgc(synthetic.circuit({ pressureBiasM: 400, gnssZero: true }).igc).fixes,
      FIXTURE_REF,
    );
    expect(pressure).toMatchObject({ method: 'field-p10', channel: 'pressure' });
    expect(
      checkGroundDatum(pressure, { gnssDatum: 'geoid', fieldElevationM: E, geoidSepM: N }),
    ).toBe(pressure);

    const none = calibrateGroundDatum(parseIgc(synthetic.offsetLine().igc).fixes, FIXTURE_REF);
    expect(checkGroundDatum(none, { gnssDatum: 'geoid', fieldElevationM: E, geoidSepM: N })).toBe(
      none,
    );
  });
});
