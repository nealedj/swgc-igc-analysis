import { describe, expect, it } from 'vitest';
import { decodeTrace, encodeBundle, encodeTrace } from '@swgc/core';
import { emptyState, describeFilters } from '../src/filters/describe.ts';
import { additiveAlpha, chooseMode, modeExplanation, tracesNeedWarning } from '../src/map/modes.ts';
import {
  formatDistance,
  formatDuration,
  formatHeight,
  fromMetres,
  toMetres,
} from '../src/state/format.ts';
import { packTrace } from '../src/state/packTraces.ts';
import { chunk, lodForZoom, TraceStore } from '../src/state/traces.ts';
import {
  apiQuery,
  DEFAULT_UI,
  defaultFilters,
  emptyFilters,
  latestSeason,
  loginUrl,
  parseState,
  serialiseState,
  type AppState,
} from '../src/state/url.ts';
import { META } from './fixtures.ts';

describe('formatHeight', () => {
  it('always carries units and datum', () => {
    expect(formatHeight(100, 'aal', 'ft')).toBe('330 ft aal');
    expect(formatHeight(1000, 'amsl', 'ft')).toBe('3,280 ft amsl');
    expect(formatHeight(100.4, 'amsl', 'm')).toBe('100 m amsl');
    expect(formatHeight(null, 'aal', 'ft')).toBe('— ft aal');
    expect(formatHeight(Number.NaN, 'amsl', 'm')).toBe('— m amsl');
    for (const m of [-12, 0, 7.5, 305, 2400, null]) {
      for (const units of ['ft', 'm'] as const) {
        for (const datum of ['aal', 'amsl'] as const) {
          expect(formatHeight(m, datum, units)).toMatch(new RegExp(` ${units} ${datum}$`));
        }
      }
    }
  });

  it('converts both ways', () => {
    expect(toMetres(fromMetres(123.4, 'ft'), 'ft')).toBeCloseTo(123.4, 9);
    expect(fromMetres(304.8, 'ft')).toBeCloseTo(1000, 9);
    expect(toMetres(50, 'm')).toBe(50);
  });

  it('formats distances and durations', () => {
    expect(formatDistance(950)).toBe('950 m');
    expect(formatDistance(1450)).toBe('1.4 km');
    expect(formatDistance(12_500)).toBe('13 km');
    expect(formatDuration(92)).toBe('1 h 32 min');
    expect(formatDuration(9)).toBe('9 min');
  });
});

