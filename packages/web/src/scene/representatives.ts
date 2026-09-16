import type { PackedPath } from '../state/packTraces.ts';

/** Points each track is resampled to, equally spaced along it, before comparing shapes. */
export const SHAPE_POINTS = 32;
const MAX_ITERATIONS = 20;
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON_EQUATOR = 111_320;

export interface Representative {
  /** Index into the paths passed in. */
  index: number;
  /** Indices of the paths it stands for, itself included. */
  members: number[];
}

export interface RepresentativeSample {
  /** Most flights represented first. */
  representatives: Representative[];
  /** Indices of flights with shapes too unusual for any representative (see `representatives`). */
  unusual: number[];
}

/**
 * In a large set, a cluster this small (share of its colour group, at least 2 flights) is a few
 * unusual flights rather than a pattern: on the 2026 season a 1-member "cluster" was a trace with
 * 195 km GNSS jumps, drawn as a fan of straight lines. k-means++ seeds such outliers first.
 */
const UNUSUAL_SHARE = 0.005;
/** Only sets with at least this many flights per representative are trimmed. */
const TRIM_FROM_FLIGHTS_PER_CLUSTER = 10;

/**
 * A 3D track shape as a vector: `SHAPE_POINTS` points equally spaced by ground distance, each
 * (east, north, height) in metres. Null when the track has no altitude or no length.
 */
export function shapeVector(p: PackedPath, latitude: number): Float64Array | null {
  const xyz = p.xyz;
  if (!xyz || xyz.length < 6) return null;
  const kx = M_PER_DEG_LON_EQUATOR * Math.cos((latitude * Math.PI) / 180);
  const n = xyz.length / 3;
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const dx = (xyz[3 * i]! - xyz[3 * i - 3]!) * kx;
    const dy = (xyz[3 * i + 1]! - xyz[3 * i - 2]!) * M_PER_DEG_LAT;
    cum[i] = cum[i - 1]! + Math.hypot(dx, dy);
  }
  const total = cum[n - 1]!;
  if (!(total > 0)) return null;
  const out = new Float64Array(SHAPE_POINTS * 3);
  let seg = 0;
  for (let k = 0; k < SHAPE_POINTS; k++) {
    const s = (total * k) / (SHAPE_POINTS - 1);
    while (seg < n - 2 && cum[seg + 1]! < s) seg++;
    const span = cum[seg + 1]! - cum[seg]!;
    const f = span > 0 ? Math.min(1, Math.max(0, (s - cum[seg]!) / span)) : 0;
    for (let c = 0; c < 3; c++) {
      const a = xyz[3 * seg + c]!;
      const v = a + (xyz[3 * seg + 3 + c]! - a) * f;
      out[3 * k + c] = c === 0 ? v * kx : c === 1 ? v * M_PER_DEG_LAT : v;
    }
  }
  return out;
}

function sqDist(a: Float64Array, b: Float64Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! - b[i]!;
    d += x * x;
  }
  return d;
}

/** Deterministic pseudo-random numbers in [0, 1), so the same flights give the same sample. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** k-means (k-means++ seeding): the member nearest each centre stands for its cluster. */
function cluster(vectors: readonly Float64Array[], k: number): number[][] {
  const n = vectors.length;
  if (k >= n) return vectors.map((_, i) => [i]);
  const random = mulberry32(n * 7919 + k);
  const centres: Float64Array[] = [Float64Array.from(vectors[Math.floor(random() * n)]!)];
  const nearest = vectors.map((v) => sqDist(v, centres[0]!));
  while (centres.length < k) {
    const total = nearest.reduce((a, b) => a + b, 0);
    let r = random() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      r -= nearest[i]!;
      if (r <= 0) {
        pick = i;
        break;
      }
    }
    const c = Float64Array.from(vectors[pick]!);
    centres.push(c);
    vectors.forEach((v, i) => (nearest[i] = Math.min(nearest[i]!, sqDist(v, c))));
  }

  const assignment = new Int32Array(n).fill(-1);
  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    let changed = false;
    vectors.forEach((v, i) => {
      let best = 0;
      let bestD = Infinity;
      centres.forEach((c, j) => {
        const d = sqDist(v, c);
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      });
      if (assignment[i] !== best) {
        assignment[i] = best;
        changed = true;
      }
    });
    if (!changed) break;
    const sums = centres.map((c) => new Float64Array(c.length));
    const counts = new Array<number>(k).fill(0);
    vectors.forEach((v, i) => {
      const j = assignment[i]!;
      counts[j]! += 1;
      const s = sums[j]!;
      for (let d = 0; d < v.length; d++) s[d]! += v[d]!;
    });
    centres.forEach((c, j) => {
      if (!counts[j]) return;
      for (let d = 0; d < c.length; d++) c[d] = sums[j]![d]! / counts[j]!;
    });
  }
  const groups: number[][] = centres.map(() => []);
  assignment.forEach((j, i) => groups[j]!.push(i));
  return groups.filter((g) => g.length > 0);
}

