import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBundle, makeEnu, synthetic } from '@swgc/core';
import {
  aircraft,
  dataPaths,
  FIELD_META_KEY,
  flight,
  openDb,
  pilot,
  syncRun,
  trace,
  writeMeta,
  type Db,
} from '@swgc/db';
import { deriveTrace } from '@swgc/sync';
import type { FastifyInstance } from 'fastify';
import { MEMBER_HEADER } from '../src/access.ts';
import { buildApp } from '../src/app.ts';
import { plainIds } from './plainIds.ts';
import type { ApiConfig } from '../src/config.ts';

const { FIXTURE_REF, FIXTURE_FIELD_ELEVATION_M: ELEV } = synthetic;
const enu = makeEnu(FIXTURE_REF);
const NOW = new Date('2026-06-15T12:00:00Z');
/** A point given in field-centred metres, as a `near` parameter. */
const near = (e: number, n: number): string => {
  const { lat, lon } = enu.fromEnu(e, n);
  return `${lat.toFixed(7)},${lon.toFixed(7)}`;
};

let dir: string;
let db: Db;
let config: ApiConfig;
let app: FastifyInstance;
let now = NOW;

const T = '2026-06-14T18:00:00.000Z';
const base = {
  isDeleted: false,
  matchTier: 'kist-id' as const,
  rawJson: '{}',
  syncedAt: T,
  startTime: '12:00',
  landTime: '12:09',
  durationMin: 9,
  date: '2026-06-14',
  isHomeDeparture: true,
  departureSite: 'GB-0392',
  launchMethod: 'winch',
  igcStatus: 'none' as const,
};

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'swgc-api-'));
  config = {
    ...dataPaths(dir),
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    trustProxy: false,
    namesFor: 'everyone',
    field: undefined,
    fieldElevationM: undefined,
    syncStaleHours: 36,
    webDist: undefined,
  };
  db = openDb(config.dbPath);
  writeMeta(
    db,
    FIELD_META_KEY,
    { lat: FIXTURE_REF.lat, lon: FIXTURE_REF.lon, elevationM: ELEV, source: 'club.json' },
    T,
  );

  db.insert(aircraft)
    .values([
      {
        id: 1,
        registration: 'G-CLPX',
        registrationRaw: 'G-CLPX',
        type: 'Twin III',
        class: 'glider',
        seats: 2,
        isClub: true,
        classSource: 'fleet-table',
        updatedAt: T,
      },
      {
        id: 2,
        registration: 'G-VENC',
        registrationRaw: 'G-VENC',
        type: 'Ventus 2',
        class: 'glider',
        seats: 1,
        isVisitor: true,
        classSource: 'type-rule',
        updatedAt: T,
      },
      {
        id: 3,
        registration: 'G-BAUC',
        registrationRaw: 'G-BAUC',
        type: 'Pawnee',
        class: 'tug',
        seats: 1,
        isClub: true,
        classSource: 'fleet-table',
        updatedAt: T,
      },
    ])
    .run();
  db.insert(pilot)
    .values([
      {
        id: 1,
        displayName: 'Ina Structor',
        normalisedName: 'ina structor',
        isInstructor: true,
        updatedAt: T,
      },
      { id: 2, displayName: 'Stu Dent', normalisedName: 'stu dent', updatedAt: T },
      { id: 3, displayName: 'Solo Pilot', normalisedName: 'solo pilot', updatedAt: T },
    ])
    .run();

  const traced = {
    'f-circuit': synthetic.circuit({ gnssOffsetM: 0 }).igc,
    'f-offset': synthetic.offsetLine().igc,
    'f-parked': synthetic.parkedOnGrid().igc,
    'f-over': synthetic.betweenFixesOverflight().igc,
  };
  db.insert(flight)
    .values([
      {
        ...base,
        uuid: 'f-circuit',
        aircraftId: 1,
        p1PilotId: 1,
        p2PilotId: 2,
        isFis: true,
        isTraining: true,
        trainingConfidence: 'high',
      },
      {
        ...base,
        uuid: 'f-offset',
        aircraftId: 2,
        p1PilotId: 3,
        launchMethod: 'aerotow',
        isTraining: false,
        isTrainingOverride: true,
        trainingConfidence: 'high',
        durationMin: 95,
      },
      {
        ...base,
        uuid: 'f-parked',
        aircraftId: 1,
        p1PilotId: 2,
        isTraining: true,
        isTrainingOverride: false,
        trainingConfidence: 'medium',
      },
      {
        ...base,
        uuid: 'f-over',
        date: '2026-07-01',
        aircraftId: 2,
        p1PilotId: 3,
        launchMethod: 'aerotow',
        departureSite: 'Upwood',
        isHomeDeparture: false,
        isTraining: false,
        trainingConfidence: 'high',
      },
      {
        ...base,
        uuid: 'f-tug',
        date: '2025-08-01',
        aircraftId: 3,
        p1PilotId: 1,
        launchMethod: 'tug-tow',
        durationMin: 5,
        isTraining: false,
        trainingConfidence: 'high',
      },
      {
        ...base,
        uuid: 'f-rejected',
        aircraftId: 1,
        p1PilotId: 2,
        p2PilotId: 3,
        igcStatus: 'rejected',
        isTraining: false,
        trainingConfidence: 'low',
      },
      {
        ...base,
        uuid: 'f-visitor',
        aircraftId: null,
        matchTier: 'unmatched',
        p1NameRaw: 'Visiting Person',
        isTraining: false,
        trainingConfidence: 'medium',
      },
      {
        ...base,
        uuid: 'f-deleted',
        aircraftId: 1,
        p1PilotId: 1,
        isDeleted: true,
        isTraining: true,
        trainingConfidence: 'high',
      },
    ])
    .run();

  const igcDir = path.join(dir, 'igc');
  mkdirSync(igcDir, { recursive: true });
  for (const [uuid, igc] of Object.entries(traced)) {
    const file = path.join(igcDir, `${uuid}.igc`);
    writeFileSync(file, igc);
    const summary = deriveTrace(
      file,
      uuid,
      '2026-06-14',
      { ref: FIXTURE_REF, elevationM: ELEV, gnssDatum: 'auto' },
      config.derivedDir,
    );
    db.update(flight).set({ igcStatus: 'downloaded' }).where(eq(flight.uuid, uuid)).run();
    db.insert(trace)
      .values({ flightUuid: uuid, ...summary, sourceSha256: 'x', derivedAt: T })
      .run();
  }

  app = buildApp({ db, ids: plainIds, config, now: () => now });
});

