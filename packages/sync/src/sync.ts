import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { and, desc, eq, inArray, isNotNull, like, sql } from 'drizzle-orm';
import {
  classifyTraining,
  decodeTrace,
  describeStrip,
  estimateRunway,
  estimateRunways,
  groundRollSegments,
  groupDesignators,
  makeEnu,
  quantile,
  runwayDesignator,
  type LatLon,
  type RollSegment,
  type RunwayStripEstimate,
} from '@swgc/core';
import {
  aircraft,
  deleteMeta,
  derivedTracePath,
  FIELD_META_KEY,
  flight,
  pilot,
  pilotAlias,
  RUNWAY_META_KEY,
  RUNWAYS_META_KEY,
  syncRun,
  trace,
  writeMeta,
  type Db,
  type FieldMeta,
  type IgcStatus,
  type MatchTier,
  type RunwayStripMeta,
  type RunwaysMeta,
} from '@swgc/db';
import type { z } from 'zod';
import { errorMessage, GlidingAppClient, sleep, SyncError, type FetchLike } from './client.ts';
import type { SyncConfig } from './config.ts';
import { DERIVE_VERSION, deriveTrace, emptySummary, type TraceSummary } from './derive.ts';
import { downloadIgc, hasValidLocalFile, igcLocalPath } from './download.ts';
import {
  AircraftResolver,
  ApiAccountSchema,
  ApiAircraftSchema,
  accountNameKeys,
  loadFleetTable,
  loadTypeRules,
  PilotDirectory,
  type AircraftMatch,
  type ApiAircraft,
  type FleetEntry,
  type PilotRef,
  type TypeRule,
} from './join.ts';
import {
  ApiFlightSchema,
  ClubSchema,
  homeSiteMatcher,
  normaliseLaunchMethod,
  type ApiFlight,
  type Club,
} from './records.ts';

export interface SyncOptions {
  years: number[];
  /** Run the download stage (default true). */
  download?: boolean | undefined;
  /** Run the derive stage (default true). */
  derive?: boolean | undefined;
  /** Stop after this many download attempts (for staged or test runs). */
  limit?: number | undefined;
  fleet?: FleetEntry[] | undefined;
  typeRules?: TypeRule[] | undefined;
  fetch?: FetchLike | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  log?: ((line: string) => void) | undefined;
  now?: (() => Date) | undefined;
}

export interface UnmatchedTrace {
  uuid: string;
  date: string;
  registration: string;
  type: string;
}

export interface SyncReport {
  runId: number;
  years: number[];
  field: LatLon | null;
  recordsSeen: number;
  flightsUpserted: number;
  matchTiers: Record<MatchTier, number>;
  unmatchedWithTrace: UnmatchedTrace[];
  filesDownloaded: number;
  filesSkipped: number;
  filesRejected: number;
  rejected: Array<{ uuid: string; reason: string }>;
  tracesDerived: number;
  datumMethods: Record<string, number>;
  amslMethods: Record<string, number>;
  /** Counts by "datum/basis", e.g. "geoid/field-elevation". */
  gnssDatums: Record<string, number>;
  /** Airfield elevation AMSL used for derivation (config, else club.json), metres. */
  fieldElevationM: number | null;
  impliedFieldAmslMedianM: number | null;
  impliedFieldAmslCount: number;
  /** Ground datums rejected as implausible for the field elevation (flights left uncalibrated). */
  datumsRejected: number;
  /** Runway strips measured from ground rolls after deriving, busiest first. */
  runways: RunwayStripMeta[];
  /** Findings worth a human look that do not fail the run. */
  warnings: string[];
  /** Unexpected failures. Any entry makes the run fail (non-zero exit). */
  errors: string[];
}

/** Measured and configured field elevation disagreeing by more than this is reported. */
const FIELD_ELEVATION_TOLERANCE_M = 10;

const MAX_STORED_ERRORS = 200;

/** The newest flights with traces checked for a home departure, and the fewest worth judging. */
const HOME_CHECK_FLIGHTS = 50;
const HOME_CHECK_MIN_FLIGHTS = 20;

/** This many of the newest traces all refused means downloads are broken, not one bad file. */
const REFUSED_CHECK_FLIGHTS = 3;

/**
 * One-shot sync: preflight → reference data → index → download → derive → audit.
 * Every stage is idempotent and resumable: state lives in SQLite, updated per record/file.
 */
