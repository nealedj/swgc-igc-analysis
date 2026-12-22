import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeTrace, geoidSeparationM, synthetic } from '@swgc/core';
import {
  aircraft,
  FIELD_META_KEY,
  flight,
  openDb,
  pilot,
  readMeta,
  syncRun,
  trace,
} from '@swgc/db';
import type { SyncConfig } from '../src/config.ts';
import { derivedPath } from '../src/derive.ts';
import { runSync } from '../src/sync.ts';

const KEY = 'TEST-KEY-must-not-leak';
const { FIXTURE_REF, FIXTURE_FIELD_ELEVATION_M } = synthetic;
const CIRCUIT = synthetic.circuit({
  gnssOffsetM: geoidSeparationM(FIXTURE_REF.lat, FIXTURE_REF.lon),
  pressureBiasM: 90,
}).igc;
/** Same flight from a source whose GNSS altitude is already above mean sea level. */
const CIRCUIT_GEOID = synthetic.circuit({ gnssOffsetM: 0 }).igc;
const SPA_SHELL = readFileSync(new URL('../../core/test/fixtures/spa-shell.html', import.meta.url));

const flightRecord = (over: Record<string, unknown>) => ({
  id: 1,
  uuid: 'u-x',
  datum: '2026-06-14',
  is_deleted: false,
  kist_id: null,
  registratie: '',
  type: '',
  gezagvoerder_id: null,
  gezagvoerder_naam: '',
  tweede_inzittende_id: null,
  tweede_inzittende_naam: '',
  start_methode: 'lier',
  is_fis: false,
  is_training: false,
  is_prive: false,
  vertrek_vliegveld: 'GB-0392',
  aankomst_vliegveld: 'GB-0392',
  start_tijd: '12:00',
  landings_tijd: '12:09',
  vluchtduur: 9,
  igc: null,
  pic_m_id: 'ignored-extra-field',
  ...over,
});

const API = {
  club: {
    name: 'SWGC',
    airfield_icao: 'GB-0392',
    airfield_altitude: FIXTURE_FIELD_ELEVATION_M,
    airfield_latitude: FIXTURE_REF.lat,
    airfield_longitude: FIXTURE_REF.lon,
  },
  aircraft: [
    {
      id: 7,
      callsign: 'PX',
      registratie: 'G-CLPX',
      type: 'Grob G-103C Twin III Acro',
      category: 'club',
      configuration: 'Glider',
      pilots: 2,
      in_dto: true,
    },
    {
      id: 88,
      callsign: '584',
      registratie: 'G-VENC',
      type: 'Ventus 2',
      category: 'prive',
      configuration: '',
      pilots: 1,
      in_dto: true,
    },
  ],
  accounts: [
    {
      id: 100,
      name: 'Ina Structor',
      first_name: 'Ina',
      last_name: 'Structor',
      is_active: true,
      groups: ['instructeur'],
      email: 'x@example.org',
    },
    {
      id: 101,
      name: 'Stu Dent',
      first_name: 'Stu',
      last_name: 'Dent',
      is_active: true,
      groups: ['zweefvlieger'],
    },
  ],
  inactive: [] as unknown[],
  flights2026: {
    flights: [
      // Dual instruction in a club two-seater, trace downloads fine.
      flightRecord({
        id: 1,
        uuid: 'u-1',
        kist_id: 7,
        registratie: 'G-CLPX',
        gezagvoerder_id: 100,
        gezagvoerder_naam: 'Ina Structor',
        tweede_inzittende_id: 101,
        tweede_inzittende_naam: 'Stu Dent',
        is_fis: true,
        igc: 'igc/u-1/96ELXXX1.igc',
      }),
      // Null kist_id, spaced registration; the storage key returns the SPA shell.
      flightRecord({
        id: 2,
        uuid: 'u-2',
        registratie: 'G VENC',
        type: 'Ventus 2',
        gezagvoerder_naam: 'Visiting Pilot',
        igc: 'igc/u-2/shell.igc',
      }),
      // Nothing to match on, but has a trace: must be reported, not dropped.
      flightRecord({ id: 3, uuid: 'u-3', vertrek_vliegveld: '', igc: 'igc/u-3/96ELXXX3.igc' }),
      // Visitor matched by type rule, no trace.
      flightRecord({
        id: 4,
        uuid: 'u-4',
        registratie: 'G-CKHH',
        type: 'AS-K13',
        start_methode: 'sleep',
        vertrek_vliegveld: 'Upwood',
      }),
      // Soft-deleted: indexed but never downloaded.
      flightRecord({
        id: 5,
        uuid: 'u-5',
        kist_id: 7,
        registratie: 'G-CLPX',
        is_deleted: true,
        igc: 'igc/u-5/deleted.igc',
      }),
    ],
  },
};

