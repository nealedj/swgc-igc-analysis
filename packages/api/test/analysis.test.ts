import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnu, synthetic } from '@swgc/core';
import {
  aircraft,
  dataPaths,
  deleteMeta,
  FIELD_META_KEY,
  flight,
  openDb,
  RUNWAY_META_KEY,
  RUNWAYS_META_KEY,
  trace,
  writeMeta,
  type Db,
  type RunwayMeta,
  type RunwaysMeta,
} from '@swgc/db';
import { deriveTrace } from '@swgc/sync';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { plainIds } from './plainIds.ts';

const { FIXTURE_REF, FIXTURE_FIELD_ELEVATION_M: ELEV, CIRCUIT_KEYFRAMES } = synthetic;
const enu = makeEnu(FIXTURE_REF);
const T = '2026-06-14T18:00:00.000Z';
/** Field-centred metres as `lat,lon`. */
const ll = (e: number, n: number): string => {
  const { lat, lon } = enu.fromEnu(e, n);
  return `${lat.toFixed(7)},${lon.toFixed(7)}`;
};

/**
 * The circuit lands northbound: final approach from (0, −1500) at 200 m to (0, −100) at 5 m above
 * the field, 195 m of descent over 1,400 m.
 */
const finalAglAt = (n: number): number => 200 - (195 * (n + 1500)) / 1400;
const circuitSpec = synthetic.circuit({ gnssOffsetM: 0 }).spec;
const shifted = (de: number, rotate = false) =>
  synthetic.generateIgc({
    ...circuitSpec,
    keyframes: CIRCUIT_KEYFRAMES.map(
      ([t, e, n, alt]) => [t, (rotate ? -e : e) + de, rotate ? -n : n, alt] as const,
    ),
  });

const TRACED: Record<string, string> = {
  'c-north': shifted(0),
  /** Same circuit 120 m east. */
  'c-east': shifted(120),
  /** Rotated 180°: lands southbound, and climbs out southbound through the gate at 150 m. */
  'c-south': shifted(0, true),
  /** Never lands: no ground datum. */
  'u-line': synthetic.offsetLine().igc,
  'p-parked': synthetic.parkedOnGrid().igc,
};

let dir: string;
let db: Db;
let app: FastifyInstance;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'swgc-analysis-'));
  const paths = dataPaths(dir);
  db = openDb(paths.dbPath);
  writeMeta(
    db,
    FIELD_META_KEY,
    { lat: FIXTURE_REF.lat, lon: FIXTURE_REF.lon, elevationM: ELEV, source: 'club.json' },
    T,
  );
  const runway: RunwayMeta = {
    lat: FIXTURE_REF.lat,
    lon: FIXTURE_REF.lon,
    axisDeg: 0,
    lengthM: 250,
    widthM: 20,
    segments: 100,
    flights: 3,
    share: 1,
    towardsAxisShare: 0.7,
    source: 'measured',
  };
  writeMeta(db, RUNWAY_META_KEY, runway, T);
  db.insert(aircraft)
    .values(
      [1, 2].map((id) => ({
        id,
        registration: `G-TST${id}`,
        registrationRaw: `G-TST${id}`,
        class: 'glider' as const,
        classSource: 'fleet-table' as const,
        isClub: true,
        updatedAt: T,
      })),
    )
    .run();

  const igcDir = path.join(dir, 'igc');
  mkdirSync(igcDir, { recursive: true });
  for (const [i, [uuid, igc]] of Object.entries(TRACED).entries()) {
    db.insert(flight)
      .values({
        uuid,
        aircraftId: i === 1 ? 2 : 1,
        isDeleted: false,
        matchTier: 'kist-id',
        rawJson: '{}',
        syncedAt: T,
        date: '2026-06-14',
        isHomeDeparture: true,
        launchMethod: 'winch',
        igcStatus: 'downloaded',
      })
      .run();
    const file = path.join(igcDir, `${uuid}.igc`);
    writeFileSync(file, igc);
    const summary = deriveTrace(
      file,
      uuid,
      '2026-06-14',
      { ref: FIXTURE_REF, elevationM: ELEV, gnssDatum: 'auto' },
      paths.derivedDir,
    );
    db.insert(trace)
      .values({ flightUuid: uuid, ...summary, sourceSha256: 'x', derivedAt: T })
      .run();
  }
  expect(db.select().from(trace).where(eq(trace.flightUuid, 'u-line')).get()!.datumMethod).toBe(
    'none',
  );

  app = buildApp({
    ids: plainIds,
    db,
    config: {
      ...paths,
      host: '127.0.0.1',
      port: 0,
      logLevel: 'silent',
      trustProxy: false,
      namesFor: 'everyone',
      field: undefined,
      fieldElevationM: undefined,
      syncStaleHours: 36,
      webDist: undefined,
    },
  });
});

