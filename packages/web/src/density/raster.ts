/**
 * Accumulation density (Mode A): every trace is drawn one pixel wide into a count grid over the
 * current viewport, each trace counting at most once per pixel, so a pixel holds "how many
 * flights passed here" — independent of logging rate or of circling over the same spot. The
 * grid is then mapped through a perceptual ramp on a log scale. Pure functions: the worker
 * runs them, the tests check them.
 */

/** MapLibre's world is 512 px wide at zoom 0. */
export const WORLD_PX_AT_Z0 = 512;

export interface RasterView {
  /** Device pixels. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel. */
  pixelRatio: number;
  /** Map centre and zoom (north up, no pitch). */
  lon: number;
  lat: number;
  zoom: number;
}

function worldPx(lon: number, lat: number, zoom: number): [number, number] {
  const size = WORLD_PX_AT_Z0 * 2 ** zoom;
  const phi = (Math.max(-85.05113, Math.min(85.05113, lat)) * Math.PI) / 180;
  return [
    ((lon + 180) / 360) * size,
    (0.5 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / (2 * Math.PI)) * size,
  ];
}

/** Longitude/latitude → device pixel in the view. */
export function project(lon: number, lat: number, v: RasterView): [number, number] {
  const [x, y] = worldPx(lon, lat, v.zoom);
  const [cx, cy] = worldPx(v.lon, v.lat, v.zoom);
  return [(x - cx) * v.pixelRatio + v.width / 2, (y - cy) * v.pixelRatio + v.height / 2];
}

/** Device pixel → longitude/latitude. */
export function unproject(px: number, py: number, v: RasterView): [number, number] {
  const size = WORLD_PX_AT_Z0 * 2 ** v.zoom;
  const [cx, cy] = worldPx(v.lon, v.lat, v.zoom);
  const x = cx + (px - v.width / 2) / v.pixelRatio;
  const y = cy + (py - v.height / 2) / v.pixelRatio;
  const lon = (x / size) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI;
  return [lon, lat];
}

/** [west, south, east, north] of the view, for placing the bitmap. */
export function viewBounds(v: RasterView): [number, number, number, number] {
  const [west, north] = unproject(0, 0, v);
  const [east, south] = unproject(v.width, v.height, v);
  return [west, south, east, north];
}

export interface RasterTraces {
  /** Per trace, `[Δlon, Δlat]` pairs relative to `origin` (see `PackedPath`). */
  paths: Float32Array[];
  /** Group of each trace (colour-by), 0-based. */
  groups: Uint8Array;
  groupCount: number;
  origin: { lon: number; lat: number };
}

/** Longest segment walked pixel by pixel; longer ones (corrupt jumps) are skipped. */
const MAX_STEPS = 32_768;

/**
 * Count grids (one per group) from paths already in device pixels, `[x, y]` pairs.
 * Each trace increments a pixel at most once.
 */
export function rasteriseScreen(
  pathsPx: readonly Float32Array[],
  groups: Uint8Array,
  groupCount: number,
  width: number,
  height: number,
): Uint16Array[] {
  const grids = Array.from({ length: groupCount }, () => new Uint16Array(width * height));
  const stamp = new Int32Array(width * height).fill(-1);

  pathsPx.forEach((p, traceIndex) => {
    const grid = grids[groups[traceIndex] ?? 0] ?? grids[0]!;
    const visit = (x: number, y: number): void => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const idx = (y | 0) * width + (x | 0);
      if (stamp[idx] === traceIndex) return;
      stamp[idx] = traceIndex;
      if (grid[idx]! < 65535) grid[idx]!++;
    };
    const n = p.length / 2;
    if (n === 1) visit(p[0]!, p[1]!);
    for (let i = 0; i + 1 < n; i++) {
      const x0 = p[2 * i]!;
      const y0 = p[2 * i + 1]!;
      const x1 = p[2 * i + 2]!;
      const y1 = p[2 * i + 3]!;
      if ((x0 < 0 && x1 < 0) || (y0 < 0 && y1 < 0)) continue;
      if ((x0 >= width && x1 >= width) || (y0 >= height && y1 >= height)) continue;
      const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)));
      if (steps > MAX_STEPS) continue;
      if (steps === 0) {
        visit(x0, y0);
        continue;
      }
      for (let s = 0; s <= steps; s++) {
        visit(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps);
      }
    }
  });
  return grids;
}

/** Project every trace into the view, then rasterise. */
export function rasterise(t: RasterTraces, v: RasterView): Uint16Array[] {
  const pathsPx = t.paths.map((path) => {
    const out = new Float32Array(path.length);
    for (let i = 0; i < path.length; i += 2) {
      const [x, y] = project(t.origin.lon + path[i]!, t.origin.lat + path[i + 1]!, v);
      out[i] = x;
      out[i + 1] = y;
    }
    return out;
  });
  return rasteriseScreen(pathsPx, t.groups, t.groupCount, v.width, v.height);
}

/**
 * Count at which the ramp saturates: the 99th percentile of occupied pixels (at least 2), so
 * one hot spot such as the launch point does not flatten everything else.
 */
export function capCount(grid: Uint16Array): number {
  const hist = new Uint32Array(65536);
  let occupied = 0;
  for (let i = 0; i < grid.length; i++) {
    const c = grid[i]!;
    if (c > 0) {
      hist[c]!++;
      occupied++;
    }
  }
  if (occupied === 0) return 2;
  let seen = 0;
  const target = occupied * 0.99;
  for (let c = 1; c < hist.length; c++) {
    seen += hist[c]!;
    if (seen >= target) return Math.max(2, c);
  }
  return 2;
}

/**
 * Colour the grids through their ramps (see `rampLut`) on a log scale, compositing groups in
 * order, into straight-alpha RGBA.
 */
export function colourise(
  grids: readonly Uint16Array[],
  luts: readonly Uint8ClampedArray[],
  caps: readonly number[],
  width: number,
  height: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  grids.forEach((grid, g) => {
    const lut = luts[g] ?? luts[0]!;
    const logCap = Math.log1p(caps[g] ?? 2);
    for (let i = 0; i < grid.length; i++) {
      const c = grid[i]!;
      if (c === 0) continue;
      const t = Math.min(1, Math.log1p(c) / logCap);
      const k = (1 + Math.round(t * 254)) * 4;
      const a = lut[k + 3]! / 255;
      const o = i * 4;
      const da = out[o + 3]! / 255;
      const oa = a + da * (1 - a);
      for (let ch = 0; ch < 3; ch++) {
        out[o + ch] = (lut[k + ch]! * a + out[o + ch]! * da * (1 - a)) / oa;
      }
      out[o + 3] = oa * 255;
    }
  });
  return out;
}