interface MockOptions {
  clubStatus?: number;
  club?: Record<string, unknown>;
  flights?: unknown[];
  /** Storage refuses keys containing any of these. */
  refuse?: string[];
}

function mockFetch(opts: MockOptions = {}) {
  const calls: string[] = [];
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fetch = async (
    url: string,
    init?: { headers?: Record<string, string> },
  ): Promise<Response> => {
    calls.push(url);
    if (url.startsWith('https://admin.gliding.app/club/swgc/api/')) {
      if (init?.headers?.['X-API-KEY'] !== KEY)
        return new Response('{"detail":"no"}', { status: 403 });
      const p = url.slice('https://admin.gliding.app/club/swgc/api/'.length);
      if (p === 'club.json')
        return opts.clubStatus
          ? new Response('{}', { status: opts.clubStatus })
          : json(opts.club ?? API.club);
      if (p === 'aircraft.json') return json(API.aircraft);
      if (p === 'accounts.json') return json(API.accounts);
      if (p === 'accounts.json?inactive=1') return json(API.inactive);
      if (p === 'flights.json?year=2026') return json(opts.flights ?? API.flights2026);
      if (p === 'flights.json?year=2025') return json([]);
    }
    if (url.startsWith('https://s3.test/media/')) {
      if (opts.refuse?.some((k) => url.includes(k))) return new Response('', { status: 403 });
      if (url.endsWith('shell.igc')) return new Response(SPA_SHELL, { status: 200 });
      if (url.includes('/u-3/')) return new Response(CIRCUIT_GEOID, { status: 200 });
      if (url.endsWith('.igc')) return new Response(CIRCUIT, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch, calls, s3Calls: () => calls.filter((c) => c.startsWith('https://s3.test/')) };
}

const dirs: string[] = [];
function setup() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'swgc-sync-'));
  dirs.push(dataDir);
  const cfg: SyncConfig = {
    schema: 'swgc',
    key: KEY,
    dataDir,
    dbPath: path.join(dataDir, 'sqlite', 'swgc.db'),
    igcDir: path.join(dataDir, 'igc'),
    derivedDir: path.join(dataDir, 'derived'),
    gaBaseUrl: undefined,
    igcBaseUrl: 'https://s3.test/media/',
    downloadDelayMs: 0,
    field: undefined,
    fieldElevationM: undefined,
    gnssAltitudeDatum: 'auto',
    homeSites: [],
    instructorGroups: undefined,
    runways: ['10', '28', '06'],
  };
  return { cfg, db: openDb(cfg.dbPath) };
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const noSleep = async () => {};