/**
 * Clusters, leaving out unusual flights in a large set: tiny first-pass clusters are set aside
 * and the rest clustered again, so their slots go to common shapes.
 */
function clusterTrimmed(vectors: readonly Float64Array[], k: number): RawClusters {
  const first = cluster(vectors, k);
  if (vectors.length < TRIM_FROM_FLIGHTS_PER_CLUSTER * k) return { clusters: first, unusual: [] };
  const minMembers = Math.max(2, Math.round(UNUSUAL_SHARE * vectors.length));
  const unusual = first.filter((c) => c.length < minMembers).flat();
  if (!unusual.length) return { clusters: first, unusual };
  const out = new Set(unusual);
  const keep = vectors.map((_, i) => i).filter((i) => !out.has(i));
  const clusters = cluster(
    keep.map((i) => vectors[i]!),
    k,
  ).map((c) => c.map((j) => keep[j]!));
  return { clusters, unusual: unusual.sort((a, b) => a - b) };
}

interface RawClusters {
  clusters: number[][];
  unusual: number[];
}

/**
 * About `k` tracks that stand for the whole set in 3D, where thousands of depth-tested lines
 * cannot be blended. Tracks are clustered by 3D shape within each colour group (so each group
 * keeps its share of the sample), and the track nearest each cluster centre represents it.
 * In a large set, flights too unusual to belong to any common shape are left out and counted.
 */
export function representatives(
  paths: readonly PackedPath[],
  groups: ArrayLike<number>,
  k: number,
  latitude: number,
): RepresentativeSample {
  const byGroup = new Map<number, Array<{ index: number; v: Float64Array }>>();
  paths.forEach((p, index) => {
    const v = shapeVector(p, latitude);
    if (!v) return;
    const g = groups[index] ?? 0;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g)!.push({ index, v });
  });
  const total = [...byGroup.values()].reduce((a, g) => a + g.length, 0);
  const out: Representative[] = [];
  const unusual: number[] = [];
  for (const members of byGroup.values()) {
    const kg = Math.min(members.length, Math.max(1, Math.round((k * members.length) / total)));
    const vectors = members.map((m) => m.v);
    const trimmed = clusterTrimmed(vectors, kg);
    unusual.push(...trimmed.unusual.map((i) => members[i]!.index));
    for (const c of trimmed.clusters) {
      const centre = new Float64Array(vectors[0]!.length);
      for (const i of c) for (let d = 0; d < centre.length; d++) centre[d]! += vectors[i]![d]!;
      for (let d = 0; d < centre.length; d++) centre[d]! /= c.length;
      let best = c[0]!;
      let bestD = Infinity;
      for (const i of c) {
        const dist = sqDist(vectors[i]!, centre);
        if (dist < bestD) {
          bestD = dist;
          best = i;
        }
      }
      out.push({ index: members[best]!.index, members: c.map((i) => members[i]!.index) });
    }
  }
  return {
    representatives: out.sort((a, b) => b.members.length - a.members.length || a.index - b.index),
    unusual: unusual.sort((a, b) => a - b),
  };
}

/** Line width in pixels for a representative: wider for more flights, by area. */
export function representativeWidth(members: number, most: number): number {
  return 1.5 + 3.5 * Math.sqrt(members / Math.max(most, 1));
}