export async function runSync(cfg: SyncConfig, db: Db, opts: SyncOptions): Promise<SyncReport> {
  const log = opts.log ?? (() => {});
  const nowIso = (): string => (opts.now?.() ?? new Date()).toISOString();
  const client = new GlidingAppClient({
    schema: cfg.schema,
    key: cfg.key,
    baseUrl: cfg.gaBaseUrl,
    fetch: opts.fetch,
    sleep: opts.sleep,
  });

  const report: SyncReport = {
    runId: 0,
    years: opts.years,
    field: null,
    recordsSeen: 0,
    flightsUpserted: 0,
    matchTiers: { 'kist-id': 0, registration: 0, callsign: 0, 'type-rule': 0, unmatched: 0 },
    unmatchedWithTrace: [],
    filesDownloaded: 0,
    filesSkipped: 0,
    filesRejected: 0,
    rejected: [],
    tracesDerived: 0,
    datumMethods: {},
    amslMethods: {},
    gnssDatums: {},
    fieldElevationM: null,
    impliedFieldAmslMedianM: null,
    impliedFieldAmslCount: 0,
    datumsRejected: 0,
    runways: [],
    warnings: [],
    errors: [],
  };
  report.runId = db
    .insert(syncRun)
    .values({ startedAt: nowIso(), years: opts.years.join(','), status: 'running' })
    .returning({ id: syncRun.id })
    .get().id;

  const finish = (status: 'ok' | 'failed'): void => {
    db.update(syncRun)
      .set({
        finishedAt: nowIso(),
        status,
        recordsSeen: report.recordsSeen,
        flightsUpserted: report.flightsUpserted,
        filesDownloaded: report.filesDownloaded,
        filesRejected: report.filesRejected,
        tracesDerived: report.tracesDerived,
        unmatchedWithTrace: report.unmatchedWithTrace.length,
        errorsJson: JSON.stringify(report.errors.slice(0, MAX_STORED_ERRORS)),
      })
      .where(eq(syncRun.id, report.runId))
      .run();
  };

  try {
    // 1. Preflight — fails fast on network, schema or key problems.
    log('[1/5] preflight: club.json');
    const club = ClubSchema.parse(await client.club());
    const field = resolveField(club, cfg);
    report.field = field;
    const isHome = homeSiteMatcher([
      club.airfield_abr,
      club.airfield_icao,
      club.name,
      club.airfield,
      ...cfg.homeSites,
    ]);
    // club.json's `airfield_altitude` does not state units; 2026 GNSS ground fixes (median
    // 25 m on the field) confirm metres. An explicit FIELD_ELEVATION_M always wins.
    const fieldElevationM = cfg.fieldElevationM ?? club.airfield_altitude ?? undefined;
    report.fieldElevationM = fieldElevationM ?? null;
    log(
      `      airfield reference ${field.lat}, ${field.lon}; elevation ${fieldElevationM ?? 'unknown'} m AMSL`,
    );
    // The API measures proximity and "airborne" around the same reference the traces used.
    const fieldMeta: FieldMeta = {
      lat: field.lat,
      lon: field.lon,
      elevationM: fieldElevationM ?? null,
      source: cfg.field ? 'config' : 'club.json',
    };
    writeMeta(db, FIELD_META_KEY, fieldMeta, nowIso());

    // 2. Reference data.
    log('[2/5] reference data: aircraft, active and inactive accounts');
    const apiAircraft = parseRows(
      ApiAircraftSchema,
      await client.aircraft(),
      'aircraft.json',
      report,
    );
    const { active, inactive } = await client.accounts();
    const accounts = [
      ...parseRows(ApiAccountSchema, active, 'accounts.json', report),
      ...parseRows(ApiAccountSchema, inactive, 'accounts.json?inactive=1', report),
    ];
    const fleet = opts.fleet ?? loadFleetTable();
    const resolver = new AircraftResolver(apiAircraft, fleet, opts.typeRules ?? loadTypeRules());
    const pilots = new PilotDirectory(accounts, cfg.instructorGroups);
    const aircraftIds = upsertFleet(db, resolver, fleet, apiAircraft, nowIso());
    const pilotIds = new PilotIds(db, pilots, nowIso());
    log(
      `      ${apiAircraft.length} API aircraft, ${fleet.length} curated, ${accounts.length} accounts`,
    );

    // 3. Index.
    for (const year of opts.years) {
      log(`[3/5] index: flights.json?year=${year}`);
      const rows = parseRows(
        ApiFlightSchema,
        await client.flights(year),
        `flights.json?year=${year}`,
        report,
      );
      report.recordsSeen += rows.length;
      indexFlights(db, rows, {
        resolver,
        pilots,
        pilotIds,
        aircraftIds,
        isHome,
        report,
        now: nowIso(),
        log,
      });
      log(`      ${rows.length} records, ${rows.filter((r) => r.igc?.trim()).length} with traces`);
    }

    // 4. Download.
    if (opts.download ?? true) await downloadStage(cfg, db, opts, report, log);

    // 5. Derive.
    if (opts.derive ?? true) {
      deriveStage(cfg, db, field, fieldElevationM, report, log, nowIso);
      measureRunway(cfg, db, field, report, log, nowIso);
    }
    summariseTraces(db, report);
    checkRecentTraces(db, opts, report);
  } catch (err) {
    report.errors.push(errorMessage(err));
    finish('failed');
    throw err;
  }

  finish(report.errors.length ? 'failed' : 'ok');
  return report;
}

