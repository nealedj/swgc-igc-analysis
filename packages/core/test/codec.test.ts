import { describe, expect, it } from 'vitest';
import {
  BYTES_PER_FIX,
  decodeBundle,
  decodeTrace,
  encodeBundle,
  encodeTrace,
  FLAG_TIME_CLAMPED,
  HEADER_BYTES,
  TraceFormatError,
  type TraceInput,
} from '../src/lod/codec.ts';
import { douglasPeucker, LOD_TOLERANCES_M } from '../src/geo/simplify.ts';
import { toEnuTrack } from '../src/geo/segment.ts';
import { calibrateGroundDatum } from '../src/altitude/calibrate.ts';
import { deriveAltitudes } from '../src/altitude/derive.ts';
import { geoidSeparationM } from '../src/altitude/geoid.ts';
import { fixEpochSeconds, parseIgc } from '../src/igc/parse.ts';
import { circuit, FIXTURE_REF } from '../src/fixtures/synthetic.ts';
import { enu } from './helpers.ts';

function circuitInput(): TraceInput {
  const p = parseIgc(
    circuit({ gnssOffsetM: geoidSeparationM(FIXTURE_REF.lat, FIXTURE_REF.lon), pressureBiasM: 140 })
      .igc,
  );
  const d = deriveAltitudes(p.fixes, calibrateGroundDatum(p.fixes, FIXTURE_REF), {
    gnssDatum: 'ellipsoid',
  });
  return {
    tEpochS: fixEpochSeconds(p.date!, p.fixes.tUtcS),
    lat: p.fixes.lat,
    lon: p.fixes.lon,
    altAmslM: d.altAmslM,
    altAglFieldM: d.altAglFieldM,
  };
}

describe('trace codec', () => {
  it('round-trips within quantisation', () => {
    const input = circuitInput();
    const bytes = encodeTrace(input);
    expect(bytes.byteLength).toBe(HEADER_BYTES + BYTES_PER_FIX * input.lat.length);

    const out = decodeTrace(bytes);
    expect(out.fixCount).toBe(input.lat.length);
    expect(out.firstUtc).toBe(input.tEpochS[0]);
    for (let i = 0; i < out.fixCount; i++) {
      expect(Math.abs(out.lat[i]! - input.lat[i]!)).toBeLessThanOrEqual(0.5e-7 + 1e-12);
      expect(Math.abs(out.lon[i]! - input.lon[i]!)).toBeLessThanOrEqual(0.5e-7 + 1e-12);
      expect(Math.abs(out.altAmslM[i]! - input.altAmslM[i]!)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(out.altAglFieldM[i]! - input.altAglFieldM[i]!)).toBeLessThanOrEqual(0.5);
      expect(out.tEpochS[i]).toBe(input.tEpochS[i]);
    }
    expect(out.bbox.minLat).toBeLessThanOrEqual(Math.min(...out.lat));
    expect(out.bbox.maxLon).toBeGreaterThanOrEqual(Math.max(...out.lon));
  });

  it('encodes a Douglas–Peucker subset with exact times', () => {
    const input = circuitInput();
    const p = parseIgc(circuit().igc);
    const track = toEnuTrack(p.fixes, enu, input.altAmslM);
    const kept = douglasPeucker(track.e, track.n, track.altM, LOD_TOLERANCES_M[2]);
    const out = decodeTrace(encodeTrace(input, kept));
    expect(out.fixCount).toBe(kept.length);
    kept.forEach((idx, k) => expect(out.tEpochS[k]).toBe(input.tEpochS[idx]));
  });

  it('does not accumulate rounding in time deltas', () => {
    const t = Float64Array.from({ length: 1000 }, (_, i) => 1_780_000_000 + i * 1.4);
    const zeros = new Float64Array(1000);
    const out = decodeTrace(
      encodeTrace({ tEpochS: t, lat: zeros, lon: zeros, altAmslM: zeros, altAglFieldM: zeros }),
    );
    expect(Math.abs(out.tEpochS[999]! - t[999]!)).toBeLessThanOrEqual(0.5);
  });

  it('preserves unavailable heights as NaN', () => {
    const input = { ...circuitInput(), altAglFieldM: new Float64Array(529).fill(NaN) };
    const out = decodeTrace(encodeTrace(input));
    expect(out.altAglFieldM.every(Number.isNaN)).toBe(true);
    expect(out.altAmslM.some(Number.isNaN)).toBe(false);
  });

  it('clamps and flags time gaps over 65,535 s', () => {
    const z = [0, 0];
    const out = decodeTrace(
      encodeTrace({ tEpochS: [0, 100_000], lat: z, lon: z, altAmslM: z, altAglFieldM: z }),
    );
    expect(out.flags & FLAG_TIME_CLAMPED).toBe(FLAG_TIME_CLAMPED);
  });

  it('rejects bad magic, version and length', () => {
    const good = encodeTrace(circuitInput());
    const badMagic = good.slice();
    badMagic[0] = 0x58;
    expect(() => decodeTrace(badMagic)).toThrow(TraceFormatError);
    const badVersion = good.slice();
    badVersion[4] = 9;
    expect(() => decodeTrace(badVersion)).toThrow(/version/);
    expect(() => decodeTrace(good.subarray(0, good.byteLength - 1))).toThrow(/Length/);
    expect(() => decodeTrace(new Uint8Array(10))).toThrow(TraceFormatError);
  });
});

describe('trace bundle', () => {
  it('round-trips several traces with gaps, from a misaligned buffer', () => {
    const input = circuitInput();
    const a = encodeTrace(input, [0, 100, 200]);
    const b = encodeTrace(input, [5, 6, 7, 8, 9]);
    const bundle = encodeBundle([a, null, b]);
    expect(bundle.byteLength % 4).toBe(0);

    const shifted = new Uint8Array(bundle.byteLength + 1);
    shifted.set(bundle, 1);
    const out = decodeBundle(shifted.subarray(1));
    expect(out).toHaveLength(3);
    expect(out[0]!.fixCount).toBe(3);
    expect(out[1]).toBeNull();
    expect(out[2]!.fixCount).toBe(5);
    expect(out[2]!.tEpochS[0]).toBe(input.tEpochS[5]);
  });

  it('rejects a truncated bundle', () => {
    const bundle = encodeBundle([encodeTrace(circuitInput(), [0, 1])]);
    expect(() => decodeBundle(bundle.subarray(0, bundle.byteLength - 8))).toThrow(/truncated/);
  });
});
