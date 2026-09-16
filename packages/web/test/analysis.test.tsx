import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeEnu } from '@swgc/core';
import {
  alongTicks,
  axisFrame,
  binQuads,
  crossingBearings,
  crossSection,
  formatBearing,
  gatePosition,
  histogram,
  medianPaths,
  ribbonPolygons,
  runs,
  thresholdM,
} from '../src/analysis/geometry.ts';
import { Histogram } from '../src/components/Histogram.tsx';
import { sideLabel } from '../src/components/CorridorPanel.tsx';
import { describeFilters, emptyState } from '../src/filters/describe.ts';
import type { CorridorBin, CorridorResponse } from '../src/state/api.ts';
import {
  corridorQuery,
  DEFAULT_UI,
  emptyFilters,
  gateQuery,
  parseState,
  serialiseState,
  type Gate,
} from '../src/state/url.ts';
import { META } from './fixtures.ts';

afterEach(cleanup);

const A = { lat: 51.7, lon: -2.9 };
const enu = makeEnu(A);
const at = (e: number, n: number) => enu.fromEnu(e, n);

describe('axisFrame', () => {
  it('measures along A→B and to its left', () => {
    const frame = axisFrame({ a: A, b: at(0, 1000) });
    expect(frame.lengthM).toBeCloseTo(1000, 3);
    expect(frame.bearingDeg).toBeCloseTo(0, 3);
    // Left of northbound is west.
    const [lon, lat] = frame.at(500, 20);
    const [e, n] = enu.toEnu(lat, lon);
    expect(e).toBeCloseTo(-20, 3);
    expect(n).toBeCloseTo(500, 3);
    expect(crossingBearings(90)).toEqual({ ltr: 180, rtl: 0 });
    expect(formatBearing(7.4)).toBe('007°');
    expect(formatBearing(359.7)).toBe('000°');
  });

  it('places a gate crossing by its offset from the midpoint', () => {
    const frame = axisFrame({ a: at(-400, -1000), b: at(400, -1000) });
    const [lon, lat] = gatePosition(frame, 120);
    const [e, n] = enu.toEnu(lat, lon);
    expect(e).toBeCloseTo(120, 2);
    expect(n).toBeCloseTo(-1000, 2);
  });
});

const bin = (alongM: number, n: number, cross: [number, number] | null): CorridorBin => ({
  alongM,
  n,
  nHeight: n,
  crossM: cross && { p5: cross[0], p25: cross[0] / 2, p50: 0, p75: cross[1] / 2, p95: cross[1] },
  altAglFieldM: cross && { p5: 50, p25: 60, p50: 70, p75: 80, p95: 90 },
  altAmslM: null,
});

const corridor: CorridorResponse = {
  axis: {
    id: null,
    label: 'Drawn line',
    a: A,
    b: at(0, 400),
    lengthM: 400,
    bearingDeg: 0,
    referenceAlongM: 0,
    reference: 'start of the line',
  },
  binM: 100,
  halfWidthM: 300,
  headingTolDeg: 45,
  pass: 'last',
  endBelowM: null,
  minBinCount: 5,
  flights: {
    matched: 9,
    contributing: 9,
    noTrace: 0,
    noPass: 0,
    excludedUncalibrated: 0,
    unreadable: 0,
  },
  bins: [bin(50, 9, [-40, 40]), bin(150, 2, null), bin(250, 8, [-20, 60]), bin(350, 0, null)],
};

describe('corridor geometry', () => {
  it('splits the ribbon where bins are too thin for percentiles', () => {
    expect(runs([1, 0, 1, 1, 0], Boolean)).toEqual([[1], [1, 1]]);
    const outer = ribbonPolygons(corridor, 'outer');
    expect(outer).toHaveLength(2);
    // A single bin spans its full length: left edge 3 stations out, 3 back, closed.
    expect(outer[0]).toHaveLength(7);
    expect(outer[0]![0]).toEqual(outer[0]![6]);
    const [e0, n0] = enu.toEnu(outer[0]![0]![1], outer[0]![0]![0]);
    expect(n0).toBeCloseTo(0, 2);
    expect(e0).toBeCloseTo(-40, 2); // p95 = 40 m left = west
    const [e1, n1] = enu.toEnu(outer[1]![1]![1], outer[1]![1]![0]);
    expect(n1).toBeCloseTo(250, 2);
    expect(e1).toBeCloseTo(-60, 2);
    expect(ribbonPolygons(corridor, 'inner')[1]![1]).not.toEqual(outer[1]![1]);
    expect(medianPaths(corridor).map((p) => p.length)).toEqual([3, 3]);
  });

  it('offers hover targets for bins with flights, and a cross-section at each', () => {
    expect(binQuads(corridor).map((q) => q.index)).toEqual([0, 1, 2]);
    const thin = crossSection(corridor, 1)!;
    const [e, n] = enu.toEnu(thin[0]![1], thin[0]![0]);
    expect(n).toBeCloseTo(150, 2);
    expect(e).toBeCloseTo(-300, 2); // full half-width when there are no percentiles
    expect(crossSection(corridor, 9)).toBeNull();
  });

  it('ticks at round distances from the runway centre', () => {
    expect(alongTicks(3125, 3000)).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000]);
    expect(alongTicks(3125, 0)).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000]);
    expect(sideLabel(120)).toBe('120 m left');
    expect(sideLabel(-1450)).toBe('1.4 km right');
    expect(sideLabel(0.2)).toBe('0 m');
  });
});