describe('URL state', () => {
  const full: AppState = {
    filters: {
      classes: ['glider', 'tug'],
      registrations: ['G-CLPX'],
      pilots: [7, 12],
      includeP2: true,
      training: 'yes',
      from: '2026-05-01',
      to: '2026-05-31',
      launch: ['winch'],
      site: 'Usk',
      home: false,
      durationMin: 5,
      durationMax: 90,
      heightMin: 304.8,
      heightMax: 609.6,
      datum: 'field',
      near: { lat: 51.713, lon: -2.842 },
      radiusM: 750,
      ceilingM: 152.4,
      includeUncalibrated: true,
      through: {
        a: { lat: 51.71, lon: -2.84 },
        b: { lat: 51.72, lon: -2.83 },
        direction: 'ltr',
        pass: 'first',
        offsetMin: -50.05,
        offsetMax: 49.95,
        heightMin: 30.45,
        heightMax: null,
      },
    },
    ui: {
      mode: 'traces',
      density: 'additive',
      colour: 'class',
      pin: 'abc-123',
      units: 'm',
      anon: true,
      view: { lat: 51.71, lon: -2.84, zoom: 12.5, pitch: 72.5, bearing: -40 },
      axis: 'rwy29',
      halfWidthM: 500,
      pass: 'first',
      landing: false,
      gates: [{ a: { lat: 51.7, lon: -2.9 }, b: { lat: 51.71, lon: -2.9 }, direction: 'any' }],
      scene: '3d',
      exaggeration: 2.5,
      curtains: false,
      basemap: 'satellite',
    },
  };

  it('round-trips every field', () => {
    const { state, explicit } = parseState(serialiseState(full));
    expect(explicit).toBe(true);
    expect(state).toEqual(full);
  });

  it('marks a bare URL as not explicit, and defaults to the latest season without the tug', () => {
    const { state, explicit } = parseState('');
    expect(explicit).toBe(false);
    expect(state.ui).toEqual(DEFAULT_UI);
    const season = latestSeason(META.dateBounds);
    expect(season).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    const defaults = defaultFilters(season);
    expect(defaults).toMatchObject({
      classes: ['glider', 'motorglider'],
      home: true,
      from: '2026-01-01',
    });
    // Once written, a cleared filter set stays explicit: training is always in the URL.
    expect(parseState(serialiseState({ filters: emptyFilters(), ui: DEFAULT_UI })).explicit).toBe(
      true,
    );
  });

  it('drops invalid values instead of failing', () => {
    const { state } = parseState(
      'class=helicopter,tug&from=yesterday&near=91,0&radius=abc&mode=3d&units=furlongs',
    );
    expect(state.filters.classes).toEqual(['tug']);
    expect(state.filters.from).toBeNull();
    expect(state.filters.near).toBeNull();
    expect(state.filters.radiusM).toBe(500);
    expect(state.ui.mode).toBe('auto');
    expect(state.ui.units).toBe('ft');
  });

  it('logs in and returns to the same view with names shown', () => {
    expect(full.ui.anon).toBe(true);
    const url = new URL(loginUrl(full), 'https://example.org');
    expect(url.pathname).toBe('/login');
    expect(parseState(url.search).state).toEqual({ ...full, ui: { ...full.ui, anon: false } });
  });

  it('builds the API query with the API names and nothing UI-only', () => {
    const q = new URLSearchParams(apiQuery(full.filters, true));
    expect(q.get('class')).toBe('glider,tug');
    expect(q.get('near')).toBe('51.713,-2.842');
    expect(q.get('radius')).toBe('750');
    expect(q.get('ceiling')).toBe('152.4');
    expect(q.get('datum')).toBe('field');
    expect(q.get('anonymise')).toBe('true');
    expect(q.get('through')).toBe('51.71,-2.84,51.72,-2.83');
    expect(q.get('throughHeightMin')).toBe('30.45');
    for (const k of [
      'mode',
      'units',
      'pin',
      'view',
      'density',
      'colour',
      'axis',
      'gate',
      'pass',
      'scene',
      'exag',
      'curtains',
      'basemap',
    ])
      expect(q.has(k)).toBe(false);

    const plain = new URLSearchParams(apiQuery(emptyFilters(), false));
    expect([...plain.keys()]).toEqual([]);
    const noPoint = new URLSearchParams(
      apiQuery({ ...emptyFilters(), radiusM: 900, ceilingM: 100 }, false),
    );
    expect(noPoint.has('radius') || noPoint.has('ceiling') || noPoint.has('datum')).toBe(false);
  });
});

describe('modes', () => {
  it('chooses traces up to 30, density above 50, and holds in between', () => {
    expect(chooseMode(0, 'density')).toBe('traces');
    expect(chooseMode(30, 'density')).toBe('traces');
    expect(chooseMode(40, 'density')).toBe('density');
    expect(chooseMode(40, 'traces')).toBe('traces');
    expect(chooseMode(51, 'traces')).toBe('density');
  });

  it('explains itself and warns before an unreadable mat', () => {
    expect(modeExplanation('density', 412, true)).toBe('Showing density — 412 flights match');
    expect(modeExplanation('traces', 1, false)).toBe(
      'Showing individual traces — 1 flight match, chosen manually',
    );
    expect(tracesNeedWarning(30)).toBe(false);
    expect(tracesNeedWarning(31)).toBe(true);
  });

  it('scales additive alpha with the count', () => {
    expect(additiveAlpha(1)).toBe(0.5);
    expect(additiveAlpha(60)).toBeCloseTo(0.05);
    expect(additiveAlpha(10_000)).toBe(0.02);
  });
});

function trace(n: number, lat0 = 51.7, lon0 = -2.85) {
  return encodeTrace({
    tEpochS: Array.from({ length: n }, (_, i) => 1_780_000_000 + i * 4),
    lat: Array.from({ length: n }, (_, i) => lat0 + i * 1e-4),
    lon: Array.from({ length: n }, (_, i) => lon0 - i * 2e-4),
    altAmslM: Array.from({ length: n }, (_, i) => 26 + i),
    altAglFieldM: Array.from({ length: n }, (_, i) => i),
  });
}