describe('runSync end to end', () => {
  it('indexes, joins, downloads, validates and derives a season', async () => {
    const { cfg, db } = setup();
    const mock = mockFetch();
    const log: string[] = [];
    const report = await runSync(cfg, db, {
      years: [2025, 2026],
      fetch: mock.fetch,
      sleep: noSleep,
      log: (l) => log.push(l),
    });

    expect(report.errors).toEqual([]);
    expect(report.recordsSeen).toBe(5);
    expect(report.matchTiers).toEqual({
      'kist-id': 2,
      registration: 1,
      callsign: 0,
      'type-rule': 1,
      unmatched: 1,
    });
    expect(report.unmatchedWithTrace).toEqual([
      { uuid: 'u-3', date: '2026-06-14', registration: '', type: '' },
    ]);
    expect(report.filesDownloaded).toBe(2);
    expect(report.filesRejected).toBe(1);
    expect(report.rejected[0]).toMatchObject({
      uuid: 'u-2',
      reason: expect.stringMatching(/SPA shell/),
    });
    expect(mock.s3Calls().some((u) => u.includes('u-5'))).toBe(false);
    expect(report.tracesDerived).toBe(2);
    expect(report.datumMethods).toEqual({ 'field-p10': 2 });
    expect(report.impliedFieldAmslMedianM).toBeCloseTo(FIXTURE_FIELD_ELEVATION_M, 0);
    expect(readMeta(db, FIELD_META_KEY)).toEqual({
      lat: FIXTURE_REF.lat,
      lon: FIXTURE_REF.lon,
      elevationM: FIXTURE_FIELD_ELEVATION_M,
      source: 'club.json',
    });

    const f1 = db.select().from(flight).where(eq(flight.uuid, 'u-1')).get()!;
    expect(f1).toMatchObject({
      matchTier: 'kist-id',
      launchMethod: 'winch',
      isHomeDeparture: true,
      isFis: true,
      isTraining: true,
      trainingConfidence: 'high',
      igcStatus: 'downloaded',
    });
    expect(f1.rawJson).toContain('ignored-extra-field');
    expect(db.select().from(flight).where(eq(flight.uuid, 'u-2')).get()).toMatchObject({
      matchTier: 'registration',
      igcStatus: 'rejected',
      isTraining: false,
    });
    expect(db.select().from(flight).where(eq(flight.uuid, 'u-3')).get()).toMatchObject({
      isHomeDeparture: null,
      aircraftId: null,
    });

    const visitor = db.select().from(aircraft).where(eq(aircraft.registration, 'G-CKHH')).get();
    expect(visitor).toMatchObject({
      isVisitor: true,
      classSource: 'type-rule',
      class: 'glider',
      seats: 2,
    });
    expect(
      db.select().from(aircraft).where(eq(aircraft.registration, 'G-CLPX')).get(),
    ).toMatchObject({ classSource: 'fleet-table', isClub: true, apiSeats: 2 });

    const pilots = db.select().from(pilot).all();
    expect(pilots.find((p) => p.gaAccountId === 100)).toMatchObject({ isInstructor: true });
    expect(pilots.find((p) => p.normalisedName === 'visiting pilot')).toMatchObject({
      gaAccountId: null,
    });
    expect(JSON.stringify(pilots)).not.toContain('example.org'); // no contact details stored

    const t1 = db.select().from(trace).where(eq(trace.flightUuid, 'u-1')).get()!;
    expect(t1).toMatchObject({
      parseStatus: 'ok',
      datumMethod: 'field-p10',
      datumChannel: 'gnss',
      amslMethod: 'gnss-egm96',
      gnssDatum: 'ellipsoid',
      gnssDatumBasis: 'field-elevation',
      fixCount: 529,
    });
    expect(Math.abs(t1.maxAltAglFieldM! - 400)).toBeLessThan(2);
    expect(Math.abs(t1.maxAltAmslM! - (FIXTURE_FIELD_ELEVATION_M + 400))).toBeLessThan(2);

    // A geoid-referenced source is recognised and its heights are not shifted by N.
    const t3 = db.select().from(trace).where(eq(trace.flightUuid, 'u-3')).get()!;
    expect(t3).toMatchObject({
      amslMethod: 'gnss-as-recorded',
      gnssDatum: 'geoid',
      gnssDatumBasis: 'field-elevation',
    });
    expect(Math.abs(t3.maxAltAmslM! - (FIXTURE_FIELD_ELEVATION_M + 400))).toBeLessThan(2);
    expect(Math.abs(t3.impliedFieldAmslM! - FIXTURE_FIELD_ELEVATION_M)).toBeLessThan(2);
    expect(report.gnssDatums).toEqual({
      'ellipsoid/field-elevation': 1,
      'geoid/field-elevation': 1,
    });
    expect(report.fieldElevationM).toBe(FIXTURE_FIELD_ELEVATION_M);
    expect(report.warnings).toEqual([]);
    // Two circuits roll too little to measure a runway, and too few traces to warn about it.
    expect(report.runways).toEqual([]);
    for (let lod = 0; lod < 4; lod++)
      expect(existsSync(derivedPath(cfg.derivedDir, 'u-1', lod))).toBe(true);
    const l0 = decodeTrace(
      new Uint8Array(gunzipSync(readFileSync(derivedPath(cfg.derivedDir, 'u-1', 0)))),
    );
    expect(l0.firstUtc).toBe(Date.parse('2026-06-14T12:00:00Z') / 1000);

    expect(db.select().from(syncRun).get()).toMatchObject({
      status: 'ok',
      filesDownloaded: 2,
      filesRejected: 1,
      unmatchedWithTrace: 1,
    });
    expect(log.join('\n')).not.toContain(KEY);
  });

  it('is idempotent: a second run skips valid files, re-derives nothing and keeps overrides', async () => {
    const { cfg, db } = setup();
    const first = mockFetch();
    await runSync(cfg, db, { years: [2026], fetch: first.fetch, sleep: noSleep });
    db.update(flight).set({ isTrainingOverride: false }).where(eq(flight.uuid, 'u-1')).run();

    const second = mockFetch();
    const report = await runSync(cfg, db, { years: [2026], fetch: second.fetch, sleep: noSleep });
    expect(report.filesSkipped).toBe(2);
    expect(report.filesDownloaded).toBe(0);
    expect(second.s3Calls()).toEqual(['https://s3.test/media/igc/u-2/shell.igc']); // rejected files are retried
    expect(report.tracesDerived).toBe(0);
    expect(db.select().from(flight).where(eq(flight.uuid, 'u-1')).get()).toMatchObject({
      isTrainingOverride: false,
      isTraining: true,
    });
    expect(db.select().from(syncRun).all()).toHaveLength(2);

    // Traces derived by older logic are re-derived even though their files are unchanged.
    db.update(trace).set({ deriveVersion: 1 }).where(eq(trace.flightUuid, 'u-1')).run();
    const third = await runSync(cfg, db, {
      years: [2026],
      fetch: mockFetch().fetch,
      sleep: noSleep,
    });
    expect(third.tracesDerived).toBe(1);
  });

  it('warns when the measured field elevation disagrees with the configured one', async () => {
    const { cfg, db } = setup();
    const report = await runSync({ ...cfg, fieldElevationM: 300 }, db, {
      years: [2026],
      fetch: mockFetch().fetch,
      sleep: noSleep,
    });
    expect(report.errors).toEqual([]);
    expect(report.warnings.join('\n')).toMatch(/differs from the configured 300 m/);
  });

  it('resumes an interrupted download and repairs a corrupted local file', async () => {
    const { cfg, db } = setup();
    const partial = await runSync(cfg, db, {
      years: [2026],
      limit: 1,
      fetch: mockFetch().fetch,
      sleep: noSleep,
    });
    expect(partial.filesDownloaded).toBe(1);

    const rest = await runSync(cfg, db, {
      years: [2026],
      fetch: mockFetch().fetch,
      sleep: noSleep,
    });
    expect(rest.filesSkipped).toBe(1);
    expect(rest.filesDownloaded).toBe(1);

    const f3 = db.select().from(flight).where(eq(flight.uuid, 'u-3')).get()!;
    writeFileSync(f3.igcPath!, 'AXXX truncated');
    const repair = await runSync(cfg, db, {
      years: [2026],
      fetch: mockFetch().fetch,
      sleep: noSleep,
    });
    expect(repair.filesDownloaded).toBe(1);
    expect(repair.tracesDerived).toBe(0); // same content hash as before
  });

  it('fails fast on a rejected key, records the failed run, and never leaks the key', async () => {
    const { cfg, db } = setup();
    const mock = mockFetch();
    const err = await runSync({ ...cfg, key: 'WRONG-KEY' }, db, {
      years: [2026],
      fetch: mock.fetch,
      sleep: noSleep,
    }).catch((e: unknown) => e as Error);
    expect(err).toMatchObject({ kind: 'auth' });
    expect(mock.calls).toHaveLength(1); // preflight only
    const run = db.select().from(syncRun).get()!;
    expect(run.status).toBe('failed');
    expect(run.errorsJson).toMatch(/GA_KEY/);
    expect(run.errorsJson).not.toContain('WRONG-KEY');
  });

  it('diagnoses a wrong club schema from the preflight', async () => {
    const { cfg, db } = setup();
    await expect(
      runSync(cfg, db, {
        years: [2026],
        fetch: mockFetch({ clubStatus: 404 }).fetch,
        sleep: noSleep,
      }),
    ).rejects.toMatchObject({
      kind: 'schema-not-found',
    });
  });
});

