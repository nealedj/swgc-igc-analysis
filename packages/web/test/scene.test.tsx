import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeEnu, type DecodedTrace } from '@swgc/core';
import { SceneControls, type SceneControlsProps } from '../src/components/SceneControls.tsx';
import { modeExplanation } from '../src/map/modes.ts';
import { representatives, representativeWidth, shapeVector } from '../src/scene/representatives.ts';
import {
  APPROACH_CAMERA_DISTANCE_M,
  approachShot,
  CIRCUIT_HEIGHT_M,
  clampExaggeration,
  curtainGeometry,
  EYE_HEIGHT_M,
  groundShot,
  MAX_PITCH_3D,
  volumeTopAmslM,
  type CameraShot,
} from '../src/scene/scene.ts';
import type { AxisPreset } from '../src/state/api.ts';
import { fillGaps, packTrace, type PackedPath } from '../src/state/packTraces.ts';
import { DEFAULT_UI, emptyFilters, parseState, serialiseState } from '../src/state/url.ts';

afterEach(cleanup);

const FIELD = { lat: 51.719348, lon: -2.848748 };
const RUNWAY_CENTRE = { lat: 51.719397, lon: -2.8474597 };
const RWY28: AxisPreset = {
  id: 'rwy28',
  designator: '28',
  landingBearingDeg: 287,
  usage: 0.83,
  label: 'Runway 28 final approach',
  centre: RUNWAY_CENTRE,
  a: { lat: 51.7115063, lon: -2.8059526 },
  b: { lat: 51.7199843, lon: -2.8505526 },
  referenceAlongM: 3000,
};

const path = (
  uuid: string,
  fixes: ReadonlyArray<readonly [number, number, number]>,
): PackedPath => ({
  uuid,
  path: Float32Array.from(fixes.flatMap(([x, y]) => [x, y])),
  xyz: Float32Array.from(fixes.flat()),
  agl: null,
  t: Float64Array.from(fixes, (_, i) => i),
  bbox: [0, 0, 0, 0],
});

/** Where the camera is relative to what it looks at: ground distance, bearing and pitch. */
function geometry(s: CameraShot) {
  const [e, n] = makeEnu(s.to).toEnu(s.from.lat, s.from.lon);
  const ground = Math.hypot(e, n);
  return {
    ground,
    bearingFromTarget: ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360,
    // MapLibre pitch: 0 looking straight down, 90 at the horizon, above 90 looking up.
    pitch: 90 + (Math.atan2(s.toAltM - s.fromAltM, ground) * 180) / Math.PI,
  };
}

describe('3D geometry', () => {
  it('fills altitude gaps between and beyond valid fixes', () => {
    expect([...fillGaps([NaN, 10, NaN, NaN, 40, NaN])!]).toEqual([10, 10, 20, 30, 40, 40]);
    expect(fillGaps([NaN, NaN])).toBeNull();
    const t: DecodedTrace = {
      version: 1,
      flags: 0,
      fixCount: 3,
      firstUtc: 0,
      bbox: { minLat: 51.72, minLon: -2.85, maxLat: 51.74, maxLon: -2.83 },
      lat: Float64Array.of(51.72, 51.73, 51.74),
      lon: Float64Array.of(-2.85, -2.84, -2.83),
      altAmslM: Float32Array.of(NaN, 100, 200),
      altAglFieldM: Float32Array.of(NaN, 74, 174),
      tEpochS: Float64Array.of(0, 4, 8),
    };
    const packed = packTrace('f', t, FIELD);
    expect(packed.xyz).toHaveLength(9);
    expect(packed.xyz![2]).toBe(100);
    expect(packed.xyz![8]).toBe(200);
    expect(packed.xyz![3]).toBeCloseTo(-2.84 - FIELD.lon, 6);
    expect(
      packTrace('g', { ...t, altAmslM: Float32Array.of(NaN, NaN, NaN) }, FIELD).xyz,
    ).toBeNull();
  });

  it('drops a closed curtain quad from every moving segment to the floor', () => {
    const p = path('f', [
      [0, 0, 100],
      [0, 0, 120], // stationary: no wall
      [0.001, 0, 150],
      [0.002, 0.001, 160],
    ]);
    const c = curtainGeometry([p], () => [1, 2, 3, 4]);
    expect(c.length).toBe(2);
    expect([...c.startIndices]).toEqual([0, 5, 10]);
    const vertex = (i: number) => [...c.positions.subarray(3 * i, 3 * i + 3)];
    expect(vertex(0)).toEqual([0, 0, 120]);
    expect(vertex(1)[2]).toBe(150);
    expect(vertex(2)).toEqual([expect.closeTo(0.001, 6), 0, 0]);
    expect(vertex(4)).toEqual(vertex(0));
    expect([...c.colors.subarray(36, 40)]).toEqual([1, 2, 3, 4]);
    expect(curtainGeometry([{ ...p, xyz: null }], () => [0, 0, 0, 0]).length).toBe(0);
  });

  it('exaggerates in half steps between 1 and 5, and tops the proximity volume at the ceiling', () => {
    expect([0, 2.3, 7, NaN].map(clampExaggeration)).toEqual([1, 2.5, 5, 1]);
    expect(volumeTopAmslM(150, 'field', 26)).toBe(176);
    expect(volumeTopAmslM(300, 'amsl', 26)).toBe(300);
    expect(volumeTopAmslM(null, 'field', 26)).toBeNull();
  });
});