describe('traces', () => {
  it('picks a level of detail from zoom and set size', () => {
    expect(lodForZoom(8, 2000)).toBe(3);
    expect(lodForZoom(11, 2000)).toBe(2);
    expect(lodForZoom(13, 20)).toBe(1);
    expect(lodForZoom(15, 20)).toBe(0);
    expect(lodForZoom(15, 101)).toBe(1);
  });

  it('chunks', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(() => chunk([1], 0)).toThrow();
  });

  it('fetches in chunks the API accepts, caches, and refetches re-derived traces', async () => {
    const requests: Array<{ ids: string[]; lod: number }> = [];
    const store = new TraceStore(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { ids: string[]; lod: number };
      requests.push(body);
      const bundle = encodeBundle(body.ids.map((id) => (id === 'missing' ? null : trace(5))));
      return new Response(bundle as Uint8Array<ArrayBuffer>);
    });
    const refs = ['a', 'b', 'c', 'missing'].map((uuid) => ({ uuid, derivedAt: 't1' }));
    const first = await store.load(refs, 0, [3, 300, 1000, 1000]);
    expect(requests.map((r) => r.ids.length)).toEqual([3, 1]);
    expect(first.get('a')?.fixCount).toBe(5);
    expect(first.get('missing')).toBeNull();

    await store.load(refs, 0, [3, 300, 1000, 1000]);
    expect(requests).toHaveLength(2);
    await store.load([{ uuid: 'b', derivedAt: 't2' }], 0, [3, 300, 1000, 1000]);
    expect(requests.at(-1)).toEqual({ ids: ['b'], lod: 0 });
  });

  it('surfaces the server message on failure', async () => {
    const store = new TraceStore(async () =>
      Response.json({ error: 'too-many-traces', message: 'Requested 101 traces' }, { status: 400 }),
    );
    await expect(store.load([{ uuid: 'a', derivedAt: 't' }], 0, [100])).rejects.toThrow(
      'Requested 101 traces',
    );
  });

  it('packs offsets from the airfield in float32 without losing precision', () => {
    const t = decodeTrace(trace(50));
    const origin = { lat: 51.719348, lon: -2.848748 };
    const packed = packTrace('x', t, origin);
    expect(packed.path).toHaveLength(100);
    for (let i = 0; i < t.fixCount; i++) {
      expect(origin.lon + packed.path[2 * i]!).toBeCloseTo(t.lon[i]!, 6);
      expect(origin.lat + packed.path[2 * i + 1]!).toBeCloseTo(t.lat[i]!, 6);
    }
    expect(packed.bbox[0]).toBeCloseTo(-2.85 - 49 * 2e-4, 6);
    expect(packed.bbox[3]).toBeCloseTo(51.7 + 49 * 1e-4, 6);
  });
});

describe('filter descriptions and empty states', () => {
  it('labels heights with units and datum', () => {
    const labels = describeFilters(
      {
        ...emptyFilters(),
        heightMin: 304.8,
        datum: 'field',
        near: { lat: 51.7, lon: -2.8 },
        ceilingM: 152.4,
      },
      META,
      'ft',
    ).map((a) => a.label);
    expect(labels).toContain('Max height ≥ 1,000 ft aal');
    expect(labels).toContain('Within 500 m of point below 500 ft aal');
  });

  it('suggests relaxing the most restrictive filters first', () => {
    const s = emptyState(
      {
        ...defaultFilters({ from: '2026-07-01', to: '2026-07-14' }),
        launch: ['winch'],
        near: { lat: 51.7, lon: -2.8 },
      },
      META,
      'ft',
    );
    expect(s.message).toBe(
      'No flights match these filters. Try clear the point, all dates or any launch.',
    );
    expect(s.actions.map((a) => a.key)).toEqual(['near', 'dates', 'launch']);
    expect(emptyState(emptyFilters(), META, 'ft').actions).toEqual([]);
    // An empty database is not a filter problem: say so instead of suggesting filters to remove.
    const none = emptyState(
      { ...emptyFilters(), home: true },
      { ...META, counts: { ...META.counts, flights: 0 } },
      'ft',
    );
    expect(none.actions).toEqual([]);
    expect(none.message).toMatch(/no flights at all.*DATA_DIR/);
  });
});
