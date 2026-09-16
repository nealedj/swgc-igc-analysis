import type { DecodedTrace } from '@swgc/core';
import type { LatLon } from './url.ts';

/**
 * One flight's geometry ready for deck.gl: `[Δlon, Δlat]` pairs relative to the airfield in a
 * Float32Array, drawn with `COORDINATE_SYSTEM.LNGLAT_OFFSETS`. Offsets of a fraction of a
 * degree keep float32 precise to millimetres, and the map projection stays exact.
 */
export interface PackedPath {
  uuid: string;
  path: Float32Array;
  /**
   * `[Δlon, Δlat, metres amsl]` triples for the 3D view, with gaps in the altitude record
   * interpolated; null when no fix has an altitude.
   */
  xyz: Float32Array | null;
  /** Metres above the field datum per fix, gaps interpolated; null when uncalibrated. */
  agl: Float32Array | null;
  /** Epoch seconds per fix. */
  t: Float64Array;
  /** [west, south, east, north] in degrees. */
  bbox: [number, number, number, number];
}

/**
 * `values` with NaN gaps filled: linearly between the valid values either side, and with the
 * nearest valid value at either end. Null when nothing is valid.
 */
export function fillGaps(values: ArrayLike<number>): Float32Array | null {
  const n = values.length;
  const out = new Float32Array(n);
  let prev = -1;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (Number.isNaN(v)) continue;
    out[i] = v;
    const from = prev < 0 ? 0 : prev + 1;
    for (let j = from; j < i; j++) {
      out[j] = prev < 0 ? v : values[prev]! + ((v - values[prev]!) * (j - prev)) / (i - prev);
    }
    prev = i;
  }
  if (prev < 0) return null;
  for (let j = prev + 1; j < n; j++) out[j] = values[prev]!;
  return out;
}

export function packTrace(uuid: string, t: DecodedTrace, origin: LatLon): PackedPath {
  const path = new Float32Array(t.fixCount * 2);
  const alt = fillGaps(t.altAmslM.subarray(0, t.fixCount));
  const xyz = alt && new Float32Array(t.fixCount * 3);
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (let i = 0; i < t.fixCount; i++) {
    const lon = t.lon[i]!;
    const lat = t.lat[i]!;
    path[2 * i] = lon - origin.lon;
    path[2 * i + 1] = lat - origin.lat;
    if (xyz && alt) {
      xyz[3 * i] = path[2 * i]!;
      xyz[3 * i + 1] = path[2 * i + 1]!;
      xyz[3 * i + 2] = alt[i]!;
    }
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return {
    uuid,
    path,
    xyz,
    agl: fillGaps(t.altAglFieldM.subarray(0, t.fixCount)),
    t: Float64Array.from(t.tEpochS.subarray(0, t.fixCount)),
    bbox: [west, south, east, north],
  };
}

export function unionBbox(
  boxes: ReadonlyArray<readonly [number, number, number, number]>,
): [number, number, number, number] | null {
  if (!boxes.length) return null;
  return boxes.reduce<[number, number, number, number]>(
    (a, b) => [
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[2], b[2]),
      Math.max(a[3], b[3]),
    ],
    [Infinity, Infinity, -Infinity, -Infinity],
  );
}