afterAll(async () => {
  await app.close();
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

async function get(url: string, status = 200) {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode, res.body).toBe(status);
  return res.json();
}

describe('runway presets', () => {
  it('offers both final approaches, busiest first, from 3 km out to the far end of the roll', async () => {
    const meta = await get('/api/meta');
    expect(meta.runways.presets.map((p: { id: string }) => p.id)).toEqual(['rwy36', 'rwy18']);
    const [north] = meta.runways.presets;
    expect(north).toMatchObject({ designator: '36', landingBearingDeg: 0, usage: 0.7 });
    expect(north.centre).toEqual({ lat: FIXTURE_REF.lat, lon: FIXTURE_REF.lon });
    const [ae, an] = enu.toEnu(north.a.lat, north.a.lon);
    const [be, bn] = enu.toEnu(north.b.lat, north.b.lon);
    expect(ae).toBeCloseTo(0, 1);
    expect(an).toBeCloseTo(-3000, 1);
    expect(be).toBeCloseTo(0, 1);
    expect(bn).toBeCloseTo(125, 1);
    expect(meta.definitions.corridor).toMatchObject({ binM: 100, minBinCount: 20 });
  });

  it('names each measured strip the club’s way, one final approach per designator', async () => {
    const strip = { lon: FIXTURE_REF.lon, lengthM: 400, widthM: 30, segments: 50, flights: 10 };
    // 06 curves: it starts 045°-ish at its south-west end and turns to 080° at the other.
    const sixCentre = { lat: FIXTURE_REF.lat + 0.001, lon: FIXTURE_REF.lon };
    const six = makeEnu(sixCentre);
    const runways: RunwaysMeta = {
      source: 'measured',
      strips: [
        {
          ...strip,
          lat: FIXTURE_REF.lat,
          axisDeg: 110,
          share: 0.9,
          towardsAxisShare: 0.2,
          designators: ['10', '28'],
        },
        {
          ...strip,
          lat: FIXTURE_REF.lat + 0.001,
          axisDeg: 66,
          share: 0.04,
          towardsAxisShare: 1,
          designators: ['06'],
          ends: [
            { ...six.fromEnu(-150, -130), axisDeg: 50 },
            { ...six.fromEnu(150, 60), axisDeg: 80 },
          ],
        },
      ],
    };
    writeMeta(db, RUNWAYS_META_KEY, runways, T);
    try {
      const meta = await get('/api/meta');
      expect(
        meta.runways.presets.map((p: { id: string; landingBearingDeg: number; usage: number }) => [
          p.id,
          p.landingBearingDeg,
          p.usage,
        ]),
      ).toEqual([
        ['rwy28', 290, 0.72],
        ['rwy10', 110, 0.18],
        ['rwy06', 50, 0.04],
      ]);
      // 06 lines up on its south-west end: the approach runs along 050° through the threshold.
      const approach = meta.runways.presets[2];
      const [ae, an] = six.toEnu(approach.a.lat, approach.a.lon);
      const [be, bn] = six.toEnu(approach.b.lat, approach.b.lon);
      expect((Math.atan2(be - ae, bn - an) * 180) / Math.PI).toBeCloseTo(50, 1);
      const offLine =
        Math.abs((-150 - ae) * (bn - an) - (-130 - an) * (be - ae)) / Math.hypot(be - ae, bn - an);
      expect(offLine).toBeLessThan(1);
      const [ce, cn] = six.toEnu(approach.centre.lat, approach.centre.lon);
      expect(Math.hypot(ce + 150, cn + 130)).toBeCloseTo(200, 0);
      // A strip without measured ends (10/28 here) keeps its centre.
      expect(meta.runways.presets[0].centre).toEqual({
        lat: FIXTURE_REF.lat,
        lon: FIXTURE_REF.lon,
      });
      expect(meta.runways.strips).toHaveLength(2);
      const corridor = await get('/api/corridor?axis=rwy06&minCount=1');
      expect(corridor.axis).toMatchObject({ id: 'rwy06', label: 'Runway 06 final approach' });
      expect((await get('/api/corridor?axis=rwy36', 400)).message).toMatch(/rwy28, rwy10, rwy06/);
    } finally {
      deleteMeta(db, RUNWAYS_META_KEY);
    }
    // Without the strips record, an older database's single runway still gives both ends.
    expect((await get('/api/meta')).runways.presets.map((p: { id: string }) => p.id)).toEqual([
      'rwy36',
      'rwy18',
    ]);
  });
});

describe('GET /api/corridor', () => {
  it('summarises final approaches along the runway axis, calibrated flights only', async () => {
    const body = await get('/api/corridor?axis=rwy36&minCount=1');
    expect(body.axis).toMatchObject({
      id: 'rwy36',
      referenceAlongM: 3000,
      reference: 'runway centre',
    });
    expect(body.axis.lengthM).toBeCloseTo(3125, 0);
    expect(body.bins).toHaveLength(31);
    expect(body.flights).toEqual({
      matched: 5,
      contributing: 2,
      noTrace: 0,
      noPass: 2,
      excludedUncalibrated: 1,
      unreadable: 0,
    });

    // Bin 20 is centred 2,050 m along: 950 m south of the runway centre.
    const bin = body.bins[20];
    expect(bin).toMatchObject({ alongM: 2050, n: 2, nHeight: 2 });
    // One flight on the centreline, one 120 m east (right of northbound travel).
    expect(bin.crossM.p50).toBeCloseTo(-60, 0);
    expect(bin.crossM.p5).toBeCloseTo(-114, 0);
    expect(Math.abs(bin.altAglFieldM.p50 - finalAglAt(-950))).toBeLessThan(3);
    expect(Math.abs(bin.altAmslM.p50 - (finalAglAt(-950) + ELEV))).toBeLessThan(3);
    // Base leg and downwind never count; the corridor starts at the turn onto final.
    expect(body.bins[10].n).toBe(0);
  });

  it('counts only passes that end in a landing on a runway axis, unless turned off', async () => {
    expect((await get('/api/corridor?axis=rwy36')).endBelowM).toBe(60);
    expect((await get('/api/corridor?axis=rwy36&endBelow=off')).endBelowM).toBeNull();
    // A line from 3 km south to 3 km north: each northbound circuit's first pass is its climb-out,
    // which ends 400 m up; its last is the final approach, which ends on the ground.
    const line = `${ll(0, -3000)},${ll(0, 3000)}`;
    const first = await get(`/api/corridor?axis=${line}&pass=first&minCount=1`);
    expect(first.endBelowM).toBeNull();
    expect(first.bins[40].n).toBe(2);
    expect(first.bins[20].n).toBe(0);
    const landing = await get(`/api/corridor?axis=${line}&pass=first&minCount=1&endBelow=60`);
    expect(landing.bins[40].n).toBe(0);
    expect(landing.bins[20].n).toBe(2);
  });

  it('withholds percentiles from thin bins by default', async () => {
    const body = await get('/api/corridor?axis=rwy36');
    expect(body.minBinCount).toBe(20);
    expect(body.bins[20]).toMatchObject({ n: 2, crossM: null, altAglFieldM: null });
  });

  it('takes the reciprocal runway, a drawn line and the other filters', async () => {
    expect((await get('/api/corridor?axis=rwy18&minCount=1')).flights.contributing).toBe(1);
    const meta = await get('/api/meta');
    const [north] = meta.runways.presets;
    const drawn = await get(
      `/api/corridor?axis=${north.a.lat},${north.a.lon},${north.b.lat},${north.b.lon}&minCount=1`,
    );
    expect(drawn.axis).toMatchObject({ id: null, referenceAlongM: 0, label: 'Drawn line' });
    expect(drawn.bins[20].crossM).toEqual(
      (await get('/api/corridor?axis=rwy36&minCount=1')).bins[20].crossM,
    );
    const one = await get('/api/corridor?axis=rwy36&minCount=1&registration=G-TST2');
    expect(one.flights).toMatchObject({ matched: 1, contributing: 1 });
    expect(one.bins[20].crossM.p50).toBeCloseTo(-120, 0);
  });

  it('rejects a missing, unknown or malformed axis with the choices', async () => {
    for (const q of ['', 'axis=rwy09', 'axis=51.7,-2.9', `axis=${ll(0, 0)},${ll(0, 10)}`]) {
      const body = await get(`/api/corridor?${q}`, 400);
      expect(body.error, q).toBe(q.includes(ll(0, 0)) ? 'invalid-axis' : 'invalid-axis');
      expect(body.message, q).toMatch(/rwy36, rwy18 or "lat,lon,lat,lon"|between 100 m/);
    }
    expect((await get('/api/corridor?axis=rwy36&bin=5', 400)).error).toBe('invalid-query');
  });
});

describe('GET /api/gate', () => {
  // West → east across the final approaches, 1 km south of the runway centre.
  const gate = `${ll(-400, -1000)},${ll(400, -1000)}`;

  it('reports each flight’s crossing: offset along the gate and height, both datums', async () => {
    const body = await get(`/api/gate?gate=${gate}`);
    expect(body.gate.lengthM).toBeCloseTo(800, 0);
    expect(body.gate.bearingDeg).toBeCloseTo(90, 0);
    // Left of a west→east gate is north: northbound traffic crosses right to left.
    expect(body.gate.crossingBearingDeg).toEqual({ ltr: 180, rtl: 0 });
    expect(body.flights).toEqual({
      matched: 5,
      crossing: 3,
      noTrace: 0,
      noCrossing: 1,
      excludedUncalibrated: 1,
      unreadable: 0,
    });
    const by = Object.fromEntries(body.crossings.map((c: { uuid: string }) => [c.uuid, c]));
    expect(by['c-north']).toMatchObject({ direction: 'rtl' });
    expect(by['c-north'].offsetM).toBeCloseTo(0, 0);
    expect(Math.abs(by['c-north'].altAglFieldM - finalAglAt(-1000))).toBeLessThan(3);
    expect(by['c-east'].offsetM).toBeCloseTo(120, 0);
    expect(by['c-south']).toMatchObject({ direction: 'ltr' });
    expect(Math.abs(by['c-south'].altAglFieldM - 150)).toBeLessThan(3);
    expect(body.summary.offsetM.p50).toBeCloseTo(0, 0);
  });

  it('filters by crossing direction, and needs a gate', async () => {
    const rtl = await get(`/api/gate?gate=${gate}&direction=rtl`);
    expect(rtl.crossings.map((c: { uuid: string }) => c.uuid).sort()).toEqual([
      'c-east',
      'c-north',
    ]);
    const missing = await get('/api/gate', 400);
    expect(missing.issues).toEqual([
      { param: 'gate', message: 'is required as "lat,lon,lat,lon"' },
    ]);
    expect((await get(`/api/gate?gate=${ll(0, 0)},${ll(0, 0)}`, 400)).error).toBe('invalid-query');
  });
});

describe('GET /api/flights?through=… (selecting a histogram bin)', () => {
  const gate = `${ll(-400, -1000)},${ll(400, -1000)}`;
  const uuids = async (q: string): Promise<string[]> =>
    ((await get(`/api/flights?through=${gate}&${q}`)).flights as Array<{ uuid: string }>)
      .map((f) => f.uuid)
      .sort();

  it('keeps the flights whose crossing falls in the offset or height range', async () => {
    expect(await uuids('throughOffsetMin=60&throughOffsetMax=200')).toEqual(['c-east']);
    expect(await uuids('throughHeightMin=140')).toEqual(['c-south']);
    expect(await uuids('throughHeightMax=140')).toEqual(['c-east', 'c-north']);
    expect(await uuids('throughDirection=rtl&throughPass=first')).toEqual(['c-east', 'c-north']);
    const body = await get(`/api/flights?through=${gate}&throughOffsetMin=60`);
    expect(body.flights[0].crossing.offsetM).toBeCloseTo(120, 0);
    expect(body.through).toMatchObject({ candidates: 4, excludedUncalibrated: 1 });
  });

  it('matches the gate endpoint bin for bin', async () => {
    const all = (await get(`/api/gate?gate=${gate}`)).crossings as Array<{
      uuid: string;
      offsetM: number;
    }>;
    const lo = all.find((c) => c.uuid === 'c-east')!.offsetM;
    expect(await uuids(`throughOffsetMin=${lo}&throughOffsetMax=${lo + 10}`)).toEqual(['c-east']);
    expect(await uuids(`throughOffsetMin=${lo - 10}&throughOffsetMax=${lo}`)).toEqual([]);
  });

  it('names parameters that need a gate', async () => {
    const body = await get('/api/flights?throughOffsetMin=10', 400);
    expect(body.issues).toEqual([
      { param: 'throughOffsetMin', message: 'needs through=lat,lon,lat,lon' },
    ]);
  });
});
