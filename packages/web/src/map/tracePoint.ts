import type { PackedPath } from '../state/packTraces.ts';
import type { LatLon } from '../state/url.ts';

/** A point on a trace, with its heights and time interpolated between the fixes either side. */
export interface TracePoint {
  lon: number;
  lat: number;
  /** Metres above mean sea level; null when the trace has no altitudes. */
  altAmslM: number | null;
  /** Metres above the field datum; null when the flight is uncalibrated. */
  altAglFieldM: number | null;
  tEpochS: number;
}

/**
 * The point of `path` nearest `pointer` on screen. Every fix is projected with `project`
 * (longitude, latitude and height in metres to screen pixels) and the pointer dropped onto the
 * nearest segment, so in a pitched 3D view it finds the part of the track under the pointer,
 * not the ground beneath it. `heightScale` is the vertical exaggeration in 3D, or null on the
 * flat map.
 */
export function nearestTracePoint(
  path: PackedPath,
  origin: LatLon,
  pointer: readonly [number, number],
  project: (p: [number, number, number]) => ArrayLike<number>,
  heightScale: number | null,
): TracePoint | null {
  const n = path.path.length / 2;
  if (n < 1) return null;
  const screen = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const z = heightScale !== null && path.xyz ? path.xyz[3 * i + 2]! * heightScale : 0;
    const s = project([origin.lon + path.path[2 * i]!, origin.lat + path.path[2 * i + 1]!, z]);
    screen[2 * i] = s[0]!;
    screen[2 * i + 1] = s[1]!;
  }
  const [px, py] = pointer;
  let best = 0;
  let bestF = 0;
  let bestD = Infinity;
  for (let i = 0; i < Math.max(1, n - 1); i++) {
    const j = Math.min(i + 1, n - 1);
    const ax = screen[2 * i]!;
    const ay = screen[2 * i + 1]!;
    const dx = screen[2 * j]! - ax;
    const dy = screen[2 * j + 1]! - ay;
    const len2 = dx * dx + dy * dy;
    const f = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const d = Math.hypot(ax + f * dx - px, ay + f * dy - py);
    if (d < bestD) {
      bestD = d;
      best = i;
      bestF = f;
    }
  }
  const next = Math.min(best + 1, n - 1);
  const lerp = (a: ArrayLike<number>, stride: number, offset: number): number => {
    const v0 = a[best * stride + offset]!;
    return v0 + (a[next * stride + offset]! - v0) * bestF;
  };
  return {
    lon: origin.lon + lerp(path.path, 2, 0),
    lat: origin.lat + lerp(path.path, 2, 1),
    altAmslM: path.xyz ? lerp(path.xyz, 3, 2) : null,
    altAglFieldM: path.agl ? lerp(path.agl, 1, 0) : null,
    tEpochS: lerp(path.t, 1, 0),
  };
}
