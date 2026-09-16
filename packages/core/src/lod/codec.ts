/**
 * Compact derived trace format (one file per flight per LOD, gzipped outside core).
 *
 * Little-endian throughout.
 *   header (36 bytes):
 *     0  char[4] magic "SWGT"
 *     4  u16     version = 1
 *     6  u16     flags (bit 0: a time gap was clamped to 65,535 s)
 *     8  u32     fixCount
 *    12  f64     firstUtc, epoch seconds
 *    20  i32×4   bbox minLat, minLon, maxLat, maxLon (deg × 1e7)
 *   arrays (fixCount each, contiguous, 4/2-byte aligned):
 *     Int32  lat (deg × 1e7) | Int32 lon (deg × 1e7)
 *     Int16  altAmslM | Int16 altAglFieldM   (−32768 = unavailable)
 *     Uint16 tDeltaS  (seconds since previous fix; 0 for the first)
 *
 * The brief's layout plus `altAglFieldM`: both datums travel with the geometry.
 */

export const TRACE_MAGIC = 'SWGT';
export const TRACE_VERSION = 1;
export const HEADER_BYTES = 36;
export const BYTES_PER_FIX = 14;
export const ALT_UNAVAILABLE = -32768;
export const FLAG_TIME_CLAMPED = 1;

const BUNDLE_MAGIC = 'SWGB';
const BUNDLE_VERSION = 1;
const E7 = 1e7;

export interface TraceInput {
  tEpochS: ArrayLike<number>;
  lat: ArrayLike<number>;
  lon: ArrayLike<number>;
  altAmslM: ArrayLike<number>;
  altAglFieldM: ArrayLike<number>;
}

export interface DecodedTrace {
  version: number;
  flags: number;
  fixCount: number;
  firstUtc: number;
  bbox: { minLat: number; minLon: number; maxLat: number; maxLon: number };
  lat: Float64Array;
  lon: Float64Array;
  /** NaN where unavailable. */
  altAmslM: Float32Array;
  altAglFieldM: Float32Array;
  tEpochS: Float64Array;
}

/** Encode a trace, optionally only the fixes at `indices` (e.g. a Douglas–Peucker result). */
export function encodeTrace(input: TraceInput, indices?: ArrayLike<number>): Uint8Array {
  const count = indices ? indices.length : input.lat.length;
  const at = (i: number): number => (indices ? indices[i]! : i);
  const buf = new ArrayBuffer(HEADER_BYTES + BYTES_PER_FIX * count);
  const dv = new DataView(buf);

  let flags = 0;
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  const latOff = HEADER_BYTES;
  const lonOff = latOff + 4 * count;
  const amslOff = lonOff + 4 * count;
  const aglOff = amslOff + 2 * count;
  const dtOff = aglOff + 2 * count;

  const firstUtc = count > 0 ? input.tEpochS[at(0)]! : 0;
  let reconstructed = firstUtc;
  for (let k = 0; k < count; k++) {
    const i = at(k);
    const lat = Math.round(input.lat[i]! * E7);
    const lon = Math.round(input.lon[i]! * E7);
    dv.setInt32(latOff + 4 * k, lat, true);
    dv.setInt32(lonOff + 4 * k, lon, true);
    dv.setInt16(amslOff + 2 * k, toInt16Alt(input.altAmslM[i]!), true);
    dv.setInt16(aglOff + 2 * k, toInt16Alt(input.altAglFieldM[i]!), true);

    // Delta against the reconstructed time so rounding never accumulates.
    let dt = k === 0 ? 0 : Math.round(input.tEpochS[i]! - reconstructed);
    if (dt < 0) dt = 0;
    if (dt > 0xffff) {
      dt = 0xffff;
      flags |= FLAG_TIME_CLAMPED;
    }
    reconstructed += dt;
    dv.setUint16(dtOff + 2 * k, dt, true);

    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
  }

  for (let c = 0; c < 4; c++) dv.setUint8(c, TRACE_MAGIC.charCodeAt(c));
  dv.setUint16(4, TRACE_VERSION, true);
  dv.setUint16(6, flags, true);
  dv.setUint32(8, count, true);
  dv.setFloat64(12, firstUtc, true);
  const bbox = count > 0 ? [minLat, minLon, maxLat, maxLon] : [0, 0, 0, 0];
  bbox.forEach((v, c) => dv.setInt32(20 + 4 * c, v, true));
  return new Uint8Array(buf);
}

