import { makeEnu } from '@swgc/core';
import type { AxisPreset } from '../state/api.ts';
import type { PackedPath } from '../state/packTraces.ts';
import type { LatLon } from '../state/url.ts';

/**
 * AWS Terrain Tiles (open data, no key), terrarium encoding. Heights are above mean sea level,
 * the same datum as the tracks: at the airfield they read 24 m against the club's 26 m.
 */
export const TERRAIN_TILES =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const TERRAIN_ATTRIBUTION =
  'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>';

/** Curtains are excellent for one to ten tracks and unusable for a hundred (BRIEF §9). */
export const CURTAIN_MAX_TRACKS = 10;
/** Density in 3D degrades to this many representative tracks rather than blending thousands. */
export const REPRESENTATIVE_TRACKS = 24;

export const MIN_EXAGGERATION = 1;
export const MAX_EXAGGERATION = 5;
export const EXAGGERATION_STEP = 0.5;

export const DEFAULT_PITCH_3D = 60;
/** A little above the horizon, so a ground view can look up at traffic. */
export const MAX_PITCH_3D = 95;
/** How far above the horizon a ground view may look. */
const MAX_LOOK_UP_DEG = MAX_PITCH_3D - 90;

/**
 * The approach camera sits on the extended centreline 2.5 km out at about 800 ft aal — circuit
 * height, and above the 2026 runway 28 approaches there (p75 at 2 km: 183 m aal) — looking at
 * the runway centre.
 */
export const APPROACH_CAMERA_DISTANCE_M = 2500;
export const CIRCUIT_HEIGHT_M = 245;
/** Standing eye height for the ground view, rounded up. */
export const EYE_HEIGHT_M = 2;
/** A ground view looks at traffic over the airfield: this height above it. */
export const GROUND_VIEW_TARGET_AAL_M = 150;
/** Standing on the field itself, a ground view looks down the busiest approach instead. */
const ON_FIELD_M = 300;

export function clampExaggeration(v: number): number {
  if (!Number.isFinite(v)) return MIN_EXAGGERATION;
  const stepped = Math.round(v / EXAGGERATION_STEP) * EXAGGERATION_STEP;
  return Math.min(MAX_EXAGGERATION, Math.max(MIN_EXAGGERATION, stepped));
}

export const formatExaggeration = (k: number): string => `${k}×`;

/** Scales heights (offset z) by `k`; terrain is exaggerated by MapLibre by the same factor. */
export function exaggerationMatrix(k: number): Float64Array {
  return Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, k, 0, 0, 0, 0, 1);
}

/**
 * Translucent walls dropped from each track to the ground, as deck.gl binary polygons: one quad
 * per segment, closed (5 vertices), from the track down to `floorM`. The floor is sea level by
 * default — the terrain, depth-tested, hides everything below the ground.
 */
export interface CurtainGeometry {
  length: number;
  startIndices: Uint32Array;
  positions: Float32Array;
  colors: Uint8Array;
}

export function curtainGeometry(
  paths: readonly PackedPath[],
  colourOf: (path: PackedPath, index: number) => readonly [number, number, number, number],
  floorM = 0,
): CurtainGeometry {
  let quads = 0;
  for (const p of paths) if (p.xyz) quads += Math.max(0, p.xyz.length / 3 - 1);
  const positions = new Float32Array(quads * 5 * 3);
  const colors = new Uint8Array(quads * 5 * 4);
  const startIndices = new Uint32Array(quads + 1);
  let q = 0;
  paths.forEach((p, index) => {
    const xyz = p.xyz;
    if (!xyz) return;
    const colour = colourOf(p, index);
    for (let i = 0; i + 1 < xyz.length / 3; i++) {
      const x0 = xyz[3 * i]!;
      const y0 = xyz[3 * i + 1]!;
      const x1 = xyz[3 * i + 3]!;
      const y1 = xyz[3 * i + 4]!;
      // A stationary pair of fixes has no wall to draw.
      if (x0 === x1 && y0 === y1) continue;
      const corners = [
        [x0, y0, xyz[3 * i + 2]!],
        [x1, y1, xyz[3 * i + 5]!],
        [x1, y1, floorM],
        [x0, y0, floorM],
        [x0, y0, xyz[3 * i + 2]!],
      ] as const;
      const v0 = q * 5;
      startIndices[q] = v0;
      corners.forEach((c, k) => {
        positions.set(c, (v0 + k) * 3);
        colors.set(colour, (v0 + k) * 4);
      });
      q += 1;
    }
  });
  startIndices[q] = q * 5;
  return {
    length: q,
    startIndices: startIndices.subarray(0, q + 1),
    positions: positions.subarray(0, q * 15),
    colors: colors.subarray(0, q * 20),
  };
}

/** Where the camera is and what it looks at, heights in metres amsl (before exaggeration). */
export interface CameraShot {
  from: LatLon;
  fromAltM: number;
  to: LatLon;
  toAltM: number;
}

export type CameraShotRequest =
  | { shot: 'overhead' }
  | { shot: 'approach'; preset: AxisPreset }
  | { shot: 'ground'; at: LatLon; preset: AxisPreset | null };

/** A camera move asked of the map; `key` changes with every request. */
export type CameraRequest = CameraShotRequest & { key: number };

function offset(origin: LatLon, bearingDeg: number, distM: number): LatLon {
  const r = (bearingDeg * Math.PI) / 180;
  return makeEnu(origin).fromEnu(distM * Math.sin(r), distM * Math.cos(r));
}

function groundDistanceM(a: LatLon, b: LatLon): number {
  const [e, n] = makeEnu(a).toEnu(b.lat, b.lon);
  return Math.hypot(e, n);
}

/**
 * On the extended centreline behind the approach, at circuit height, looking at the middle of
 * that runway's strip.
 */
export function approachShot(preset: AxisPreset, fieldElevM: number): CameraShot {
  return {
    from: offset(preset.centre, preset.landingBearingDeg + 180, APPROACH_CAMERA_DISTANCE_M),
    fromAltM: fieldElevM + CIRCUIT_HEIGHT_M,
    to: preset.centre,
    toAltM: fieldElevM,
  };
}

/**
 * Standing at `at` ("what does it look like from this house"): eye height above the ground,
 * looking at traffic over the airfield — or, standing on the field, out along the busiest
 * approach. Never looks more than a few degrees above the horizon.
 */
export function groundShot(
  at: LatLon,
  groundElevM: number,
  field: LatLon,
  fieldElevM: number,
  preset: AxisPreset | null,
): CameraShot {
  const fromAltM = groundElevM + EYE_HEIGHT_M;
  const onField = groundDistanceM(at, field) < ON_FIELD_M;
  const to = onField && preset ? preset.a : field;
  const dist = Math.max(groundDistanceM(at, to), 1);
  const rise = fieldElevM + GROUND_VIEW_TARGET_AAL_M - fromAltM;
  const maxRise = dist * Math.tan((MAX_LOOK_UP_DEG * Math.PI) / 180);
  return { from: at, fromAltM, to, toAltM: fromAltM + Math.min(rise, maxRise) };
}

/**
 * The top of the proximity volume in metres amsl: the ceiling when one is set (converted from
 * the field datum), otherwise null.
 */
export function volumeTopAmslM(
  ceilingM: number | null,
  datum: 'amsl' | 'field',
  fieldElevM: number,
): number | null {
  if (ceilingM === null) return null;
  return datum === 'field' ? fieldElevM + ceilingM : ceilingM;
}