/**
 * Catch upstream changes that leave each record valid but the result useless. Both checks look at
 * the newest flights with traces, not at this run's work, so the run keeps failing until the
 * problem clears, and an old file that is permanently missing does not trip them.
 */
function checkRecentTraces(db: Db, opts: SyncOptions, report: SyncReport): void {
  const recent = db
    .select({ isHome: flight.isHomeDeparture, igcStatus: flight.igcStatus })
    .from(flight)
    .where(
      and(
        eq(flight.isDeleted, false),
        isNotNull(flight.igcKey),
        inArray(sql`substr(${flight.date}, 1, 4)`, opts.years.map(String)),
      ),
    )
    .orderBy(desc(flight.date), desc(flight.startTime), flight.uuid)
    .limit(HOME_CHECK_FLIGHTS)
    .all();

  if (recent.length >= HOME_CHECK_MIN_FLIGHTS && !recent.some((f) => f.isHome)) {
    report.errors.push(
      `none of the ${recent.length} newest flights with traces departed from the home field, so the default view will not show them: check the site code in club.json, or set HOME_SITES`,
    );
  }

  const newest = recent.slice(0, REFUSED_CHECK_FLIGHTS);
  if (
    (opts.download ?? true) &&
    newest.length === REFUSED_CHECK_FLIGHTS &&
    newest.every((f) => f.igcStatus === 'rejected')
  ) {
    report.errors.push(
      `the ${newest.length} newest traces were all refused (${report.filesRejected} refused in this run): check IGC_BASE_URL and access to the media bucket`,
    );
  }
}

function resolveField(club: Club, cfg: SyncConfig): LatLon {
  if (cfg.field) return cfg.field;
  if (club.airfield_latitude != null && club.airfield_longitude != null) {
    return { lat: club.airfield_latitude, lon: club.airfield_longitude };
  }
  throw new SyncError(
    'bad-payload',
    'club.json has no airfield_latitude/longitude; set FIELD_LAT and FIELD_LON.',
  );
}