describe('camera presets', () => {
  it('sits on the extended centreline behind the approach, at circuit height', () => {
    const s = approachShot(RWY28, 26);
    expect(s.to).toEqual(RWY28.centre);
    const g = geometry(s);
    expect(g.ground).toBeCloseTo(APPROACH_CAMERA_DISTANCE_M, 0);
    // Landing on 287°, so the camera is out on 107°, looking back along the approach.
    expect(g.bearingFromTarget).toBeCloseTo(107, 1);
    expect(s.fromAltM).toBe(26 + CIRCUIT_HEIGHT_M);
    expect(s.toAltM).toBe(26);
    expect(g.pitch).toBeGreaterThan(80);
    expect(g.pitch).toBeLessThan(MAX_PITCH_3D);
  });

  it('stands at the ground point and looks at traffic over the field, never far above the horizon', () => {
    const far = makeEnu(FIELD).fromEnu(0, 3000);
    const s = groundShot(far, 60, FIELD, 26, RWY28);
    expect(s.from).toEqual(far);
    expect(s.fromAltM).toBeCloseTo(60 + EYE_HEIGHT_M, 6);
    expect(s.to).toEqual(FIELD);
    expect(s.toAltM).toBe(26 + 150);

    const near = makeEnu(FIELD).fromEnu(-600, 0);
    expect(geometry(groundShot(near, 26, FIELD, 26, RWY28)).pitch).toBeCloseTo(MAX_PITCH_3D, 6);

    // Standing on the field, it looks out along the busiest approach instead.
    const onField = makeEnu(FIELD).fromEnu(50, 50);
    expect(groundShot(onField, 25, FIELD, 26, RWY28).to).toEqual(RWY28.a);
    expect(groundShot(onField, 25, FIELD, 26, null).to).toEqual(FIELD);
  });
});

