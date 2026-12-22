import { clampExaggeration, MAX_PITCH_3D } from '../scene/scene.ts';
import type { Units } from './format.ts';

export const AIRCRAFT_CLASSES = ['glider', 'motorglider', 'tug'] as const;
export type AircraftClass = (typeof AIRCRAFT_CLASSES)[number];

export interface LatLon {
  lat: number;
  lon: number;
}

/** A line from A to B: a corridor axis or a gate. */
export interface Segment {
  a: LatLon;
  b: LatLon;
}

export type PassChoice = 'first' | 'last';
/** `ltr`: from the left of A→B to its right, facing from A towards B. */
export type CrossingDirection = 'any' | 'ltr' | 'rtl';

export interface Gate extends Segment {
  direction: CrossingDirection;
}

/** "Crosses this gate while airborne", optionally within an offset or height range (a histogram bin). */
export interface Through extends Gate {
  pass: PassChoice;
  /** Metres from the gate midpoint, positive towards B. Min inclusive, max exclusive. */
  offsetMin: number | null;
  offsetMax: number | null;
  /** Metres above the field datum. Min inclusive, max exclusive. */
  heightMin: number | null;
  heightMax: number | null;
}

/** Filter state. Heights are metres, in `datum`, exactly as the API takes them. */
export interface Filters {
  classes: AircraftClass[];
  registrations: string[];
  pilots: number[];
  includeP2: boolean;
  training: 'all' | 'yes' | 'no';
  from: string | null;
  to: string | null;
  launch: string[];
  site: string | null;
  home: boolean | null;
  durationMin: number | null;
  durationMax: number | null;
  heightMin: number | null;
  heightMax: number | null;
  datum: 'amsl' | 'field';
  near: LatLon | null;
  radiusM: number;
  ceilingM: number | null;
  includeUncalibrated: boolean;
  through: Through | null;
}

export type Mode = 'auto' | 'density' | 'traces' | 'corridor' | 'gates';
export type DensityKind = 'accumulate' | 'additive';
export type ColourBy = 'launch' | 'class' | 'none';

export type SceneDim = '2d' | '3d';

export interface View {
  lat: number;
  lon: number;
  zoom: number;
  /** Degrees from straight down; 0 in 2D. */
  pitch: number;
  bearing: number;
}

export interface Ui {
  mode: Mode;
  density: DensityKind;
  colour: ColourBy;
  pin: string | null;
  units: Units;
  anon: boolean;
  view: View | null;
  /** Corridor axis: a runway preset id (`rwy29`), a drawn `lat,lon,lat,lon`, or null for the busiest runway. */
  axis: string | null;
  halfWidthM: number;
  /** Which pass a flight contributes to a corridor or gate when it flies it more than once. */
  pass: PassChoice;
  /** Runway axes: count only passes that end in a landing. */
  landing: boolean;
  gates: Gate[];
  /** 2D map, or the 3D scene with terrain (traces and density only). */
  scene: SceneDim;
  /** Vertical exaggeration of terrain and tracks in 3D, 1–5. */
  exaggeration: number;
  /** Curtains from each track to the ground in 3D. */
  curtains: boolean;
  /** The ground under the traces. */
  basemap: Basemap;
}

/** The faint chart (traces first), full-colour OpenStreetMap, or aerial imagery. */
export type Basemap = 'chart' | 'map' | 'satellite';

export interface AppState {
  filters: Filters;
  ui: Ui;
}

export const DEFAULT_RADIUS_M = 500;
export const DEFAULT_HALF_WIDTH_M = 750;
export const MAX_GATES = 4;

export function emptyFilters(): Filters {
  return {
    classes: [],
    registrations: [],
    pilots: [],
    includeP2: false,
    training: 'all',
    from: null,
    to: null,
    launch: [],
    site: null,
    home: null,
    durationMin: null,
    durationMax: null,
    heightMin: null,
    heightMax: null,
    datum: 'amsl',
    near: null,
    radiusM: DEFAULT_RADIUS_M,
    ceilingM: null,
    includeUncalibrated: false,
    through: null,
  };
}

/**
 * The landing view: the latest season's home flights in gliders and motorgliders. The tug
 * flies several times the movements of any glider and would dominate density (BRIEF §17.3),
 * so it starts filtered out — visibly, as a chip.
 */
export function defaultFilters(season: { from: string; to: string } | null): Filters {
  return {
    ...emptyFilters(),
    classes: ['glider', 'motorglider'],
    home: true,
    from: season?.from ?? null,
    to: season?.to ?? null,
  };
}

