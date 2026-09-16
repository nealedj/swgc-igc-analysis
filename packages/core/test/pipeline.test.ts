import { describe, expect, it } from 'vitest';
import {
  airborneMask,
  calibrateGroundDatum,
  decodeTrace,
  deriveAltitudes,
  douglasPeucker,
  encodeTrace,
  fixEpochSeconds,
  geoidSeparationM,
  isIgc,
  LOD_TOLERANCES_M,
  makeEnu,
  parseIgc,
  synthetic,
  toEnuTrack,
} from '../src/index.ts';

describe('end to end through the public API', () => {
  it('raw bytes → parse → calibrate → derive → LODs → decode', () => {
    const { FIXTURE_REF, FIXTURE_FIELD_ELEVATION_M } = synthetic;
    const n = geoidSeparationM(FIXTURE_REF.lat, FIXTURE_REF.lon);
    const bytes = new TextEncoder().encode(
      synthetic.circuit({ pressureBiasM: -120, gnssOffsetM: n }).igc,
    );
    expect(isIgc(bytes)).toBe(true);

    const parsed = parseIgc(bytes);
    expect(parsed.warnings).toEqual([]);

    const calib = calibrateGroundDatum(parsed.fixes, FIXTURE_REF);
    const alts = deriveAltitudes(parsed.fixes, calib, { gnssDatum: 'ellipsoid' });
    expect(calib.method).toBe('field-p10');
    expect(alts.amslMethod).toBe('gnss-egm96');
    expect(Math.abs(alts.impliedFieldAmslM! - FIXTURE_FIELD_ELEVATION_M)).toBeLessThan(2);

    const enu = makeEnu(FIXTURE_REF);
    const track = toEnuTrack(parsed.fixes, enu, alts.altAmslM);
    const airborne = airborneMask(track, alts.altAglFieldM, [0, 0]);
    expect(airborne.method).toBe('height-and-position');

    const input = {
      tEpochS: fixEpochSeconds(parsed.date!, parsed.fixes.tUtcS),
      lat: parsed.fixes.lat,
      lon: parsed.fixes.lon,
      altAmslM: alts.altAmslM,
      altAglFieldM: alts.altAglFieldM,
    };
    const lods = LOD_TOLERANCES_M.map((tol) =>
      decodeTrace(encodeTrace(input, douglasPeucker(track.e, track.n, track.altM, tol))),
    );

    const summary = lods.map((l) => l.fixCount);
    for (let k = 1; k < summary.length; k++)
      expect(summary[k]!).toBeLessThanOrEqual(summary[k - 1]!);
    for (const lod of lods) {
      // Take-off and landing survive at every level, and heights keep their datums.
      expect(lod.firstUtc).toBe(input.tEpochS[0]);
      expect(lod.tEpochS[lod.fixCount - 1]).toBe(input.tEpochS[input.tEpochS.length - 1]);
      const maxAgl = Math.max(...lod.altAglFieldM);
      expect(Math.abs(maxAgl - 400)).toBeLessThan(2);
      expect(Math.abs(Math.max(...lod.altAmslM) - (FIXTURE_FIELD_ELEVATION_M + 400))).toBeLessThan(
        2,
      );
    }
  });
});
