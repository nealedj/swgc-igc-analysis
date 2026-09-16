import { makeEnu } from '@swgc/core';
import type { CorridorBin, CorridorResponse } from '../state/api.ts';
import { toMetres, type Units } from '../state/format.ts';
import type { Segment } from '../state/url.ts';

export type LngLat = [lng: number, lat: number];

export interface AxisFrame {
  lengthM: number;
  /** True bearing of A→B. */
  bearingDeg: number;
  /** The point `alongM` from A towards B and `crossM` to its left (negative: right). */
  at(alongM: number, crossM: number): LngLat;
}

/** Along/across coordinates of a segment, in A's tangent plane (the API uses the field's). */
export function axisFrame(s: Segment): AxisFrame {
  const enu = makeEnu(s.a);
  const [be, bn] = enu.toEnu(s.b.lat, s.b.lon);
  const lengthM = Math.hypot(be, bn);
  const ue = be / lengthM;
  const un = bn / lengthM;
  return {
    lengthM,
    bearingDeg: ((Math.atan2(be, bn) * 180) / Math.PI + 360) % 360,
    at(alongM, crossM) {
      // Left of (ue, un) is (−un, ue).
      const p = enu.fromEnu(alongM * ue - crossM * un, alongM * un + crossM * ue);
      return [p.lon, p.lat];
    },
  };
}

/** Maximal runs of consecutive items that pass `keep`. */
export function runs<T, S extends T>(items: readonly T[], keep: (t: T) => t is S): S[][];
export function runs<T>(items: readonly T[], keep: (t: T) => boolean): T[][];
export function runs<T>(items: readonly T[], keep: (t: T) => boolean): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    if (keep(item)) current.push(item);
    else if (current.length) {
      out.push(current);
      current = [];
    }
  }
  if (current.length) out.push(current);
  return out;
}

type WithCross = CorridorBin & { crossM: NonNullable<CorridorBin['crossM']> };
const hasCross = (b: CorridorBin): b is WithCross => b.crossM !== null;

/** Along-track stations of a run: each bin centre, plus the outer edges of its end bins. */
function stations(run: readonly WithCross[], binM: number): Array<[number, WithCross]> {
  const first = run[0]!;
  const last = run[run.length - 1]!;
  return [
    [first.alongM - binM / 2, first],
    ...run.map((b): [number, WithCross] => [b.alongM, b]),
    [last.alongM + binM / 2, last],
  ];
}

/**
 * The lateral envelope as closed rings: p5–p95 (`outer`) or p25–p75 (`inner`), one ring per run
 * of bins with enough flights for percentiles.
 */
export function ribbonPolygons(c: CorridorResponse, band: 'outer' | 'inner'): LngLat[][] {
  const frame = axisFrame(c.axis);
  const [lo, hi] = band === 'outer' ? (['p5', 'p95'] as const) : (['p25', 'p75'] as const);
  return runs(c.bins, hasCross).map((run) => {
    const st = stations(run, c.binM);
    const left = st.map(([s, b]) => frame.at(s, b.crossM[hi]));
    const right = st.map(([s, b]) => frame.at(s, b.crossM[lo])).reverse();
    return [...left, ...right, left[0]!];
  });
}

/** The median lateral path, one line per run of bins with percentiles. */
export function medianPaths(c: CorridorResponse): LngLat[][] {
  const frame = axisFrame(c.axis);
  return runs(c.bins, hasCross).map((run) =>
    stations(run, c.binM).map(([s, b]) => frame.at(s, b.crossM.p50)),
  );
}

export interface BinQuad {
  index: number;
  polygon: LngLat[];
}

/** One quad per bin with flights, the full corridor width: hover targets on the map. */
export function binQuads(c: CorridorResponse): BinQuad[] {
  const frame = axisFrame(c.axis);
  const w = c.halfWidthM;
  const out: BinQuad[] = [];
  c.bins.forEach((b, index) => {
    if (b.n === 0) return;
    const s0 = b.alongM - c.binM / 2;
    const s1 = b.alongM + c.binM / 2;
    out.push({
      index,
      polygon: [
        frame.at(s0, w),
        frame.at(s1, w),
        frame.at(s1, -w),
        frame.at(s0, -w),
        frame.at(s0, w),
      ],
    });
  });
  return out;
}

/** A line across the corridor at a bin: its p5–p95 spread, or the full width without percentiles. */
export function crossSection(c: CorridorResponse, index: number): LngLat[] | null {
  const b = c.bins[index];
  if (!b) return null;
  const frame = axisFrame(c.axis);
  const [lo, hi] = b.crossM ? [b.crossM.p5, b.crossM.p95] : [-c.halfWidthM, c.halfWidthM];
  return [frame.at(b.alongM, hi), frame.at(b.alongM, lo)];
}

export function segmentPath(s: Segment): LngLat[] {
  return [
    [s.a.lon, s.a.lat],
    [s.b.lon, s.b.lat],
  ];
}

/** Where a crossing `offsetM` from the gate midpoint (positive towards B) lies. */
export function gatePosition(frame: AxisFrame, offsetM: number): LngLat {
  return frame.at(frame.lengthM / 2 + offsetM, 0);
}