/** Validate each row; report failures by index and field path only (rows contain personal data). */
function parseRows<S extends z.ZodType>(
  schema: S,
  rows: unknown[],
  what: string,
  report: SyncReport,
): Array<z.infer<S>> {
  const out: Array<z.infer<S>> = [];
  rows.forEach((row, i) => {
    const r = schema.safeParse(row);
    if (r.success) out.push(r.data);
    else
      report.errors.push(
        `${what}[${i}]: invalid record (${r.error.issues.map((x) => x.path.join('.') || '(root)').join(', ')})`,
      );
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Reference data

function upsertFleet(
  db: Db,
  resolver: AircraftResolver,
  fleet: readonly FleetEntry[],
  api: readonly ApiAircraft[],
  now: string,
): Map<string, number> {
  const ids = new Map<string, number>();
  const registrations = new Set<string>();
  for (const f of fleet)
    registrations.add(
      resolver.resolve({ kist_id: null, registratie: f.registration, type: null }).registration!,
    );
  for (const a of api)
    registrations.add(
      resolver.resolve({ kist_id: a.id, registratie: null, type: null }).registration!,
    );

  db.transaction(() => {
    for (const registration of registrations) {
      const entry = resolver.fleetEntry(registration);
      const apiRow = resolver.apiFor(registration);
      const values = {
        gaId: apiRow?.id ?? null,
        registration,
        registrationRaw: apiRow?.registratie ?? entry?.registration ?? registration,
        callsign: apiRow?.callsign ?? null,
        type: entry?.type ?? apiRow?.type ?? null,
        class: entry?.class ?? null,
        seats: entry?.seats ?? null,
        classSource: entry ? ('fleet-table' as const) : ('none' as const),
        isClub: entry?.club ?? false,
        isVisitor: false,
        apiSeats: apiRow?.pilots ?? null,
        apiConfiguration: apiRow?.configuration ?? null,
        updatedAt: now,
      };
      const { registration: _key, ...update } = values;
      const row = db
        .insert(aircraft)
        .values(values)
        .onConflictDoUpdate({ target: aircraft.registration, set: update })
        .returning({ id: aircraft.id })
        .get();
      ids.set(registration, row.id);
    }
  });
  return ids;
}

/** Maps resolved pilot references to `pilot` rows, creating name-only pilots on demand. */
class PilotIds {
  readonly #db: Db;
  readonly #now: string;
  readonly #byAccount = new Map<number, number>();
  readonly #byName = new Map<string, number>();

  constructor(db: Db, directory: PilotDirectory, now: string) {
    this.#db = db;
    this.#now = now;
    db.transaction(() => {
      for (const account of directory.accounts.values()) this.#upsertAccount(directory, account.id);
    });
  }

  #upsertAccount(directory: PilotDirectory, accountId: number): void {
    const db = this.#db;
    const ref = directory.resolve(accountId, null)!;
    const account = directory.accounts.get(accountId)!;
    const fields = {
      displayName: ref.displayName,
      isInstructor: directory.isInstructor(accountId),
      isActive: account.is_active,
      updatedAt: this.#now,
    };

    let row =
      db.select({ id: pilot.id }).from(pilot).where(eq(pilot.gaAccountId, accountId)).get() ??
      // Adopt a name-only pilot created before this account was known.
      db
        .select({ id: pilot.id })
        .from(pilot)
        .where(and(eq(pilot.normalisedName, ref.normalisedName), sql`${pilot.gaAccountId} is null`))
        .get();
    if (row) {
      db.update(pilot)
        .set({ ...fields, gaAccountId: accountId })
        .where(eq(pilot.id, row.id))
        .run();
    } else {
      const taken = db
        .select({ id: pilot.id })
        .from(pilot)
        .where(eq(pilot.normalisedName, ref.normalisedName))
        .get();
      const normalisedName = taken ? `${ref.normalisedName} #${accountId}` : ref.normalisedName;
      row = db
        .insert(pilot)
        .values({ ...fields, gaAccountId: accountId, normalisedName })
        .returning({ id: pilot.id })
        .get();
    }
    this.#byAccount.set(accountId, row.id);
    for (const alias of accountNameKeys(account)) {
      if (alias !== ref.normalisedName) {
        db.insert(pilotAlias).values({ pilotId: row.id, alias }).onConflictDoNothing().run();
      }
    }
  }

  idFor(ref: PilotRef | null): number | null {
    if (!ref) return null;
    if (ref.accountId != null) return this.#byAccount.get(ref.accountId) ?? null;
    const cached = this.#byName.get(ref.normalisedName);
    if (cached !== undefined) return cached;

    const db = this.#db;
    const id =
      db
        .select({ id: pilotAlias.pilotId })
        .from(pilotAlias)
        .where(eq(pilotAlias.alias, ref.normalisedName))
        .get()?.id ??
      db
        .select({ id: pilot.id })
        .from(pilot)
        .where(eq(pilot.normalisedName, ref.normalisedName))
        .get()?.id ??
      db
        .insert(pilot)
        .values({
          displayName: ref.displayName,
          normalisedName: ref.normalisedName,
          updatedAt: this.#now,
        })
        .returning({ id: pilot.id })
        .get().id;
    this.#byName.set(ref.normalisedName, id);
    return id;
  }
}

// ---------------------------------------------------------------------------------------------
// Index

interface IndexContext {
  resolver: AircraftResolver;
  pilots: PilotDirectory;
  pilotIds: PilotIds;
  aircraftIds: Map<string, number>;
  isHome: (site: string | null | undefined) => boolean | null;
  report: SyncReport;
  now: string;
  log: (line: string) => void;
}

function indexFlights(db: Db, rows: readonly ApiFlight[], ctx: IndexContext): void {
  const { report } = ctx;
  const uuids = rows.map((r) => r.uuid);
  const existing = new Map<string, { igcKey: string | null }>();
  for (let i = 0; i < uuids.length; i += 500) {
    const chunk = uuids.slice(i, i + 500);
    for (const row of db
      .select({ uuid: flight.uuid, igcKey: flight.igcKey })
      .from(flight)
      .where(inArray(flight.uuid, chunk))
      .all()) {
      existing.set(row.uuid, row);
    }
  }

  db.transaction(() => {
    for (const r of rows) {
      const match = ctx.resolver.resolve({
        kist_id: r.kist_id ?? null,
        registratie: r.registratie ?? null,
        type: r.type ?? null,
      });
      report.matchTiers[match.tier]++;
      const aircraftId = aircraftIdFor(db, match, r, ctx);
      const igcKey = r.igc?.trim() || null;
      const isDeleted = r.is_deleted === true;

      if (match.tier === 'unmatched' && igcKey && !isDeleted) {
        const u = {
          uuid: r.uuid,
          date: r.datum,
          registration: r.registratie ?? '',
          type: r.type ?? '',
        };
        report.unmatchedWithTrace.push(u);
        ctx.log(
          `      UNMATCHED with trace: ${u.uuid} ${u.date} registration=${JSON.stringify(u.registration)} type=${JSON.stringify(u.type)}`,
        );
      }

      const p1 = ctx.pilots.resolve(r.gezagvoerder_id, r.gezagvoerder_naam);
      const p2 = ctx.pilots.resolve(r.tweede_inzittende_id, r.tweede_inzittende_naam);
      const launchMethod = normaliseLaunchMethod(r.start_methode);
      const verdict = classifyTraining({
        aircraftClass: match.fleet?.class ?? match.rule?.class ?? null,
        seats: match.fleet?.seats ?? match.rule?.seats ?? null,
        launchMethod,
        isFis: r.is_fis ?? null,
        apiIsTraining: r.is_training ?? null,
        hasP2: p2 !== null,
        p1IsInstructor: ctx.pilots.isInstructor(p1?.accountId ?? null),
        p2IsInstructor: ctx.pilots.isInstructor(p2?.accountId ?? null),
        p2IsMember: p2?.accountId != null,
      });

      const base = {
        gaId: r.id,
        date: r.datum,
        aircraftId,
        matchTier: match.tier,
        registrationRaw: r.registratie ?? null,
        typeRaw: r.type ?? null,
        p1PilotId: ctx.pilotIds.idFor(p1),
        p2PilotId: ctx.pilotIds.idFor(p2),
        p1NameRaw: r.gezagvoerder_naam?.trim() || null,
        p2NameRaw: r.tweede_inzittende_naam?.trim() || null,
        launchMethod,
        departureSite: r.vertrek_vliegveld?.trim() || null,
        arrivalSite: r.aankomst_vliegveld?.trim() || null,
        isHomeDeparture: ctx.isHome(r.vertrek_vliegveld),
        startTime: r.start_tijd ?? null,
        landTime: r.landings_tijd ?? null,
        durationMin: r.vluchtduur ?? null,
        isFis: r.is_fis ?? null,
        apiIsTraining: r.is_training ?? null,
        isPrivate: r.is_prive ?? null,
        isTraining: verdict.isTraining,
        trainingConfidence: verdict.confidence,
        trainingReason: verdict.reason,
        isDeleted,
        rawJson: JSON.stringify(r),
        syncedAt: ctx.now,
      };
      // A new or changed storage key resets the download state; otherwise keep it.
      const prev = existing.get(r.uuid);
      const igcState =
        prev && prev.igcKey === igcKey
          ? {}
          : {
              igcKey,
              igcStatus: (igcKey ? 'pending' : 'none') as IgcStatus,
              igcPath: null,
              igcSha256: null,
              igcBytes: null,
              igcError: null,
            };
      // `isTrainingOverride` is deliberately absent: the sync never writes it.
      db.insert(flight)
        .values({
          uuid: r.uuid,
          igcKey,
          igcStatus: igcKey ? 'pending' : 'none',
          ...base,
          ...igcState,
        })
        .onConflictDoUpdate({ target: flight.uuid, set: { ...base, ...igcState } })
        .run();
      report.flightsUpserted++;
    }
  });
}

function aircraftIdFor(
  db: Db,
  match: AircraftMatch,
  r: ApiFlight,
  ctx: IndexContext,
): number | null {
  if (!match.registration) return null;
  const known = ctx.aircraftIds.get(match.registration);
  if (known !== undefined) return known;
  // Visiting or privately-based aircraft classified by type rule. Never overwrite an existing row.
  db.insert(aircraft)
    .values({
      registration: match.registration,
      registrationRaw: r.registratie ?? '',
      type: r.type ?? null,
      class: match.rule?.class ?? null,
      seats: match.rule?.seats ?? null,
      classSource: match.rule ? 'type-rule' : 'none',
      isClub: false,
      isVisitor: true,
      updatedAt: ctx.now,
    })
    .onConflictDoNothing()
    .run();
  const id = db
    .select({ id: aircraft.id })
    .from(aircraft)
    .where(eq(aircraft.registration, match.registration))
    .get()!.id;
  ctx.aircraftIds.set(match.registration, id);
  return id;
}

// ---------------------------------------------------------------------------------------------
// Download

async function downloadStage(
  cfg: SyncConfig,
  db: Db,
  opts: SyncOptions,
  report: SyncReport,
  log: (line: string) => void,
): Promise<void> {
  const years = opts.years.map(String);
  const rows = db
    .select({
      uuid: flight.uuid,
      date: flight.date,
      igcKey: flight.igcKey,
      igcStatus: flight.igcStatus,
      igcPath: flight.igcPath,
      igcSha256: flight.igcSha256,
    })
    .from(flight)
    .where(
      and(
        eq(flight.isDeleted, false),
        isNotNull(flight.igcKey),
        inArray(sql`substr(${flight.date}, 1, 4)`, years),
      ),
    )
    .orderBy(flight.date, flight.uuid)
    .all();
  log(`[4/5] download: ${rows.length} flights with traces`);

  const wait = opts.sleep ?? sleep;
  let attempts = 0;
  for (const row of rows) {
    if (row.igcStatus === 'downloaded' && hasValidLocalFile(row.igcPath, row.igcSha256)) {
      report.filesSkipped++;
      continue;
    }
    if (opts.limit !== undefined && attempts >= opts.limit) {
      log(`      stopping after ${opts.limit} download attempts (--limit)`);
      break;
    }
    if (row.igcStatus === 'downloaded')
      log(`      ${row.uuid}: local file missing or hash mismatch, re-downloading`);
    if (attempts > 0 && cfg.downloadDelayMs > 0) await wait(cfg.downloadDelayMs);
    attempts++;

    const dest = igcLocalPath(cfg.igcDir, row.date, row.uuid, row.igcKey!);
    const outcome = await downloadIgc(cfg.igcBaseUrl + row.igcKey!, dest, {
      fetch: opts.fetch,
      sleep: opts.sleep,
    });
    if (outcome.status === 'downloaded') {
      report.filesDownloaded++;
      db.update(flight)
        .set({
          igcStatus: 'downloaded',
          igcPath: dest,
          igcSha256: outcome.sha256,
          igcBytes: outcome.bytes,
          igcError: null,
        })
        .where(eq(flight.uuid, row.uuid))
        .run();
    } else {
      db.update(flight)
        .set({ igcStatus: outcome.status, igcError: outcome.reason })
        .where(eq(flight.uuid, row.uuid))
        .run();
      if (outcome.status === 'rejected') {
        report.filesRejected++;
        report.rejected.push({ uuid: row.uuid, reason: outcome.reason });
        log(`      rejected ${row.uuid}: ${outcome.reason}`);
      } else {
        report.errors.push(`download ${row.uuid}: ${outcome.reason}`);
        log(`      ERROR ${row.uuid}: ${outcome.reason}`);
      }
    }
    if (attempts % 100 === 0)
      log(`      ${attempts} attempted, ${report.filesDownloaded} downloaded`);
  }
  log(
    `      ${report.filesDownloaded} downloaded, ${report.filesSkipped} already valid, ${report.filesRejected} rejected`,
  );
}

// ---------------------------------------------------------------------------------------------
// Derive

function deriveStage(
  cfg: SyncConfig,
  db: Db,
  field: LatLon,
  fieldElevationM: number | undefined,
  report: SyncReport,
  log: (line: string) => void,
  nowIso: () => string,
): void {
  const rows = db
    .select({
      uuid: flight.uuid,
      date: flight.date,
      igcPath: flight.igcPath,
      igcSha256: flight.igcSha256,
      traceSha256: trace.sourceSha256,
      deriveVersion: trace.deriveVersion,
    })
    .from(flight)
    .leftJoin(trace, eq(trace.flightUuid, flight.uuid))
    .where(and(eq(flight.igcStatus, 'downloaded'), eq(flight.isDeleted, false)))
    .all()
    .filter((r) => r.traceSha256 !== r.igcSha256 || r.deriveVersion !== DERIVE_VERSION);
  log(`[5/5] derive: ${rows.length} traces to parse (derive version ${DERIVE_VERSION})`);

  const fieldRef = { ref: field, elevationM: fieldElevationM, gnssDatum: cfg.gnssAltitudeDatum };
  for (const r of rows) {
    let summary: TraceSummary;
    try {
      summary = deriveTrace(r.igcPath!, r.uuid, r.date, fieldRef, cfg.derivedDir);
    } catch (err) {
      report.errors.push(`derive ${r.uuid}: ${errorMessage(err)}`);
      summary = emptySummary(
        'error',
        JSON.stringify([{ code: 'exception', message: errorMessage(err) }]),
      );
    }
    const values = { ...summary, sourceSha256: r.igcSha256!, derivedAt: nowIso() };
    db.insert(trace)
      .values({ flightUuid: r.uuid, ...values })
      .onConflictDoUpdate({ target: trace.flightUuid, set: values })
      .run();
    report.tracesDerived++;
    if (report.tracesDerived % 250 === 0) log(`      ${report.tracesDerived} derived`);
  }
}

/** Calibrated traces below this are too few to expect a runway measurement. */
const RUNWAY_EXPECTED_AFTER = 50;

/**
 * The corridor view's runway axes, which no API provides: measure each of the club's runway
 * strips (`RUNWAYS`) from the take-off and landing rolls in every calibrated trace.
 */
function measureRunway(
  cfg: SyncConfig,
  db: Db,
  field: LatLon,
  report: SyncReport,
  log: (line: string) => void,
  nowIso: () => string,
): void {
  const rows = db
    .select({ uuid: trace.flightUuid })
    .from(trace)
    .innerJoin(flight, eq(flight.uuid, trace.flightUuid))
    .where(
      and(
        eq(trace.parseStatus, 'ok'),
        eq(trace.datumMethod, 'field-p10'),
        eq(flight.isDeleted, false),
      ),
    )
    .all();
  const enu = makeEnu(field);
  const segments: RollSegment[] = [];
  /** Index into `rows` of each segment's flight. */
  const owner: number[] = [];
  for (const [k, { uuid }] of rows.entries()) {
    let t;
    try {
      t = decodeTrace(gunzipSync(readFileSync(derivedTracePath(cfg.derivedDir, uuid, 0))));
    } catch (err) {
      report.errors.push(`runway ${uuid}: ${errorMessage(err)}`);
      continue;
    }
    const e = new Float64Array(t.fixCount);
    const n = new Float64Array(t.fixCount);
    for (let i = 0; i < t.fixCount; i++) [e[i], n[i]] = enu.toEnu(t.lat[i]!, t.lon[i]!);
    const rolls = groundRollSegments(
      { length: t.fixCount, e, n, tUtcS: t.tEpochS },
      t.altAglFieldM,
      [0, 0],
    );
    for (const r of rolls) {
      segments.push(r);
      owner.push(k);
    }
  }

  const strips = cfg.runways.length
    ? estimateRunways(segments, cfg.runways)
    : dominantStrip(segments);
  const expected = rows.length >= RUNWAY_EXPECTED_AFTER;
  if (!strips.length) {
    log(`      runways: not measured (${segments.length} roll segments in ${rows.length} traces)`);
    if (expected) {
      report.warnings.push(
        `Could not measure the runways: only ${segments.length} ground-roll segments in ${rows.length} calibrated traces. The corridor view has no runway axes.`,
      );
    }
    return;
  }
  const ll7 = ([e, n]: readonly [number, number]) => {
    const p = enu.fromEnu(e, n);
    return { lat: Number(p.lat.toFixed(7)), lon: Number(p.lon.toFixed(7)) };
  };
  const measured = strips.map((est): RunwayStripMeta => {
    const centre = enu.fromEnu(est.centre[0], est.centre[1]);
    const end = (x: (typeof est.ends)[number]) => ({
      ...ll7(x.point),
      axisDeg: Math.round(x.axisDeg * 10) / 10,
    });
    return {
      designators: est.designators,
      path: est.path.map(ll7),
      ends: [end(est.ends[0]), end(est.ends[1])],
      lat: Number(centre.lat.toFixed(7)),
      lon: Number(centre.lon.toFixed(7)),
      axisDeg: Math.round(est.axisDeg * 10) / 10,
      lengthM: Math.round(est.lengthM),
      widthM: Math.round(est.widthM),
      segments: est.segments,
      flights: new Set(est.indices.map((i) => owner[i])).size,
      share: Math.round(est.share * 1000) / 1000,
      towardsAxisShare: Math.round(est.towardsAxisShare * 1000) / 1000,
    };
  });
  if (expected) {
    for (const g of groupDesignators(cfg.runways)) {
      if (!strips.some((s) => s.designators[0] === g[0])) {
        report.warnings.push(
          `Runway ${g.join('/')} is configured (RUNWAYS) but too few ground rolls follow it to measure; it has no corridor preset.`,
        );
      }
    }
  }
  const record: RunwaysMeta = { strips: measured, source: 'measured' };
  writeMeta(db, RUNWAYS_META_KEY, record, nowIso());
  // Superseded by the strips; the API would otherwise fall back to it if they were ever removed.
  deleteMeta(db, RUNWAY_META_KEY);
  report.runways = measured;
  for (const s of measured) {
    log(
      `      runway ${s.designators.join('/')} (${s.axisDeg}°T), ${s.lengthM} m rolled, from ${s.segments} roll segments in ${s.flights} flights`,
    );
  }
}

/** Without configured designators: the busiest strip, its ends named from its true heading. */
function dominantStrip(segments: readonly RollSegment[]): RunwayStripEstimate[] {
  const est = estimateRunway(segments);
  if (!est) return [];
  const designators = [runwayDesignator(est.axisDeg), runwayDesignator(est.axisDeg + 180)];
  return [{ ...est, ...describeStrip(segments, est), designators }];
}

function summariseTraces(db: Db, report: SyncReport): void {
  for (const r of db
    .select({
      k: sql<string>`coalesce(${trace.gnssDatum}, 'none') || '/' || coalesce(${trace.gnssDatumBasis}, '-')`,
      n: sql<number>`count(*)`,
    })
    .from(trace)
    .groupBy(trace.gnssDatum, trace.gnssDatumBasis)
    .all()) {
    report.gnssDatums[r.k] = r.n;
  }
  for (const r of db
    .select({ k: trace.datumMethod, n: sql<number>`count(*)` })
    .from(trace)
    .groupBy(trace.datumMethod)
    .all()) {
    report.datumMethods[r.k] = r.n;
  }
  for (const r of db
    .select({ k: trace.amslMethod, n: sql<number>`count(*)` })
    .from(trace)
    .groupBy(trace.amslMethod)
    .all()) {
    report.amslMethods[r.k] = r.n;
  }
  const implied = db
    .select({ v: trace.impliedFieldAmslM })
    .from(trace)
    .where(isNotNull(trace.impliedFieldAmslM))
    .all()
    .map((r) => r.v!);
  report.impliedFieldAmslCount = implied.length;
  report.impliedFieldAmslMedianM = implied.length ? quantile(implied, 0.5) : null;

  const measured = report.impliedFieldAmslMedianM;
  if (
    measured !== null &&
    report.fieldElevationM !== null &&
    Math.abs(measured - report.fieldElevationM) > FIELD_ELEVATION_TOLERANCE_M
  ) {
    report.warnings.push(
      `Measured field elevation ${measured.toFixed(1)} m AMSL (median of ${implied.length} traces) differs from the configured ${report.fieldElevationM} m by more than ${FIELD_ELEVATION_TOLERANCE_M} m — check FIELD_ELEVATION_M and the GNSS datum.`,
    );
  }
  const fallbacks = Object.entries(report.gnssDatums)
    .filter(([k]) => k.endsWith('/fallback'))
    .reduce((sum, [, n]) => sum + n, 0);
  const total = Object.values(report.gnssDatums).reduce((a, b) => a + b, 0);
  if (total && fallbacks / total > 0.5) {
    report.warnings.push(
      `${fallbacks} of ${total} traces have a GNSS datum from the fallback rather than evidence.`,
    );
  }
  report.datumsRejected = db
    .select({ n: sql<number>`count(*)` })
    .from(trace)
    .where(like(trace.parseWarnings, '%"implausible-datum"%'))
    .get()!.n;
  if (total && report.datumsRejected / total > 0.05) {
    report.warnings.push(
      `${report.datumsRejected} of ${total} ground datums were rejected as implausible for a ${report.fieldElevationM} m field — check FIELD_ELEVATION_M and the GNSS datum.`,
    );
  }
}
