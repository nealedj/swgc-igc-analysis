/** Shapes returned by `packages/api`. */

import type { LatLon } from './url.ts';

export interface FieldReference {
  lat: number;
  lon: number;
  elevationM: number | null;
  source: string;
}

export interface ValueCount {
  value: string | null;
  flights: number;
}

export interface Percentiles {
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export interface AxisPreset {
  id: string;
  designator: string;
  landingBearingDeg: number;
  /** Share of all ground-roll distance on this strip in this direction: how often it is in use. */
  usage: number;
  label: string;
  /** Middle of the strip's rolled length. */
  centre: LatLon;
  a: LatLon;
  b: LatLon;
  referenceAlongM: number;
}

/** A runway strip measured from ground rolls. */
export interface RunwayStrip {
  lat: number;
  lon: number;
  axisDeg: number;
  lengthM: number;
  widthM: number;
  segments: number;
  flights: number;
  share: number;
  towardsAxisShare: number;
  /** The club's designators for it: ["10", "28"], or ["06"] for a strip used one way. */
  designators: string[];
  /** Centreline through the rolls, following a curved strip; absent from older syncs. */
  path?: LatLon[];
  /** The ends behind and ahead of `axisDeg`, with the strip's heading at each. */
  ends?: [LatLon & { axisDeg: number }, LatLon & { axisDeg: number }];
}

export interface Meta {
  /** Without `names` (not logged in) every response is anonymised. */
  access: { names: boolean };
  field: FieldReference | null;
  /** Measured by the sync from ground rolls, busiest first; absent from older APIs. */
  runways?: { strips: RunwayStrip[]; presets: AxisPreset[] } | null;
  dateBounds: { first: string; last: string } | null;
  counts: {
    flights: number;
    withTrace: number;
    calibrated: number;
    training: number;
    nonTraining: number;
  };
  classes: ValueCount[];
  launchMethods: ValueCount[];
  departureSites: Array<{ value: string; flights: number; isHome: boolean }>;
  aircraft: Array<{
    id: number;
    registration: string;
    type: string | null;
    class: string | null;
    seats: number | null;
    isClub: boolean;
    flights: number;
  }>;
  pilots: Array<{
    id: number;
    name: string;
    isInstructor: boolean;
    flightsAsP1: number;
    flightsAsP2: number;
  }>;
  definitions: {
    airborne: { minAglM: number; fieldRadiusM: number; minGroundSpeedMs: number; sustainS: number };
    lodTolerancesM: number[];
    proximityLod: number;
    defaultTraceLod: number;
    maxTracesPerRequest: number[];
    corridor?: { binM: number; halfWidthM: number; minBinCount: number; approachEndBelowM: number };
  };
}

export interface Pilot {
  id: number | null;
  name: string;
  isInstructor: boolean;
}

export interface Approach {
  distM: number;
  time: string;
  altAmslM: number | null;
  altAglFieldM: number | null;
  airborneMethod: 'height-and-position' | 'groundspeed-only';
}

export interface Flight {
  uuid: string;
  date: string;
  startTime: string | null;
  landTime: string | null;
  durationMin: number | null;
  aircraft: {
    /** Null, like the registration, for a private aircraft when anonymised. */
    id: number | null;
    registration: string | null;
    type: string | null;
    class: string | null;
    seats: number | null;
    isClub: boolean;
  } | null;
  registrationRaw: string | null;
  typeRaw: string | null;
  matchTier: string;
  p1: Pilot | null;
  p2: Pilot | null;
  launchMethod: string | null;
  departureSite: string | null;
  arrivalSite: string | null;
  isHomeDeparture: boolean | null;
  isFis: boolean | null;
  training: {
    value: boolean | null;
    source: 'override' | 'rule' | null;
    confidence: 'high' | 'medium' | 'low' | null;
  };
  trace: {
    fixCount: number;
    maxAltAmslM: number | null;
    minAltAmslM: number | null;
    maxAltAglFieldM: number | null;
    amslMethod: string;
    calibrated: boolean;
    lodFixCounts: number[] | null;
    derivedAt: string;
  } | null;
  approach?: Approach;
  crossing?: Crossing;
}

export interface Crossing {
  /** Metres from the gate midpoint, positive towards B. */
  offsetM: number;
  time: string;
  altAmslM: number | null;
  altAglFieldM: number | null;
  direction: 'ltr' | 'rtl';
}

export interface FlightList {
  total: number;
  offset: number;
  limit: number;
  heightDatum: 'amsl' | 'field';
  proximity?: {
    radiusM: number;
    ceilingM: number | null;
    datum: 'amsl' | 'field';
    candidates: number;
    excludedUncalibrated: number;
    unreadable: number;
  };
  through?: { candidates: number; excludedUncalibrated: number; unreadable: number };
  flights: Flight[];
}

export interface CorridorBin {
  /** Bin centre, metres along A→B. */
  alongM: number;
  n: number;
  nHeight: number;
  /** Metres from the axis, positive to the left of A→B. */
  crossM: Percentiles | null;
  altAglFieldM: Percentiles | null;
  altAmslM: Percentiles | null;
}

export interface CorridorResponse {
  axis: {
    id: string | null;
    label: string;
    a: LatLon;
    b: LatLon;
    lengthM: number;
    bearingDeg: number;
    referenceAlongM: number;
    reference: string;
  };
  binM: number;
  halfWidthM: number;
  headingTolDeg: number;
  pass: 'first' | 'last';
  endBelowM: number | null;
  minBinCount: number;
  flights: {
    matched: number;
    contributing: number;
    noTrace: number;
    noPass: number;
    excludedUncalibrated: number;
    unreadable: number;
  };
  bins: CorridorBin[];
}

export interface GateResponse {
  gate: {
    a: LatLon;
    b: LatLon;
    lengthM: number;
    bearingDeg: number;
    crossingBearingDeg: { ltr: number; rtl: number };
  };
  pass: 'first' | 'last';
  direction: 'any' | 'ltr' | 'rtl';
  flights: {
    matched: number;
    crossing: number;
    noTrace: number;
    noCrossing: number;
    excludedUncalibrated: number;
    unreadable: number;
  };
  summary: {
    offsetM: Percentiles | null;
    altAglFieldM: Percentiles | null;
    altAmslM: Percentiles | null;
  };
  crossings: Array<Crossing & { uuid: string }>;
}

export interface FlightDetail extends Flight {
  trainingRule: {
    value: boolean | null;
    confidence: string | null;
    reason: string | null;
  };
  traceDetail: {
    parseStatus: string;
    datumMethod: string;
    amslMethod: string;
    gnssDatum: string | null;
    gnssDatumBasis: string | null;
    groundDatumM: number | null;
    onFieldFixCount: number | null;
    maxAltAmslM: number | null;
    maxAltAglFieldM: number | null;
    loggerIntervalMedianS: number | null;
    parseWarnings: Array<{ code?: string; message?: string }>;
  } | null;
}

export class ApiRequestError extends Error {
  override name = 'ApiRequestError';
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = { headers: { accept: 'application/json' } };
  if (signal) init.signal = signal;
  const res = await fetch(url, init);
  if (!res.ok) throw await requestError(res);
  return (await res.json()) as T;
}

export async function requestError(res: Response): Promise<ApiRequestError> {
  let body: { error?: string; message?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // Not JSON (a proxy error page, say): fall back to the status line.
  }
  return new ApiRequestError(
    res.status,
    body.error ?? 'http-error',
    body.message ?? `The server answered ${res.status} ${res.statusText}.`,
  );
}