/** The measured runway as a line: rolled length along its centreline. */
export function runwayPath(r: {
  lat: number;
  lon: number;
  axisDeg: number;
  lengthM: number;
}): LngLat[] {
  const enu = makeEnu(r);
  const ue = Math.sin((r.axisDeg * Math.PI) / 180);
  const un = Math.cos((r.axisDeg * Math.PI) / 180);
  const half = r.lengthM / 2;
  return [-half, half].map((s) => {
    const p = enu.fromEnu(s * ue, s * un);
    return [p.lon, p.lat];
  });
}

/** True bearing of travel for a crossing in each direction, square to the gate. */
export function crossingBearings(bearingDeg: number): { ltr: number; rtl: number } {
  return { ltr: (bearingDeg + 90) % 360, rtl: (bearingDeg + 270) % 360 };
}

export const formatBearing = (deg: number): string =>
  `${String(Math.round(deg) % 360).padStart(3, '0')}°`;

/** 1, 2 or 5 × 10ⁿ giving about `target` intervals over `range`. */
export function niceStep(range: number, target: number): number {
  const raw = Math.max(range, 1e-9) / Math.max(target, 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
}

/**
 * The value sent to the API for a bin edge `xM`. Crossings come back rounded to 0.1 m and the API
 * compares `v ≥ min` and `v < max`; putting the threshold halfway between 0.1 m steps makes those
 * comparisons, and the binning here, agree exactly — a bar selects exactly the flights it counts.
 */
export function thresholdM(xM: number): number {
  return Math.round((Math.ceil(xM * 10 - 1e-6) / 10 - 0.05) * 100) / 100;
}

export interface HistogramBin {
  /** Edges in display units; null for the open-ended bins that collect the tails. */
  lo: number | null;
  hi: number | null;
  /** The API thresholds for this bin, metres; null where the bin is open. */
  minM: number | null;
  maxM: number | null;
  uuids: string[];
}

const inBin = (b: HistogramBin, v: number): boolean =>
  (b.minM === null || v >= b.minM) && (b.maxM === null || v < b.maxM);

/**
 * Histogram of values in metres, binned on round numbers in the display units. Regular bins cover
 * the middle of the distribution (`tail` trimmed from each end, default 2%); anything beyond falls
 * in an open "below" or "or more" bin, so a few high crossings cannot flatten the rest into one bar,
 * and every value still lands in exactly one bin. Items without a value are left out.
 */
export function histogram(
  items: ReadonlyArray<{ uuid: string; valueM: number | null }>,
  units: Units,
  opts: { targetBins?: number; minStep?: number; tail?: number } = {},
): HistogramBin[] {
  const present = items.filter((i): i is { uuid: string; valueM: number } => i.valueM !== null);
  if (!present.length) return [];
  const toUnits = (m: number): number => (units === 'ft' ? m / 0.3048 : m);
  const sorted = present.map((i) => toUnits(i.valueM)).sort((x, y) => x - y);
  const q = (f: number): number => {
    const pos = (sorted.length - 1) * f;
    const lo = Math.floor(pos);
    return sorted[lo]! + (sorted[Math.min(lo + 1, sorted.length - 1)]! - sorted[lo]!) * (pos - lo);
  };
  const tail = opts.tail ?? 0.02;
  const qLo = q(tail);
  const qHi = q(1 - tail);
  const step = Math.max(
    niceStep(qHi - qLo || 1, opts.targetBins ?? 12),
    opts.minStep ?? (units === 'ft' ? 10 : 5),
  );
  const start = Math.floor(qLo / step) * step;
  const end = (Math.floor(qHi / step) + 1) * step;
  const edge = (u: number): number => thresholdM(toMetres(u, units));

  const bins: HistogramBin[] = [];
  if (sorted[0]! < start)
    bins.push({ lo: null, hi: start, minM: null, maxM: edge(start), uuids: [] });
  for (let lo = start; lo < end - step / 2; lo += step) {
    const x = Number(lo.toFixed(6)) + 0;
    bins.push({ lo: x, hi: x + step, minM: edge(x), maxM: edge(x + step), uuids: [] });
  }
  if (sorted[sorted.length - 1]! >= end) {
    bins.push({ lo: end, hi: null, minM: edge(end), maxM: null, uuids: [] });
  }
  for (const i of present) bins.find((bin) => inBin(bin, i.valueM))?.uuids.push(i.uuid);
  // Thresholds sit between 0.1 m steps, so a value just under an edge in display units can
  // still belong to the bin below it; drop regular end bins that the tails left empty.
  while (bins.length > 1 && bins[0]!.lo !== null && !bins[0]!.uuids.length) bins.shift();
  while (
    bins.length > 1 &&
    bins[bins.length - 1]!.hi !== null &&
    !bins[bins.length - 1]!.uuids.length
  ) {
    bins.pop();
  }
  return bins;
}

/** Tick positions (metres along the axis) at round distances from the reference point. */
export function alongTicks(lengthM: number, referenceAlongM: number, target = 5): number[] {
  const step = niceStep(lengthM, target);
  const out: number[] = [];
  const start = Math.ceil((referenceAlongM - lengthM) / step) * step;
  for (let d = start; d <= referenceAlongM + 1e-9; d += step) {
    const along = referenceAlongM - d;
    if (along >= -1e-9 && along <= lengthM + 1e-9) out.push(along);
  }
  return out.sort((x, y) => x - y);
}