export function decodeTrace(bytes: Uint8Array): DecodedTrace {
  if (bytes.byteLength < HEADER_BYTES) throw new TraceFormatError('Trace shorter than header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== TRACE_MAGIC) throw new TraceFormatError(`Bad magic ${JSON.stringify(magic)}`);
  const version = dv.getUint16(4, true);
  if (version !== TRACE_VERSION) throw new TraceFormatError(`Unsupported trace version ${version}`);
  const flags = dv.getUint16(6, true);
  const count = dv.getUint32(8, true);
  if (bytes.byteLength !== HEADER_BYTES + BYTES_PER_FIX * count) {
    throw new TraceFormatError(`Length ${bytes.byteLength} does not match fixCount ${count}`);
  }
  const firstUtc = dv.getFloat64(12, true);
  const bboxI = [0, 1, 2, 3].map((c) => dv.getInt32(20 + 4 * c, true) / E7);

  const lat = new Float64Array(count);
  const lon = new Float64Array(count);
  const altAmslM = new Float32Array(count);
  const altAglFieldM = new Float32Array(count);
  const tEpochS = new Float64Array(count);
  const latOff = HEADER_BYTES;
  const lonOff = latOff + 4 * count;
  const amslOff = lonOff + 4 * count;
  const aglOff = amslOff + 2 * count;
  const dtOff = aglOff + 2 * count;

  let t = firstUtc;
  for (let k = 0; k < count; k++) {
    lat[k] = dv.getInt32(latOff + 4 * k, true) / E7;
    lon[k] = dv.getInt32(lonOff + 4 * k, true) / E7;
    altAmslM[k] = fromInt16Alt(dv.getInt16(amslOff + 2 * k, true));
    altAglFieldM[k] = fromInt16Alt(dv.getInt16(aglOff + 2 * k, true));
    t += dv.getUint16(dtOff + 2 * k, true);
    tEpochS[k] = t;
  }

  return {
    version,
    flags,
    fixCount: count,
    firstUtc,
    bbox: { minLat: bboxI[0]!, minLon: bboxI[1]!, maxLat: bboxI[2]!, maxLon: bboxI[3]! },
    lat,
    lon,
    altAmslM,
    altAglFieldM,
    tEpochS,
  };
}

/**
 * Multi-trace payload for `/api/traces`: "SWGB" | u16 version | u16 reserved | u32 count, then
 * per trace u32 byteLength + bytes, zero-padded to a 4-byte boundary. Entries follow request
 * order; a zero length means no trace for that id.
 */
export function encodeBundle(traces: ReadonlyArray<Uint8Array | null>): Uint8Array {
  let size = 12;
  for (const t of traces) size += 4 + pad4(t?.byteLength ?? 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  for (let c = 0; c < 4; c++) dv.setUint8(c, BUNDLE_MAGIC.charCodeAt(c));
  dv.setUint16(4, BUNDLE_VERSION, true);
  dv.setUint32(8, traces.length, true);
  let off = 12;
  for (const t of traces) {
    const len = t?.byteLength ?? 0;
    dv.setUint32(off, len, true);
    if (t) out.set(t, off + 4);
    off += 4 + pad4(len);
  }
  return out;
}

export function decodeBundle(bytes: Uint8Array): Array<DecodedTrace | null> {
  if (bytes.byteLength < 12) throw new TraceFormatError('Bundle shorter than header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== BUNDLE_MAGIC)
    throw new TraceFormatError(`Bad bundle magic ${JSON.stringify(magic)}`);
  const version = dv.getUint16(4, true);
  if (version !== BUNDLE_VERSION)
    throw new TraceFormatError(`Unsupported bundle version ${version}`);
  const count = dv.getUint32(8, true);
  const out: Array<DecodedTrace | null> = [];
  let off = 12;
  for (let k = 0; k < count; k++) {
    if (off + 4 > bytes.byteLength) throw new TraceFormatError('Bundle truncated');
    const len = dv.getUint32(off, true);
    if (off + 4 + len > bytes.byteLength) throw new TraceFormatError('Bundle truncated');
    out.push(len === 0 ? null : decodeTrace(bytes.subarray(off + 4, off + 4 + len)));
    off += 4 + pad4(len);
  }
  return out;
}

export class TraceFormatError extends Error {
  override name = 'TraceFormatError';
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function toInt16Alt(v: number): number {
  if (!Number.isFinite(v)) return ALT_UNAVAILABLE;
  return Math.max(-32767, Math.min(32767, Math.round(v)));
}

function fromInt16Alt(v: number): number {
  return v === ALT_UNAVAILABLE ? NaN : v;
}