describe('representative tracks', () => {
  /** Circuits from the field, clockwise (`side` 1) or anticlockwise (−1), with a little scatter. */
  const circuit = (uuid: string, side: 1 | -1, jitter: number): PackedPath => {
    const fixes: Array<[number, number, number]> = [];
    for (let i = 0; i <= 40; i++) {
      const t = (i / 40) * 2 * Math.PI;
      const wobble = 0.0004 * Math.sin(jitter * 7.3 + i);
      fixes.push([
        0.02 * (Math.cos(t) - 1) + wobble,
        side * 0.012 * Math.sin(t),
        30 + 250 * Math.sin(t / 2),
      ]);
    }
    return path(uuid, fixes);
  };

  it('separates left- and right-hand circuits and weights each by its members', () => {
    const left = Array.from({ length: 30 }, (_, i) => circuit(`l${i}`, 1, i));
    const right = Array.from({ length: 10 }, (_, i) => circuit(`r${i}`, -1, i + 100));
    const paths = [...right.slice(0, 5), ...left, ...right.slice(5)];
    const sample = representatives(paths, new Uint8Array(paths.length), 2, FIELD.lat);
    const reps = sample.representatives;
    expect(reps.map((r) => r.members.length)).toEqual([30, 10]);
    expect(sample.unusual).toEqual([]);
    const side = (i: number) => paths[i]!.uuid[0];
    for (const r of reps) {
      expect(new Set(r.members.map(side)).size).toBe(1);
      expect(r.members).toContain(r.index);
    }
    expect(representatives(paths, new Uint8Array(paths.length), 2, FIELD.lat)).toEqual(sample);
  });

  it('leaves out unusual flights in a large set rather than spend representatives on them', () => {
    const left = Array.from({ length: 300 }, (_, i) => circuit(`l${i}`, 1, i));
    const right = Array.from({ length: 100 }, (_, i) => circuit(`r${i}`, -1, i + 1000));
    // Three traces whose GNSS jumps out 100+ km mid-flight, each in a different direction.
    const wild = [0, 1, 2].map((d) => {
      const c = circuit(`w${d}`, 1, 5000 + d);
      c.xyz![60] = [2, -2, 0][d]!;
      c.xyz![61] = [0, 1, -1.5][d]!;
      return c;
    });
    const paths = [
      ...left.slice(0, 150),
      wild[0]!,
      ...right,
      wild[1]!,
      ...left.slice(150),
      wild[2]!,
    ];
    const { representatives: reps, unusual } = representatives(
      paths,
      new Uint8Array(paths.length),
      4,
      FIELD.lat,
    );
    expect(unusual.map((i) => paths[i]!.uuid)).toEqual(['w0', 'w1', 'w2']);
    expect(reps).toHaveLength(4);
    expect(reps.reduce((a, r) => a + r.members.length, 0)).toBe(400);
    for (const r of reps) expect(new Set(r.members.map((i) => paths[i]!.uuid[0])).size).toBe(1);
  });

  it('keeps each colour group’s share of the sample, and every flight when there are few', () => {
    const paths = Array.from({ length: 40 }, (_, i) => circuit(`f${i}`, i % 2 ? 1 : -1, i));
    const groups = Uint8Array.from(paths, (_, i) => (i < 30 ? 0 : 1));
    const reps = representatives(paths, groups, 8, FIELD.lat).representatives;
    const repsIn = (g: number) => reps.filter((r) => groups[r.index] === g);
    expect(repsIn(0)).toHaveLength(6);
    expect(repsIn(1)).toHaveLength(2);
    for (const r of reps) expect(new Set(r.members.map((m) => groups[m])).size).toBe(1);
    expect(reps.reduce((a, r) => a + r.members.length, 0)).toBe(40);

    const few = representatives(paths.slice(0, 3), groups, 24, FIELD.lat);
    expect(few.representatives.map((r) => r.members)).toEqual([[0], [1], [2]]);
    expect(shapeVector({ ...paths[0]!, xyz: null }, FIELD.lat)).toBeNull();
    expect(representativeWidth(40, 40)).toBeGreaterThan(representativeWidth(10, 40));
  });

  it('says how many tracks stand in for the result set', () => {
    expect(modeExplanation('density', 412, true, { sampled: 24 })).toBe(
      'Showing 24 representative tracks in 3D — 412 flights match',
    );
    expect(modeExplanation('density', 1162, true, { sampled: 24, unusual: 24 })).toBe(
      'Showing 24 representative tracks in 3D — 1,162 flights match (24 flights with unusual tracks left out)',
    );
    expect(modeExplanation('traces', 18, false, { sampled: null })).toBe(
      'Showing individual traces in 3D — 18 flights match, chosen manually',
    );
  });
});