describe('checks on the newest traces', () => {
  /** `n` flights with traces on successive days, oldest first: igc/t-1/ … igc/t-n/. */
  const season = (n: number, site = 'GB-0392') =>
    Array.from({ length: n }, (_, i) =>
      flightRecord({
        id: i + 1,
        uuid: `t-${i + 1}`,
        datum: `2026-06-${String(i + 1).padStart(2, '0')}`,
        kist_id: 7,
        registratie: 'G-CLPX',
        vertrek_vliegveld: site,
        igc: `igc/t-${i + 1}/a.igc`,
      }),
    );
  const { airfield_icao, ...clubWithoutCode } = API.club;

  const run = async (mock: MockOptions, download = true) => {
    const { cfg, db } = setup();
    const report = await runSync(cfg, db, {
      years: [2026],
      fetch: mockFetch(mock).fetch,
      sleep: noSleep,
      download,
      derive: false,
    });
    return { report, db, status: db.select().from(syncRun).get()!.status };
  };

  it('recognises the home field from airfield_abr', async () => {
    const club = { ...clubWithoutCode, airfield_abr: airfield_icao };
    const { report, db, status } = await run({ club, flights: season(20) }, false);
    expect(report.errors).toEqual([]);
    expect(status).toBe('ok');
    expect(
      db
        .select()
        .from(flight)
        .all()
        .every((f) => f.isHomeDeparture),
    ).toBe(true);
  });

  it('fails the run when no recent flight counts as home', async () => {
    const { report, status } = await run({ club: clubWithoutCode, flights: season(20) }, false);
    expect(report.errors).toEqual([expect.stringMatching(/departed from the home field/)]);
    expect(status).toBe('failed');
  });

  it('does not judge home departures on a handful of flights', async () => {
    const { report } = await run({ flights: season(19, 'Upwood') }, false);
    expect(report.errors).toEqual([]);
  });

  it('fails the run, every time, while the newest traces are all refused', async () => {
    const { cfg, db } = setup();
    const flights = season(5);
    const sync = (refuse: string[]) =>
      runSync(cfg, db, {
        years: [2026],
        fetch: mockFetch({ flights, refuse }).fetch,
        sleep: noSleep,
        derive: false,
      });
    const refuse = ['/t-3/', '/t-4/', '/t-5/'];
    for (let night = 0; night < 2; night++) {
      expect((await sync(refuse)).errors).toEqual([expect.stringMatching(/all refused/)]);
    }
    expect((await sync([])).errors).toEqual([]);
    expect(
      db
        .select()
        .from(syncRun)
        .all()
        .map((r) => r.status),
    ).toEqual(['failed', 'failed', 'ok']);
  });

  it('tolerates refused files when a newer trace downloads', async () => {
    const { report, status } = await run({
      flights: season(5),
      refuse: ['/t-1/', '/t-2/', '/t-3/', '/t-4/'],
    });
    expect(report.filesRejected).toBe(4);
    expect(report.errors).toEqual([]);
    expect(status).toBe('ok');
  });
});