afterAll(async () => {
  await app.close();
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

async function getJson(url: string, status = 200) {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}
const uuids = async (query: string): Promise<string[]> =>
  ((await getJson(`/api/flights?${query}`)).flights as Array<{ uuid: string }>)
    .map((f) => f.uuid)
    .sort();

describe('GET /api/flights filters', () => {
  it('lists live flights newest first and never deleted ones', async () => {
    const body = await getJson('/api/flights');
    expect(body.total).toBe(7);
    expect(body.flights[0].uuid).toBe('f-over');
    expect(body.flights.map((f: { uuid: string }) => f.uuid)).not.toContain('f-deleted');
  });

  it('filters by class, registration and launch method', async () => {
    expect(await uuids('class=tug')).toEqual(['f-tug']);
    expect(await uuids('registration=g%20venc')).toEqual(['f-offset', 'f-over']);
    expect(await uuids('launch=winch&class=glider')).toEqual([
      'f-circuit',
      'f-parked',
      'f-rejected',
    ]);
    expect(await uuids('class=glider&class=tug&registration=G-BAUC,G-VENC')).toEqual([
      'f-offset',
      'f-over',
      'f-tug',
    ]);
  });

  it('filters by pilot as P1, optionally including P2', async () => {
    expect(await uuids('pilot=3')).toEqual(['f-offset', 'f-over']);
    expect(await uuids('pilot=3&includeP2=true')).toEqual(['f-offset', 'f-over', 'f-rejected']);
  });

  it('uses the training override before the rule', async () => {
    expect(await uuids('training=yes')).toEqual(['f-circuit', 'f-offset']);
    expect(await uuids('training=no')).toContain('f-parked');
    const offset = (await getJson('/api/flights?pilot=3&from=2026-06-14&to=2026-06-14')).flights[0];
    expect(offset.training).toEqual({ value: true, source: 'override', confidence: null });
  });

  it('filters by date, site, duration, trace and peak height with its datum', async () => {
    expect(await uuids('from=2026-06-15')).toEqual(['f-over']);
    expect(await uuids('to=2025-12-31')).toEqual(['f-tug']);
    expect(await uuids('home=false')).toEqual(['f-over']);
    expect(await uuids('site=Upwood')).toEqual(['f-over']);
    expect(await uuids('durationMin=60')).toEqual(['f-offset']);
    expect(await uuids('hasTrace=false')).toEqual(['f-rejected', 'f-tug', 'f-visitor']);
    // The circuit peaks at 400 m above the field, 480 m AMSL; the offset line is at 380 m AMSL.
    expect(await uuids('heightMin=450')).toEqual(['f-circuit']);
    expect(await uuids('heightMin=390&datum=field')).toEqual(['f-circuit']);
    expect(await uuids('heightMin=350&heightMax=390')).toEqual(['f-offset']);
  });

  it('shapes rows with aircraft, pilots and trace summary', async () => {
    const [circuit] = (await getJson('/api/flights?registration=G-CLPX&training=yes')).flights;
    expect(circuit).toMatchObject({
      uuid: 'f-circuit',
      aircraft: { registration: 'G-CLPX', class: 'glider', seats: 2, isClub: true },
      p1: { id: 1, name: 'Ina Structor', isInstructor: true },
      p2: { id: 2, name: 'Stu Dent', isInstructor: false },
      training: { value: true, source: 'rule', confidence: 'high' },
      trace: { calibrated: true, amslMethod: 'gnss-as-recorded' },
    });
    expect(circuit.trace.maxAltAglFieldM).toBeCloseTo(400, -1);
    const [visitor] = (
      await getJson('/api/flights?durationMax=9&hasTrace=false&launch=winch')
    ).flights.filter((f: { uuid: string }) => f.uuid === 'f-visitor');
    expect(visitor).toMatchObject({ aircraft: null, p1: { id: null, name: 'Visiting Person' } });
  });

  it('replaces every name with a stable pseudonym when anonymised', async () => {
    const body = await getJson('/api/flights?anonymise=true');
    const text = JSON.stringify(body);
    for (const name of ['Structor', 'Dent', 'Solo', 'Visiting']) expect(text).not.toContain(name);
    const circuit = body.flights.find((f: { uuid: string }) => f.uuid === 'f-circuit');
    expect(circuit.p1.name).toBe('Pilot 00001');
  });

  it('paginates', async () => {
    const body = await getJson('/api/flights?limit=2&offset=1');
    expect(body).toMatchObject({ total: 7, offset: 1, limit: 2 });
    expect(body.flights).toHaveLength(2);
  });

  it('rejects bad parameters naming the parameter', async () => {
    const bad = async (query: string, param: string) => {
      const body = await getJson(`/api/flights?${query}`, 400);
      expect(body.error).toBe('invalid-query');
      expect(body.issues.map((i: { param: string }) => i.param)).toContain(param);
    };
    await bad('class=helicopter', 'class');
    await bad('from=2026-13-01', 'from');
    await bad('from=2026-07-01&to=2026-06-01', 'to');
    await bad('from=2026-06-01&from=2026-07-01', 'from');
    await bad('near=91,0', 'near');
    await bad('radius=100', 'radius');
    await bad('includeP2=true', 'includeP2');
    await bad('limit=0', 'limit');
    await bad('durationMin=abc', 'durationMin');
  });
});

describe('GET /api/flights proximity (passes within N metres while airborne)', () => {
  it('finds a low final approach at an interpolated point, with both heights', async () => {
    // Final approach runs north along e = 0 from 200 m to 5 m above the field.
    const body = await getJson(`/api/flights?near=${near(30, -250)}&radius=50`);
    expect(body.flights.map((f: { uuid: string }) => f.uuid)).toEqual(['f-circuit']);
    const { approach } = body.flights[0];
    expect(approach.distM).toBeCloseTo(30, 0);
    expect(approach.altAglFieldM).toBeGreaterThan(20);
    expect(approach.altAglFieldM).toBeLessThan(32);
    expect(approach.altAmslM - approach.altAglFieldM).toBeCloseTo(ELEV, -1);
    expect(approach.airborneMethod).toBe('height-and-position');
    expect(body.proximity).toMatchObject({
      radiusM: 50,
      datum: 'amsl',
      lod: 0,
      lodToleranceM: 5,
      airborne: { minAglM: 10 },
      field: { source: 'club.json' },
    });
  });

  it('does not count the landing roll, or an aircraft parked on the grid', async () => {
    // 60 m north of the origin is on the landing roll; the parked glider sits on the origin.
    const close = await getJson(`/api/flights?near=${near(0, 60)}&radius=150`);
    expect(close.total).toBe(0);
    // The nearest airborne point is where final descends through 10 m, ~200 m south.
    const wider = await getJson(`/api/flights?near=${near(0, 60)}&radius=260`);
    expect(wider.flights.map((f: { uuid: string }) => f.uuid)).toEqual(['f-circuit']);
    expect(wider.flights[0].approach.distM).toBeGreaterThan(170);
    expect(wider.flights[0].approach.distM).toBeLessThan(250);
  });

  it('applies the height ceiling in the requested datum', async () => {
    const at = (q: string) => uuids(`near=${near(30, -250)}&radius=50&${q}`);
    expect(await at('ceiling=20&datum=field')).toEqual([]);
    expect(await at('ceiling=40&datum=field')).toEqual(['f-circuit']);
    expect(await at(`ceiling=${ELEV + 20}`)).toEqual([]);
    expect(await at(`ceiling=${ELEV + 40}`)).toEqual(['f-circuit']);
  });

  it('excludes uncalibrated traces unless asked, and flags the weaker method', async () => {
    const strict = await getJson(`/api/flights?near=${near(0, 0)}&radius=300`);
    expect(strict.flights.map((f: { uuid: string }) => f.uuid)).not.toContain('f-offset');
    expect(strict.proximity.excludedUncalibrated).toBe(2);

    const loose = await getJson(`/api/flights?near=${near(0, 0)}&radius=300&includeUncalibrated=1`);
    const byId = Object.fromEntries(loose.flights.map((f: { uuid: string }) => [f.uuid, f]));
    expect(byId['f-offset'].approach.distM).toBeCloseTo(250, 0);
    expect(byId['f-offset'].approach.airborneMethod).toBe('groundspeed-only');
    expect(byId['f-offset'].approach.altAglFieldM).toBeNull();
    // Closest approach falls between two 4 s fixes 56 m either side of the point.
    expect(byId['f-over'].approach.distM).toBeLessThan(2);
    expect(byId['f-parked']).toBeUndefined();

    const tight = await uuids(`near=${near(0, 0)}&radius=200&includeUncalibrated=true`);
    expect(tight).not.toContain('f-offset');
  });

  it('combines with the other filters', async () => {
    expect(
      await uuids(`near=${near(0, 0)}&radius=300&includeUncalibrated=true&home=false`),
    ).toEqual(['f-over']);
  });
});

describe('GET /api/flights/:uuid', () => {
  it('returns full detail', async () => {
    const body = await getJson('/api/flights/f-circuit');
    expect(body).toMatchObject({
      uuid: 'f-circuit',
      igc: { status: 'downloaded' },
      trainingRule: { value: true, confidence: 'high' },
      traceDetail: { parseStatus: 'ok', datumMethod: 'field-p10', gnssDatum: 'geoid' },
    });
    expect(body.traceDetail.impliedFieldAmslM).toBeCloseTo(ELEV, 0);
  });

  it('404s for unknown, malformed and deleted flights', async () => {
    for (const id of ['nope', 'f-deleted', '..%2Fsecret']) {
      expect((await getJson(`/api/flights/${id}`, 404)).error).toMatch(/not-found/);
    }
  });
});

describe('/api/traces', () => {
  it('returns a gzipped bundle in request order, empty where there is no trace', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/traces?ids=f-circuit,f-tug,nope,f-offset&lod=1',
      headers: { 'accept-encoding': 'gzip, br' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers['x-trace-missing']).toBe('2');
    const traces = decodeBundle(new Uint8Array(gunzipSync(res.rawPayload)));
    expect(traces.map((t) => t === null)).toEqual([false, true, true, false]);
    const counts = (await getJson('/api/flights/f-circuit')).traceDetail.lodFixCounts;
    expect(traces[0]!.fixCount).toBe(counts[1]);
    expect(Number.isNaN(traces[0]!.altAglFieldM[0]!)).toBe(false);
  });

  it('serves identity encoding, POST bodies, and 304 on a matching ETag', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/traces',
      payload: { ids: ['f-over'], lod: 3 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(decodeBundle(new Uint8Array(res.rawPayload))[0]!.fixCount).toBeGreaterThan(1);

    const again = await app.inject({
      method: 'POST',
      url: '/api/traces',
      payload: { ids: ['f-over'], lod: 3 },
      headers: { 'if-none-match': String(res.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    const otherLod = await app.inject({
      method: 'GET',
      url: '/api/traces?ids=f-over&lod=2',
      headers: { 'if-none-match': String(res.headers.etag) },
    });
    expect(otherLod.statusCode).toBe(200);
  });

  it('caps the id count per LOD with a clear error', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `x-${i}`).join(',');
    const body = await getJson(`/api/traces?ids=${ids}&lod=0`, 400);
    expect(body.error).toBe('too-many-traces');
    expect(body.message).toMatch(/Requested 101 traces at LOD 0; the limit is 100/);
    expect((await getJson('/api/traces?ids=f-over&lod=4', 400)).issues[0].param).toBe('lod');
    expect((await getJson('/api/traces?lod=2', 400)).message).toMatch(/ids is required/);
    expect((await getJson('/api/traces?ids=..%2F..%2Fsecret', 400)).issues[0].param).toMatch(
      /^ids/,
    );
  });
});

describe('GET /api/meta', () => {
  it('describes fleet, pilots, bounds and definitions', async () => {
    const body = await getJson('/api/meta');
    expect(body.field).toEqual({
      lat: FIXTURE_REF.lat,
      lon: FIXTURE_REF.lon,
      elevationM: ELEV,
      source: 'club.json',
    });
    expect(body.dateBounds).toEqual({ first: '2025-08-01', last: '2026-07-01' });
    expect(body.counts).toMatchObject({ flights: 7, withTrace: 4, training: 2, nonTraining: 5 });
    expect(body.aircraft.map((a: { registration: string }) => a.registration)).toEqual([
      'G-BAUC',
      'G-CLPX',
      'G-VENC',
    ]);
    expect(body.pilots.find((p: { id: number }) => p.id === 3)).toMatchObject({
      name: 'Solo Pilot',
      flightsAsP1: 2,
      flightsAsP2: 1,
    });
    expect(body.departureSites).toContainEqual({ value: 'GB-0392', flights: 6, isHome: true });
    expect(body.definitions.airborne.minAglM).toBe(10);
    expect(JSON.stringify(await getJson('/api/meta?anonymise=1'))).not.toContain('Structor');
  });
});

describe('callers who are not logged in', () => {
  const NAMES = ['Structor', 'Dent', 'Solo Pilot', 'Visiting'];
  let site: FastifyInstance;
  beforeAll(() => {
    site = buildApp({ db, config: { ...config, namesFor: 'members', trustProxy: true } });
  });
  afterAll(() => site.close());

  const get = async (url: string, member = false, status = 200) => {
    const headers = member ? { [MEMBER_HEADER]: '1' } : {};
    const res = await site.inject({ method: 'GET', url, headers });
    expect(res.statusCode, res.body).toBe(status);
    return res;
  };
  type Row = { uuid: string; p1: { id: number; name: string } | null; aircraft: any };
  const flightsOf = async (query: string, member = false): Promise<Row[]> =>
    (await get(`/api/flights?${query}`, member)).json().flights;

  it('get no name, private registration or gliding.app key from any endpoint', async () => {
    const list = await flightsOf('anonymise=false');
    expect(list).toHaveLength(7);
    const urls = [
      '/api/meta?anonymise=false',
      '/api/flights?anonymise=false',
      '/api/health',
      `/api/corridor?axis=${near(0, -2000)},${near(0, 0)}&minCount=1&anonymise=false`,
      `/api/gate?gate=${near(-300, -250)},${near(300, -250)}&anonymise=false`,
      ...list.map((f) => `/api/flights/${f.uuid}?anonymise=false`),
    ];
    for (const url of urls) {
      const { body } = await get(url);
      for (const secret of [...NAMES, 'G-VENC', '"f-']) expect(body, url).not.toContain(secret);
    }
    const detail = (await get(`/api/flights/${list[0]!.uuid}`)).json();
    expect(detail).toMatchObject({ gaId: null, igc: { sha256: null } });
  });

  it('still see club registrations and the type of private aircraft', async () => {
    const list = await flightsOf('');
    expect(list.some((f) => f.aircraft?.registration === 'G-CLPX')).toBe(true);
    const visitor = list.find((f) => f.aircraft?.type === 'Ventus 2')!;
    expect(visitor.aircraft).toMatchObject({ id: null, registration: null, isClub: false });
    const meta = (await get('/api/meta')).json();
    expect(meta.access).toEqual({ names: false });
    expect(meta.aircraft.map((a: any) => a.registration)).toEqual(['G-BAUC', 'G-CLPX']);
  });

  it('cannot look anyone up by registration, stored pilot id or gliding.app uuid', async () => {
    expect(await flightsOf('registration=G-VENC')).toEqual([]);
    expect(await flightsOf('registration=G-CLPX')).not.toEqual([]);
    expect(await flightsOf('pilot=3')).toEqual([]);
    await get('/api/flights/f-circuit', false, 404);
    const res = await get('/api/traces?ids=f-circuit');
    expect(res.headers['x-trace-missing']).toBe('1');
  });

  it('can use the published ids, which are the same for members', async () => {
    const [mine] = await flightsOf('registration=G-CLPX&hasTrace=true');
    const { p1 } = mine!;
    const byPilot = await flightsOf(`pilot=${p1!.id}`);
    expect(byPilot.map((f) => f.uuid)).toContain(mine!.uuid);
    expect((await get(`/api/traces?ids=${mine!.uuid}`)).headers['x-trace-missing']).toBe('0');
    const asMember = (await get(`/api/flights/${mine!.uuid}`, true)).json();
    expect(asMember.p1.id).toBe(p1!.id);
    expect(NAMES.some((n) => asMember.p1.name.includes(n))).toBe(true);
    // A restarted server publishes the same ids and resolves them before listing anything.
    const again = buildApp({ db, config: { ...config, namesFor: 'members' } });
    const res = await again.inject({ method: 'GET', url: `/api/flights/${mine!.uuid}` });
    expect(res.json().p1).toEqual(p1);
    await again.close();
  });

  it('are told apart by the proxy header, believed only behind a proxy', async () => {
    const res = await get('/api/flights', true);
    expect(res.body).toContain('Ina Structor');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect((await get('/api/meta', true)).json().access).toEqual({ names: true });
    // Links from before ids were published still work for members.
    expect(await flightsOf('pilot=3', true)).toHaveLength(2);
    await get('/api/flights/f-circuit', true);
    expect((await get('/api/flights?anonymise=true', true)).body).not.toContain('Structor');

    const direct = buildApp({ db, config: { ...config, namesFor: 'members', trustProxy: false } });
    const spoofed = await direct.inject({ url: '/api/flights', headers: { [MEMBER_HEADER]: '1' } });
    expect(spoofed.body).not.toContain('Structor');
    await direct.close();
  });

  it('come back from /login to the view they left, on this site only', async () => {
    const to = async (url: string) => (await get(url, true, 302)).headers.location;
    expect(await to('/login')).toBe('/');
    expect(await to('/login?class=glider&pin=abc')).toBe('/?class=glider&pin=abc');
    expect(await to('/login?//evil.example')).toBe('/?//evil.example');
  });
});

describe('GET /api/health', () => {
  it('reports never-synced, ok, stale and failing', async () => {
    expect((await getJson('/api/health')).status).toBe('never-synced');
    expect((await getJson('/api/health?strict=1', 503)).status).toBe('never-synced');

    db.insert(syncRun)
      .values({
        startedAt: '2026-06-15T03:00:00Z',
        finishedAt: '2026-06-15T03:05:00Z',
        status: 'ok',
        years: '2026',
      })
      .run();
    const ok = await getJson('/api/health?strict=true');
    expect(ok).toMatchObject({
      status: 'ok',
      hoursSinceSuccessfulSync: 8.9,
      lastRun: { status: 'ok', errorCount: 0 },
    });
    expect(ok.counts).toMatchObject({ flights: 7, igcDownloaded: 4, igcRejected: 1, tracesOk: 4 });
    expect(ok.database.bytes).toBeGreaterThan(0);

    now = new Date('2026-06-17T12:00:00Z');
    expect((await getJson('/api/health')).status).toBe('stale');
    now = NOW;

    db.insert(syncRun)
      .values({
        startedAt: '2026-06-15T11:00:00Z',
        finishedAt: '2026-06-15T11:01:00Z',
        status: 'failed',
        years: '2026',
        errorsJson: '["x"]',
      })
      .run();
    const failing = await getJson('/api/health?strict=1', 503);
    expect(failing).toMatchObject({ status: 'failing', lastRun: { errorCount: 1 } });
    expect(failing.lastSuccessfulSyncAt).toBe('2026-06-15T03:05:00Z');
  });
});

it('gzips large JSON responses for clients that accept it', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/flights',
    headers: { 'accept-encoding': 'gzip' },
  });
  expect(res.headers['content-encoding']).toBe('gzip');
  expect(JSON.parse(gunzipSync(res.rawPayload).toString()).total).toBe(7);
});

it('answers unknown endpoints with JSON', async () => {
  expect(await getJson('/api/nope?x=1', 404)).toEqual({
    error: 'not-found',
    message: 'No such endpoint: GET /api/nope',
  });
});