describe('3D state in the URL', () => {
  it('round-trips the scene, exaggeration, curtains and a tilted camera', () => {
    const ui = {
      ...DEFAULT_UI,
      scene: '3d' as const,
      exaggeration: 2.5,
      curtains: false,
      view: { lat: 51.7, lon: -2.8, zoom: 13.25, pitch: 72.5, bearing: -40 },
    };
    const qs = serialiseState({ filters: emptyFilters(), ui });
    expect(qs).toContain('scene=3d');
    expect(qs).toContain('exag=2.5');
    expect(qs).toContain('curtains=0');
    expect(qs).toContain('view=51.7,-2.8,13.25,72.5,-40');
    expect(parseState(qs).state.ui).toEqual(ui);

    const flat = serialiseState({
      filters: emptyFilters(),
      ui: { ...DEFAULT_UI, view: { lat: 51.7, lon: -2.8, zoom: 12, pitch: 0, bearing: 0 } },
    });
    expect(new URLSearchParams(flat).get('view')).toBe('51.7,-2.8,12');
    expect(flat).not.toMatch(/scene|exag|curtains/);
  });

  it('drops or clamps nonsense', () => {
    const { ui } = parseState('scene=4d&exag=9&curtains=maybe&view=51,-2,12,120,10').state;
    expect(ui.scene).toBe('2d');
    expect(ui.exaggeration).toBe(5);
    expect(ui.curtains).toBe(true);
    expect(ui.view).toEqual({ lat: 51, lon: -2, zoom: 12, pitch: MAX_PITCH_3D, bearing: 10 });
  });
});

describe('SceneControls', () => {
  const props = (over: Partial<SceneControlsProps> = {}): SceneControlsProps => ({
    scene: '2d',
    wants3d: false,
    available: true,
    exaggeration: 1,
    curtains: true,
    curtainNote: null,
    presets: [RWY28],
    pickingViewpoint: false,
    basemap: 'chart',
    onBasemap: vi.fn(),
    onScene: vi.fn(),
    onExaggeration: vi.fn(),
    onCurtains: vi.fn(),
    onOverhead: vi.fn(),
    onApproach: vi.fn(),
    onToggleGroundView: vi.fn(),
    ...over,
  });

  it('switches to 3D, and offers cameras and exaggeration only there', () => {
    const p = props();
    render(<SceneControls {...p} />);
    expect(screen.queryByRole('button', { name: 'Final 28' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    expect(p.onScene).toHaveBeenCalledWith('3d');
  });

  it('labels the exaggeration with its value and runs the camera presets', () => {
    const p = props({
      scene: '3d',
      exaggeration: 2.5,
      curtainNote: 'Pin a flight to see its curtain.',
    });
    render(<SceneControls {...p} />);
    const slider = screen.getByRole('slider', { name: /vertical exaggeration/i });
    expect(slider.getAttribute('aria-valuetext')).toBe('Heights ×2.5');
    expect(screen.getByText('2.5×')).toBeTruthy();
    fireEvent.change(slider, { target: { value: '3' } });
    expect(p.onExaggeration).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole('button', { name: 'Final 28' }));
    expect(p.onApproach).toHaveBeenCalledWith(RWY28);
    fireEvent.click(screen.getByRole('button', { name: 'Ground view…' }));
    expect(p.onToggleGroundView).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Curtains' }));
    expect(p.onCurtains).toHaveBeenCalledWith(false);
    expect(screen.getByText('Pin a flight to see its curtain.')).toBeTruthy();
  });

  it('switches the base map in 2D and 3D alike', () => {
    const p = props({ basemap: 'chart' });
    render(<SceneControls {...p} />);
    const group = screen.getByRole('group', { name: 'Base map' });
    expect(group.querySelector('[aria-pressed="true"]')?.textContent).toBe('Chart');
    fireEvent.click(screen.getByRole('button', { name: 'Satellite' }));
    expect(p.onBasemap).toHaveBeenCalledWith('satellite');
    expect(parseState('basemap=satellite').state.ui.basemap).toBe('satellite');
    expect(parseState('basemap=google').state.ui.basemap).toBe('chart');
  });

  it('explains why 3D is unavailable in the 2D analyses', () => {
    render(<SceneControls {...props({ available: false, wants3d: true })} />);
    expect((screen.getByRole('button', { name: '3D' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/corridor and gates are 2D analyses/i)).toBeTruthy();
  });
});