describe('histogram', () => {
  it('bins on round numbers and puts every value in exactly one bin', () => {
    const items = [59.9, 60, 60.1, 149.9, 150].map((valueM, i) => ({ uuid: `f${i}`, valueM }));
    const bins = histogram(items, 'm', { minStep: 10 });
    expect(bins[0]).toMatchObject({ lo: 50, hi: 60, minM: 49.95, maxM: 59.95, uuids: ['f0'] });
    expect(bins.find((b) => b.lo === 60)!.uuids).toEqual(['f1', 'f2']);
    expect(bins.at(-1)).toMatchObject({ lo: 150, uuids: ['f4'] });
    expect(bins.reduce((n, b) => n + b.uuids.length, 0)).toBe(5);
    expect(histogram([{ uuid: 'x', valueM: null }], 'ft')).toEqual([]);
  });

  it('selects in the API exactly what it counts, even on feet edges', () => {
    // Every 0.1 m value from −5 m to 200 m, binned in feet, filtered the way the API filters.
    const values = Array.from({ length: 2051 }, (_, i) => Math.round(i - 50) / 10);
    const items = values.map((valueM, i) => ({ uuid: String(i), valueM }));
    const bins = histogram(items, 'ft', { targetBins: 10 });
    for (const b of bins) {
      const api = items
        .filter(
          (it) =>
            (b.minM === null || it.valueM >= b.minM) && (b.maxM === null || it.valueM < b.maxM),
        )
        .map((it) => it.uuid);
      expect(api).toEqual(b.uuids);
    }
    expect(bins.reduce((n, b) => n + b.uuids.length, 0)).toBe(values.length);
    expect(thresholdM(30.48)).toBe(30.45);
    expect(thresholdM(60)).toBe(59.95);
  });
});

describe('histogram tails', () => {
  it('keeps a few extreme values (under 2%) from flattening the rest, in open-ended bins', () => {
    const items = [
      ...Array.from({ length: 300 }, (_, i) => ({ uuid: `n${i}`, valueM: 20 + (i % 40) })),
      { uuid: 'high1', valueM: 1500 },
      { uuid: 'high2', valueM: 1600 },
      { uuid: 'high3', valueM: 1700 },
      { uuid: 'high4', valueM: 1800 },
      { uuid: 'high5', valueM: 1900 },
    ];
    const bins = histogram(items, 'm');
    const last = bins.at(-1)!;
    expect(last.hi).toBeNull();
    expect(last.maxM).toBeNull();
    expect(last.uuids).toEqual(['high1', 'high2', 'high3', 'high4', 'high5']);
    // The regular bins resolve the bulk rather than one 500 m bar.
    expect(bins[0]!.hi! - bins[0]!.lo!).toBeLessThanOrEqual(10);
    expect(bins.reduce((n, b) => n + b.uuids.length, 0)).toBe(items.length);
  });
});

describe('Histogram', () => {
  it('selects a bar by click or keyboard and reads out its count', () => {
    const bins = histogram(
      [10, 12, 25].map((valueM, i) => ({ uuid: `f${i}`, valueM })),
      'm',
      { minStep: 10 },
    );
    const onSelect = vi.fn();
    const onHover = vi.fn();
    const { rerender } = render(
      <Histogram
        title="Offset"
        bins={bins}
        binLabel={(b) => `${b.lo} to ${b.hi} m`}
        tickLabel={String}
        hovered={null}
        onHover={onHover}
        onSelect={onSelect}
      />,
    );
    const bar = screen.getByRole('button', { name: '10 to 20 m: 2 flights. Show them as traces.' });
    fireEvent.click(bar);
    expect(onSelect).toHaveBeenCalledWith(0);
    fireEvent.keyDown(screen.getByRole('button', { name: /20 to 30 m: 1 flight\./ }), {
      key: 'Enter',
    });
    expect(onSelect).toHaveBeenLastCalledWith(1);
    fireEvent.pointerEnter(bar);
    expect(onHover).toHaveBeenCalledWith(0);
    rerender(
      <Histogram
        title="Offset"
        bins={bins}
        binLabel={(b) => `${b.lo} to ${b.hi} m`}
        tickLabel={String}
        hovered={0}
        onHover={onHover}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByText('10 to 20 m: 2 flights — click to show them as traces')).toBeTruthy();
  });
});

