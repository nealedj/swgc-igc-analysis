import { describe, expect, it } from 'vitest';
import {
  capCount,
  colourise,
  project,
  rasterise,
  rasteriseScreen,
  unproject,
  viewBounds,
  type RasterView,
} from '../src/density/raster.ts';
import { IMAGERY_ALPHA_CURVE, IMAGERY_MIN_ALPHA, rampLut, rampStops } from '../src/map/colours.ts';

const W = 12;
const H = 5;
const line = (...xy: number[]) => new Float32Array(xy);
const sum = (g: Uint16Array) => g.reduce((a, b) => a + b, 0);

describe('rasteriseScreen', () => {
  it('draws a line one pixel wide, one count per pixel', () => {
    const [grid] = rasteriseScreen([line(0.5, 2.5, 9.5, 2.5)], new Uint8Array([0]), 1, W, H);
    for (let x = 0; x < W; x++) expect(grid![2 * W + x]).toBe(x <= 9 ? 1 : 0);
    expect(sum(grid!)).toBe(10);
  });

  it('counts flights, not passes: coincident traces add, a trace over itself does not', () => {
    const out = rasteriseScreen(
      [
        line(0.5, 2.5, 9.5, 2.5),
        line(0.5, 2.5, 9.5, 2.5),
        line(0.5, 1.5, 9.5, 1.5, 0.5, 1.5, 9.5, 1.5),
      ],
      new Uint8Array([0, 0, 0]),
      1,
      W,
      H,
    );
    expect(out[0]![2 * W + 4]).toBe(2);
    expect(out[0]![1 * W + 4]).toBe(1);
  });

  it('keeps groups apart and ignores what falls outside', () => {
    const out = rasteriseScreen(
      [line(0.5, 0.5, 0.5, 4.5), line(-50, -50, -10, -10), line(3.5, 0.5, 3.5, 4.5)],
      new Uint8Array([0, 0, 1]),
      2,
      W,
      H,
    );
    expect(sum(out[0]!)).toBe(5);
    expect(sum(out[1]!)).toBe(5);
    expect(out[1]![3]).toBe(1);
  });
});

describe('projection', () => {
  const view: RasterView = {
    width: 800,
    height: 600,
    pixelRatio: 2,
    lon: -2.85,
    lat: 51.72,
    zoom: 12,
  };

  it('puts the centre in the middle and round-trips', () => {
    const [x, y] = project(-2.85, 51.72, view);
    expect(x).toBeCloseTo(400, 6);
    expect(y).toBeCloseTo(300, 6);
    const [lon, lat] = unproject(123, 456, view);
    const [x2, y2] = project(lon, lat, view);
    expect(x2).toBeCloseTo(123, 6);
    expect(y2).toBeCloseTo(456, 6);
  });

  it('doubles distances per zoom level and bounds the view', () => {
    const a = project(-2.84, 51.72, view)[0] - 400;
    const b = project(-2.84, 51.72, { ...view, zoom: 13 })[0] - 400;
    expect(b / a).toBeCloseTo(2, 9);
    const [w, s, e, n] = viewBounds(view);
    expect(w).toBeLessThan(-2.85);
    expect(e).toBeGreaterThan(-2.85);
    expect(s).toBeLessThan(51.72);
    expect(n).toBeGreaterThan(51.72);
  });

  it('rasterises lon/lat offsets through the projection', () => {
    const small: RasterView = { ...view, width: 200, height: 200, pixelRatio: 1 };
    const [w, , e] = viewBounds(small);
    const [grid] = rasterise(
      {
        paths: [new Float32Array([w - -2.85, 0, e - -2.85, 0])],
        groups: new Uint8Array([0]),
        groupCount: 1,
        origin: { lon: -2.85, lat: 51.72 },
      },
      small,
    );
    expect(sum(grid!)).toBe(200);
    expect(grid![100 * 200 + 50]).toBe(1);
  });
});

describe('colour', () => {
  it('saturates at the 99th percentile, not the single hottest pixel', () => {
    const grid = new Uint16Array(1000);
    grid.fill(3, 0, 995);
    grid.fill(500, 995);
    expect(capCount(grid)).toBe(3);
    expect(capCount(new Uint16Array(10))).toBe(2);
  });

  it('leaves empty pixels transparent and makes more flights more opaque', () => {
    const grid = new Uint16Array([0, 1, 4, 40]);
    const rgba = colourise([grid], [rampLut(rampStops(0))], [40], 4, 1);
    expect(rgba[3]).toBe(0);
    expect(rgba[7]).toBeGreaterThan(0);
    expect(rgba[11]).toBeGreaterThan(rgba[7]!);
    expect(rgba[15]).toBe(255);
  });

  it('starts nearly clear on imagery, so sparse traffic does not hide the ground', () => {
    const chart = rampLut(rampStops(0));
    const imagery = rampLut(rampStops(0), IMAGERY_MIN_ALPHA, IMAGERY_ALPHA_CURVE);
    expect(chart[4 + 3]).toBe(Math.round(255 * 0.35));
    expect(imagery[4 + 3]).toBe(Math.round(255 * IMAGERY_MIN_ALPHA));
    // Half-way up the ramp, imagery is still mostly visible; the chart is not.
    expect(imagery[128 * 4 + 3]).toBeLessThan(0.35 * 255);
    expect(chart[128 * 4 + 3]).toBeGreaterThan(0.6 * 255);
    expect(imagery[255 * 4 + 3]).toBe(255);
    expect(imagery[3]).toBe(0);
  });
});