export const DEFAULT_UI: Ui = {
  mode: 'auto',
  density: 'accumulate',
  colour: 'none',
  pin: null,
  units: 'ft',
  anon: false,
  view: null,
  axis: null,
  halfWidthM: DEFAULT_HALF_WIDTH_M,
  pass: 'last',
  landing: true,
  gates: [],
  scene: '2d',
  exaggeration: 1,
  curtains: true,
  basemap: 'chart',
};

/** The calendar year of the most recent flight. */
export function latestSeason(
  bounds: { first: string; last: string } | null,
): { from: string; to: string } | null {
  if (!bounds) return null;
  const year = bounds.last.slice(0, 4);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

/** Keys that mark a URL as carrying explicit filters. `training` is always written. */
const FILTER_KEYS = [
  'class',
  'registration',
  'pilot',
  'training',
  'from',
  'to',
  'launch',
  'site',
  'home',
  'durationMin',
  'durationMax',
  'heightMin',
  'heightMax',
  'near',
  'through',
];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRESET_AXIS = /^rwy\d{2}$/;

function list(p: URLSearchParams, key: string): string[] {
  return p
    .getAll(key)
    .flatMap((v) => v.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

function num(p: URLSearchParams, key: string): number | null {
  const raw = p.get(key);
  if (raw === null || raw.trim() === '') return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

function bool(p: URLSearchParams, key: string): boolean | null {
  const raw = p.get(key);
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return null;
}

function oneOf<T extends string>(raw: string | null, values: readonly T[], fallback: T): T {
  return values.includes(raw as T) ? (raw as T) : fallback;
}

const validLatLon = (p: LatLon): boolean =>
  Number.isFinite(p.lat) &&
  Number.isFinite(p.lon) &&
  Math.abs(p.lat) <= 90 &&
  Math.abs(p.lon) <= 180;

function latLon(raw: string | null): LatLon | null {
  if (!raw) return null;
  const [lat, lon] = raw.split(',').map(Number);
  if (lat === undefined || lon === undefined) return null;
  const p = { lat, lon };
  return validLatLon(p) ? p : null;
}

/** `lat,lon,lat,lon` → a segment with two distinct, valid ends. */
export function parseSegment(raw: string | null | undefined): Segment | null {
  if (!raw) return null;
  const v = raw.split(',').map((s) => Number(s.trim()));
  if (v.length !== 4) return null;
  const a = { lat: v[0]!, lon: v[1]! };
  const b = { lat: v[2]!, lon: v[3]! };
  if (!validLatLon(a) || !validLatLon(b) || (a.lat === b.lat && a.lon === b.lon)) return null;
  return { a, b };
}

const round = (v: number, dp: number): string => String(Number(v.toFixed(dp)));

export function segmentParam(s: Segment): string {
  return [s.a.lat, s.a.lon, s.b.lat, s.b.lon].map((x) => round(x, 6)).join(',');
}

export const sameSegment = (x: Segment, y: Segment): boolean => segmentParam(x) === segmentParam(y);

/** `gate=lat,lon,lat,lon[,ltr|rtl]`. */
function parseGate(raw: string): Gate | null {
  const parts = raw.split(',');
  const direction = parts.length === 5 ? parts.pop()!.trim() : 'any';
  if (direction !== 'any' && direction !== 'ltr' && direction !== 'rtl') return null;
  const seg = parseSegment(parts.join(','));
  return seg && { ...seg, direction };
}

function gateParam(g: Gate): string {
  return g.direction === 'any' ? segmentParam(g) : `${segmentParam(g)},${g.direction}`;
}

/** Whether a corridor axis names a measured runway rather than a drawn line. */
export const isPresetAxis = (axis: string | null): boolean => !!axis && PRESET_AXIS.test(axis);

/**
 * Parse state from a query string. `explicit` is false when the URL carries no filters at all,
 * in which case the caller applies `defaultFilters` once the season is known.
 */
export function parseState(search: string): { state: AppState; explicit: boolean } {
  const p = new URLSearchParams(search);
  const explicit = FILTER_KEYS.some((k) => p.has(k));
  const date = (key: string): string | null => {
    const v = p.get(key);
    return v && ISO_DATE.test(v) ? v : null;
  };
  const view = p.get('view')?.split(',').map(Number);
  const throughSeg = parseSegment(p.get('through'));
  const filters: Filters = {
    classes: list(p, 'class').filter((c): c is AircraftClass =>
      (AIRCRAFT_CLASSES as readonly string[]).includes(c),
    ),
    registrations: list(p, 'registration'),
    pilots: list(p, 'pilot')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0),
    includeP2: bool(p, 'includeP2') ?? false,
    training: oneOf(p.get('training'), ['all', 'yes', 'no'] as const, 'all'),
    from: date('from'),
    to: date('to'),
    launch: list(p, 'launch'),
    site: p.get('site') || null,
    home: bool(p, 'home'),
    durationMin: num(p, 'durationMin'),
    durationMax: num(p, 'durationMax'),
    heightMin: num(p, 'heightMin'),
    heightMax: num(p, 'heightMax'),
    datum: oneOf(p.get('datum'), ['amsl', 'field'] as const, 'amsl'),
    near: latLon(p.get('near')),
    radiusM: num(p, 'radius') ?? DEFAULT_RADIUS_M,
    ceilingM: num(p, 'ceiling'),
    includeUncalibrated: bool(p, 'includeUncalibrated') ?? false,
    through: throughSeg && {
      ...throughSeg,
      pass: oneOf(p.get('throughPass'), ['first', 'last'] as const, 'last'),
      direction: oneOf(p.get('throughDirection'), ['any', 'ltr', 'rtl'] as const, 'any'),
      offsetMin: num(p, 'throughOffsetMin'),
      offsetMax: num(p, 'throughOffsetMax'),
      heightMin: num(p, 'throughHeightMin'),
      heightMax: num(p, 'throughHeightMax'),
    },
  };
  const axis = p.get('axis');
  const ui: Ui = {
    mode: oneOf(p.get('mode'), ['auto', 'density', 'traces', 'corridor', 'gates'] as const, 'auto'),
    density: oneOf(p.get('density'), ['accumulate', 'additive'] as const, 'accumulate'),
    colour: oneOf(p.get('colour'), ['launch', 'class', 'none'] as const, 'none'),
    pin: p.get('pin') || null,
    units: oneOf(p.get('units'), ['ft', 'm'] as const, 'ft'),
    anon: bool(p, 'anon') ?? false,
    view:
      view && (view.length === 3 || view.length === 5) && view.every(Number.isFinite)
        ? {
            lat: view[0]!,
            lon: view[1]!,
            zoom: view[2]!,
            pitch: Math.min(MAX_PITCH_3D, Math.max(0, view[3] ?? 0)),
            bearing: view[4] ?? 0,
          }
        : null,
    axis: axis && (PRESET_AXIS.test(axis) || parseSegment(axis)) ? axis : null,
    halfWidthM: num(p, 'halfWidth') ?? DEFAULT_HALF_WIDTH_M,
    pass: oneOf(p.get('pass'), ['first', 'last'] as const, 'last'),
    landing: bool(p, 'landing') ?? true,
    gates: p
      .getAll('gate')
      .map(parseGate)
      .filter((g): g is Gate => g !== null)
      .slice(0, MAX_GATES),
    scene: oneOf(p.get('scene'), ['2d', '3d'] as const, '2d'),
    exaggeration: clampExaggeration(num(p, 'exag') ?? 1),
    curtains: bool(p, 'curtains') ?? true,
    basemap: oneOf(p.get('basemap'), ['chart', 'map', 'satellite'] as const, 'chart'),
  };
  return { state: { filters, ui }, explicit };
}

function writeFilters(p: URLSearchParams, f: Filters, forApi: boolean): void {
  if (f.classes.length) p.set('class', f.classes.join(','));
  if (f.registrations.length) p.set('registration', f.registrations.join(','));
  if (f.pilots.length) {
    p.set('pilot', f.pilots.join(','));
    if (f.includeP2) p.set('includeP2', 'true');
  }
  if (!forApi || f.training !== 'all') p.set('training', f.training);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.launch.length) p.set('launch', f.launch.join(','));
  if (f.site) p.set('site', f.site);
  if (f.home !== null) p.set('home', String(f.home));
  if (f.durationMin !== null) p.set('durationMin', String(f.durationMin));
  if (f.durationMax !== null) p.set('durationMax', String(f.durationMax));
  if (f.heightMin !== null) p.set('heightMin', round(f.heightMin, 1));
  if (f.heightMax !== null) p.set('heightMax', round(f.heightMax, 1));
  if (f.near) {
    p.set('near', `${round(f.near.lat, 6)},${round(f.near.lon, 6)}`);
    p.set('radius', String(Math.round(f.radiusM)));
    if (f.ceilingM !== null) p.set('ceiling', round(f.ceilingM, 1));
    if (f.includeUncalibrated) p.set('includeUncalibrated', 'true');
  }
  const heightsUsed =
    f.heightMin !== null || f.heightMax !== null || (f.near && f.ceilingM !== null);
  if (heightsUsed || (!forApi && f.datum !== 'amsl')) p.set('datum', f.datum);
  const t = f.through;
  if (t) {
    p.set('through', segmentParam(t));
    if (t.pass !== 'last') p.set('throughPass', t.pass);
    if (t.direction !== 'any') p.set('throughDirection', t.direction);
    if (t.offsetMin !== null) p.set('throughOffsetMin', round(t.offsetMin, 2));
    if (t.offsetMax !== null) p.set('throughOffsetMax', round(t.offsetMax, 2));
    if (t.heightMin !== null) p.set('throughHeightMin', round(t.heightMin, 2));
    if (t.heightMax !== null) p.set('throughHeightMax', round(t.heightMax, 2));
  }
}

const query = (p: URLSearchParams): string => p.toString().replaceAll('%2C', ',');

/** The full shareable state as a query string (no leading "?"). */
export function serialiseState(s: AppState): string {
  const p = new URLSearchParams();
  writeFilters(p, s.filters, false);
  const u = s.ui;
  if (u.mode !== DEFAULT_UI.mode) p.set('mode', u.mode);
  if (u.density !== DEFAULT_UI.density) p.set('density', u.density);
  if (u.colour !== DEFAULT_UI.colour) p.set('colour', u.colour);
  if (u.units !== DEFAULT_UI.units) p.set('units', u.units);
  if (u.anon) p.set('anon', '1');
  if (u.pin) p.set('pin', u.pin);
  if (u.axis) p.set('axis', u.axis);
  if (u.halfWidthM !== DEFAULT_UI.halfWidthM) p.set('halfWidth', String(Math.round(u.halfWidthM)));
  if (u.pass !== DEFAULT_UI.pass) p.set('pass', u.pass);
  if (!u.landing) p.set('landing', '0');
  for (const g of u.gates) p.append('gate', gateParam(g));
  if (u.scene !== DEFAULT_UI.scene) p.set('scene', u.scene);
  if (u.exaggeration !== DEFAULT_UI.exaggeration) p.set('exag', String(u.exaggeration));
  if (!u.curtains) p.set('curtains', '0');
  if (u.basemap !== DEFAULT_UI.basemap) p.set('basemap', u.basemap);
  if (u.view) {
    const v = u.view;
    const turned = round(v.pitch, 1) !== '0' || round(v.bearing, 1) !== '0';
    p.set(
      'view',
      [
        round(v.lat, 5),
        round(v.lon, 5),
        round(v.zoom, 2),
        ...(turned ? [round(v.pitch, 1), round(v.bearing, 1)] : []),
      ].join(','),
    );
  }
  return query(p);
}

/** Where to log in and come back to this view with names shown. */
export function loginUrl(s: AppState): string {
  const qs = serialiseState({ ...s, ui: { ...s.ui, anon: false } });
  return qs ? `/login?${qs}` : '/login';
}

/** The `/api/flights` query for these filters: the same parameter names the URL uses. */
export function apiQuery(f: Filters, anonymise: boolean): string {
  const p = new URLSearchParams();
  writeFilters(p, f, true);
  if (anonymise) p.set('anonymise', 'true');
  return query(p);
}

/** `/api/corridor` for the filters along `axis` (a preset id or `lat,lon,lat,lon`). */
export function corridorQuery(f: Filters, ui: Ui, axis: string): string {
  const p = new URLSearchParams();
  writeFilters(p, f, true);
  p.set('axis', axis);
  if (ui.halfWidthM !== DEFAULT_HALF_WIDTH_M) p.set('halfWidth', String(Math.round(ui.halfWidthM)));
  if (ui.pass !== 'last') p.set('pass', ui.pass);
  if (isPresetAxis(axis) && !ui.landing) p.set('endBelow', 'off');
  return query(p);
}

/** `/api/gate` for the filters at one gate. */
export function gateQuery(f: Filters, gate: Gate, pass: PassChoice): string {
  const p = new URLSearchParams();
  writeFilters(p, f, true);
  p.set('gate', segmentParam(gate));
  if (pass !== 'last') p.set('pass', pass);
  if (gate.direction !== 'any') p.set('direction', gate.direction);
  return query(p);
}