describe('analysis state in the URL', () => {
  const gate: Gate = { a: at(-400, -1000), b: at(400, -1000), direction: 'rtl' };

  it('round-trips gates, the axis, and a selected gate bin', () => {
    const state = {
      filters: {
        ...emptyFilters(),
        through: {
          ...gate,
          pass: 'first' as const,
          offsetMin: 59.95,
          offsetMax: 109.95,
          heightMin: null,
          heightMax: null,
        },
      },
      ui: {
        ...DEFAULT_UI,
        mode: 'gates' as const,
        axis: 'rwy29',
        halfWidthM: 500,
        pass: 'first' as const,
        landing: false,
        gates: [gate, { a: at(0, 0), b: at(0, 500), direction: 'any' as const }],
      },
    };
    const qs = serialiseState(state);
    expect(qs).toContain('gate=');
    const back = parseState(qs);
    expect(back.explicit).toBe(true);
    expect(back.state.ui.gates).toHaveLength(2);
    expect(back.state.ui.gates[0]!.direction).toBe('rtl');
    expect(back.state.ui.gates[0]!.a.lat).toBeCloseTo(gate.a.lat, 6);
    expect(back.state.ui).toMatchObject({
      mode: 'gates',
      axis: 'rwy29',
      halfWidthM: 500,
      pass: 'first',
      landing: false,
    });
    expect(back.state.filters.through).toMatchObject({
      pass: 'first',
      direction: 'rtl',
      offsetMin: 59.95,
      offsetMax: 109.95,
      heightMin: null,
    });
  });

  it('drops malformed gates and axes', () => {
    const { state } = parseState(
      'gate=1,2,3&gate=51.7,-2.9,51.7,-2.9&gate=51.7,-2.9,51.71,-2.9,sideways&axis=runway',
    );
    expect(state.ui.gates).toEqual([]);
    expect(state.ui.axis).toBeNull();
    expect(parseState('axis=51.7,-2.9,51.71,-2.9').state.ui.axis).toBe('51.7,-2.9,51.71,-2.9');
  });

  it('builds corridor and gate queries with the API names', () => {
    const f = { ...emptyFilters(), classes: ['glider' as const] };
    const c = new URLSearchParams(
      corridorQuery(f, { ...DEFAULT_UI, landing: false, halfWidthM: 500 }, 'rwy29'),
    );
    expect(c.get('axis')).toBe('rwy29');
    expect(c.get('halfWidth')).toBe('500');
    expect(c.get('endBelow')).toBe('off');
    expect(c.get('class')).toBe('glider');
    const drawn = new URLSearchParams(
      corridorQuery(f, { ...DEFAULT_UI, landing: false }, '51.7,-2.9,51.71,-2.9'),
    );
    expect(drawn.has('endBelow')).toBe(false);
    const g = new URLSearchParams(gateQuery(f, gate, 'first'));
    expect(g.get('direction')).toBe('rtl');
    expect(g.get('pass')).toBe('first');
    expect(g.get('gate')!.split(',')).toHaveLength(4);
  });

  it('names the gate selection as a removable chip, relaxed first when nothing matches', () => {
    const through = {
      ...gate,
      pass: 'last' as const,
      offsetMin: -50.05,
      offsetMax: 49.95,
      heightMin: null,
      heightMax: null,
    };
    const f = { ...emptyFilters(), through, launch: ['winch'] };
    const labels = describeFilters(f, META, 'ft', [gate]).map((a) => a.label);
    expect(labels).toContain('Crosses gate 1, −50 to 50 m from its centre');
    const height = {
      ...through,
      offsetMin: null,
      offsetMax: null,
      heightMin: null,
      heightMax: 30.45,
    };
    expect(
      describeFilters({ ...emptyFilters(), through: height }, META, 'ft', []).map((a) => a.label),
    ).toEqual(['Crosses a gate, below 100 ft aal']);
    expect(emptyState(f, META, 'ft', [gate]).actions[0]!.key).toBe('through');
  });
});
