import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { normaliseRegistration } from '@swgc/core';
import {
  AIRCRAFT_CLASSES,
  aircraft,
  flight,
  pilot,
  trace,
  type AircraftClass,
  type Db,
  type MatchTier,
} from '@swgc/db';
import { z } from 'zod';
import { mayIdentify, pseudonym, requestedFlight, type PublicIds } from './access.ts';
import { ApiError, resolveField, type AppContext, type FieldReference } from './context.ts';
import { evaluateGate, type CrossingJson, type GateQuery } from './gate.ts';
import {
  evaluateProximity,
  proximityDefinition,
  type ApproachJson,
  type HeightDatum,
} from './proximity.ts';
import { ID_RE, list, qBool, qDate, qEnum, qLatLon, qNumber, qSegment, round1 } from './query.ts';

export const DEFAULT_FLIGHT_LIMIT = 5000;
export const DEFAULT_RADIUS_M = 500;

export const filterShape = {
  class: list(z.enum(AIRCRAFT_CLASSES)),
  registration: list(z.string().max(20)),
  pilot: list(z.coerce.number().int().positive()),
  /** With `pilot`: also match flights where the person was P2. */
  includeP2: qBool,
  /** Effective training status: a human override wins over the rule. */
  training: qEnum(['all', 'yes', 'no']),
  from: qDate,
  to: qDate,
  launch: list(z.string().max(40)),
  site: list(z.string().max(80)),
  /** true: departed from the home field; false: away departures only. */
  home: qBool,
  durationMin: qNumber(z.number().min(0)),
  durationMax: qNumber(z.number().min(0)),
  /** Peak height of the flight, in `datum`. */
  heightMin: qNumber(),
  heightMax: qNumber(),
  /** Datum for heightMin, heightMax and ceiling: metres AMSL, or metres above the field datum. */
  datum: qEnum(['amsl', 'field']),
  hasTrace: qBool,
  /** "Passes within `radius` metres of this point while airborne, at or below `ceiling`". */
  near: qLatLon,
  radius: qNumber(z.number().min(10).max(20_000)),
  ceiling: qNumber(z.number().min(-500).max(20_000)),
  includeUncalibrated: qBool,
  /**
   * "Crosses this gate while airborne": `lat,lon,lat,lon` from A to B. Each flight's first or last
   * crossing (in `throughDirection`) must fall in the offset and height ranges. Calibrated flights only.
   */
  through: qSegment,
  throughPass: qEnum(['first', 'last']),
  throughDirection: qEnum(['any', 'ltr', 'rtl']),
  /** Metres from the gate midpoint, positive towards B. Min inclusive, max exclusive. */
  throughOffsetMin: qNumber(),
  throughOffsetMax: qNumber(),
  /** Metres above the field datum at the crossing. Min inclusive, max exclusive. */
  throughHeightMin: qNumber(),
  throughHeightMax: qNumber(),
  /**
   * Replace pilot names with stable pseudonyms and leave out private registrations. Always on
   * for callers who are not logged in.
   */
  anonymise: qBool,
};

const baseFilters = z.object(filterShape);
export type FlightFilters = z.infer<typeof baseFilters>;

export function checkFilters(f: FlightFilters, ctx: z.RefinementCtx): void {
  const order = (lo: keyof FlightFilters, hi: keyof FlightFilters): void => {
    const a = f[lo];
    const b = f[hi];
    if (a !== undefined && b !== undefined && (a as number | string) > (b as number | string)) {
      ctx.addIssue({ code: 'custom', path: [hi], message: `must not be less than ${lo}` });
    }
  };
  order('from', 'to');
  order('durationMin', 'durationMax');
  order('heightMin', 'heightMax');
  order('throughOffsetMin', 'throughOffsetMax');
  order('throughHeightMin', 'throughHeightMax');
  if (f.through === undefined) {
    for (const k of [
      'throughPass',
      'throughDirection',
      'throughOffsetMin',
      'throughOffsetMax',
      'throughHeightMin',
      'throughHeightMax',
    ] as const) {
      if (f[k] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [k], message: 'needs through=lat,lon,lat,lon' });
      }
    }
  }
  if (f.near === undefined) {
    for (const k of ['radius', 'ceiling', 'includeUncalibrated'] as const) {
      if (f[k] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [k], message: 'needs near=lat,lon' });
      }
    }
  }
  if (f.includeP2 !== undefined && f.pilot === undefined) {
    ctx.addIssue({ code: 'custom', path: ['includeP2'], message: 'needs pilot' });
  }
}

export const FlightListQuerySchema = z
  .object({
    ...filterShape,
    limit: qNumber(z.number().int().min(1).max(10_000)),
    offset: qNumber(z.number().int().min(0)),
  })
  .superRefine(checkFilters);

const p1 = alias(pilot, 'p1');
const p2 = alias(pilot, 'p2');

const columns = {
  uuid: flight.uuid,
  date: flight.date,
  startTime: flight.startTime,
  landTime: flight.landTime,
  durationMin: flight.durationMin,
  registrationRaw: flight.registrationRaw,
  typeRaw: flight.typeRaw,
  matchTier: flight.matchTier,
  launchMethod: flight.launchMethod,
  departureSite: flight.departureSite,
  arrivalSite: flight.arrivalSite,
  isHomeDeparture: flight.isHomeDeparture,
  isFis: flight.isFis,
  isTraining: flight.isTraining,
  isTrainingOverride: flight.isTrainingOverride,
  trainingConfidence: flight.trainingConfidence,
  p1NameRaw: flight.p1NameRaw,
  p2NameRaw: flight.p2NameRaw,
  aircraftId: aircraft.id,
  registration: aircraft.registration,
  aircraftType: aircraft.type,
  aircraftClass: aircraft.class,
  seats: aircraft.seats,
  isClub: aircraft.isClub,
  p1Id: p1.id,
  p1Name: p1.displayName,
  p1Instructor: p1.isInstructor,
  p2Id: p2.id,
  p2Name: p2.displayName,
  p2Instructor: p2.isInstructor,
  traceUuid: trace.flightUuid,
  parseStatus: trace.parseStatus,
  derivedAt: trace.derivedAt,
  fixCount: trace.fixCount,
  maxAltAmslM: trace.maxAltAmslM,
  minAltAmslM: trace.minAltAmslM,
  maxAltAglFieldM: trace.maxAltAglFieldM,
  amslMethod: trace.amslMethod,
  datumMethod: trace.datumMethod,
  lodFixCounts: trace.lodFixCounts,
};

export function queryFlights(db: Db, conditions: SQL[]) {
  return db
    .select(columns)
    .from(flight)
    .leftJoin(aircraft, eq(aircraft.id, flight.aircraftId))
    .leftJoin(p1, eq(p1.id, flight.p1PilotId))
    .leftJoin(p2, eq(p2.id, flight.p2PilotId))
    .leftJoin(trace, eq(trace.flightUuid, flight.uuid))
    .where(and(eq(flight.isDeleted, false), ...conditions))
    .orderBy(desc(flight.date), desc(flight.startTime), asc(flight.uuid))
    .all();
}

export type FlightDbRow = ReturnType<typeof queryFlights>[number];

const effectiveTraining = sql`coalesce(${flight.isTrainingOverride}, ${flight.isTraining})`;
const hasUsableTrace = and(isNotNull(trace.flightUuid), eq(trace.parseStatus, 'ok'))!;

/** SQL for every filter except the proximity test itself (for which it adds a bbox prefilter). */
export function flightConditions(f: FlightFilters): SQL[] {
  const c: SQL[] = [];
  if (f.class) c.push(inArray(aircraft.class, f.class));
  if (f.registration) {
    c.push(inArray(aircraft.registration, f.registration.map(normaliseRegistration)));
  }
  if (f.pilot) {
    c.push(
      f.includeP2
        ? or(inArray(flight.p1PilotId, f.pilot), inArray(flight.p2PilotId, f.pilot))!
        : inArray(flight.p1PilotId, f.pilot),
    );
  }
  if (f.training === 'yes') c.push(sql`${effectiveTraining} = 1`);
  if (f.training === 'no') c.push(sql`${effectiveTraining} = 0`);
  if (f.from) c.push(gte(flight.date, f.from));
  if (f.to) c.push(lte(flight.date, f.to));
  if (f.launch) c.push(inArray(flight.launchMethod, f.launch));
  if (f.site) c.push(inArray(flight.departureSite, f.site));
  if (f.home !== undefined) c.push(eq(flight.isHomeDeparture, f.home));
  if (f.durationMin !== undefined) c.push(gte(flight.durationMin, f.durationMin));
  if (f.durationMax !== undefined) c.push(lte(flight.durationMin, f.durationMax));
  const peak = f.datum === 'field' ? trace.maxAltAglFieldM : trace.maxAltAmslM;
  if (f.heightMin !== undefined) c.push(gte(peak, f.heightMin));
  if (f.heightMax !== undefined) c.push(lte(peak, f.heightMax));
  if (f.hasTrace === true || f.near || f.through) c.push(hasUsableTrace);
  if (f.hasTrace === false) c.push(or(isNull(trace.flightUuid), ne(trace.parseStatus, 'ok'))!);
  if (f.near) {
    // Conservative degrees-per-metre, so the prefilter never drops a qualifying trace.
    const radius = f.radius ?? DEFAULT_RADIUS_M;
    const dLat = radius / 110_000;
    const dLon = dLat / Math.max(Math.cos((Math.abs(f.near.lat) * Math.PI) / 180), 0.01);
    c.push(
      lte(trace.bboxMinLat, f.near.lat + dLat),
      gte(trace.bboxMaxLat, f.near.lat - dLat),
      lte(trace.bboxMinLon, f.near.lon + dLon),
      gte(trace.bboxMaxLon, f.near.lon - dLon),
    );
  }
  if (f.through) {
    // A trace that crosses the gate has a bounding box that overlaps the gate's.
    const { a, b } = f.through;
    c.push(
      lte(trace.bboxMinLat, Math.max(a.lat, b.lat)),
      gte(trace.bboxMaxLat, Math.min(a.lat, b.lat)),
      lte(trace.bboxMinLon, Math.max(a.lon, b.lon)),
      gte(trace.bboxMaxLon, Math.min(a.lon, b.lon)),
    );
  }
  return c;
}

export interface PilotJson {
  /** Published id (see `PublicIds`); null for a name that matched no known pilot. */
  id: number | null;
  name: string;
  isInstructor: boolean;
}

function pilotJson(
  id: number | null,
  name: string | null,
  instructor: boolean | null,
  raw: string | null,
  ids: PublicIds,
  anonymise: boolean,
): PilotJson | null {
  if (id !== null) {
    const publicId = ids.pilot(id);
    return {
      id: publicId,
      name: anonymise ? pseudonym(publicId) : (name ?? ''),
      isInstructor: !!instructor,
    };
  }
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return { id: null, name: anonymise ? 'Unlisted pilot' : trimmed, isInstructor: false };
}

export interface FlightJson {
  /** Published id (see `PublicIds`), not gliding.app's uuid. */
  uuid: string;
  date: string;
  /** Local wall-clock "HH:MM" as recorded by gliding.app. */
  startTime: string | null;
  landTime: string | null;
  durationMin: number | null;
  aircraft: {
    /** Null, like the registration, for a private aircraft when anonymised. */
    id: number | null;
    registration: string | null;
    type: string | null;
    class: AircraftClass | null;
    seats: number | null;
    isClub: boolean;
  } | null;
  registrationRaw: string | null;
  typeRaw: string | null;
  matchTier: MatchTier;
  p1: PilotJson | null;
  p2: PilotJson | null;
  launchMethod: string | null;
  departureSite: string | null;
  arrivalSite: string | null;
  isHomeDeparture: boolean | null;
  isFis: boolean | null;
  training: {
    value: boolean | null;
    source: 'override' | 'rule' | null;
    /** Confidence of the rule; null when overridden. */
    confidence: 'high' | 'medium' | 'low' | null;
  };
  trace: {
    fixCount: number;
    maxAltAmslM: number | null;
    minAltAmslM: number | null;
    maxAltAglFieldM: number | null;
    amslMethod: string;
    /** False when no field datum could be established: no field-relative heights. */
    calibrated: boolean;
    lodFixCounts: number[] | null;
    /** When the sync last derived this trace: clients key cached geometry on it. */
    derivedAt: string;
  } | null;
  approach?: ApproachJson;
  crossing?: CrossingJson;
}

export function toFlightJson(r: FlightDbRow, ids: PublicIds, anonymise: boolean): FlightJson {
  // A private aircraft's registration leads to its owner through the public CAA register.
  const hideRegistration = anonymise && !r.isClub;
  const overridden = r.isTrainingOverride !== null;
  const usableTrace = r.traceUuid !== null && r.parseStatus === 'ok';
  return {
    uuid: ids.flight(r.uuid),
    date: r.date,
    startTime: r.startTime,
    landTime: r.landTime,
    durationMin: r.durationMin,
    aircraft:
      r.aircraftId === null
        ? null
        : {
            id: hideRegistration ? null : r.aircraftId,
            registration: hideRegistration ? null : r.registration!,
            type: r.aircraftType,
            class: r.aircraftClass,
            seats: r.seats,
            isClub: !!r.isClub,
          },
    registrationRaw: hideRegistration ? null : r.registrationRaw,
    typeRaw: r.typeRaw,
    matchTier: r.matchTier,
    p1: pilotJson(r.p1Id, r.p1Name, r.p1Instructor, r.p1NameRaw, ids, anonymise),
    p2: pilotJson(r.p2Id, r.p2Name, r.p2Instructor, r.p2NameRaw, ids, anonymise),
    launchMethod: r.launchMethod,
    departureSite: r.departureSite,
    arrivalSite: r.arrivalSite,
    isHomeDeparture: r.isHomeDeparture,
    isFis: r.isFis,
    training: {
      value: overridden ? r.isTrainingOverride : r.isTraining,
      source: overridden ? 'override' : r.isTraining === null ? null : 'rule',
      confidence: overridden ? null : r.trainingConfidence,
    },
    trace: usableTrace
      ? {
          fixCount: r.fixCount!,
          maxAltAmslM: round1(r.maxAltAmslM),
          minAltAmslM: round1(r.minAltAmslM),
          maxAltAglFieldM: round1(r.maxAltAglFieldM),
          amslMethod: r.amslMethod!,
          calibrated: r.datumMethod === 'field-p10',
          lodFixCounts: r.lodFixCounts ? (JSON.parse(r.lodFixCounts) as number[]) : null,
          derivedAt: r.derivedAt!,
        }
      : null,
  };
}

export function registerFlightRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/flights', (req) => {
    const q = FlightListQuerySchema.parse(req.query);
    const identify = mayIdentify(ctx.config, req);
    const anonymise = !identify || (q.anonymise ?? false);
    const { rows, approaches, crossings, proximity, through } = selectFlights(
      ctx,
      q,
      identify,
      req.log,
    );
    const offset = q.offset ?? 0;
    const limit = q.limit ?? DEFAULT_FLIGHT_LIMIT;
    return {
      total: rows.length,
      offset,
      limit,
      heightDatum: q.datum ?? 'amsl',
      ...(proximity ? { proximity } : {}),
      ...(through ? { through } : {}),
      flights: rows.slice(offset, offset + limit).map((r) => {
        const json = toFlightJson(r, ctx.ids, anonymise);
        const approach = approaches.get(r.uuid);
        const crossing = crossings.get(r.uuid);
        return { ...json, ...(approach ? { approach } : {}), ...(crossing ? { crossing } : {}) };
      }),
    };
  });

  app.get<{ Params: { uuid: string } }>('/api/flights/:uuid', (req) => {
    const id = req.params.uuid;
    const identify = mayIdentify(ctx.config, req);
    const q = z.object({ anonymise: qBool }).parse(req.query);
    const anonymise = !identify || (q.anonymise ?? false);
    const uuid = ID_RE.test(id) ? requestedFlight(ctx.ids, id, identify) : null;
    const row = uuid ? queryFlights(ctx.db, [eq(flight.uuid, uuid)])[0] : undefined;
    if (!uuid || !row) throw new ApiError(404, 'flight-not-found', `No flight with uuid "${id}".`);

    const f = ctx.db
      .select({
        gaId: flight.gaId,
        isPrivate: flight.isPrivate,
        apiIsTraining: flight.apiIsTraining,
        ruleValue: flight.isTraining,
        ruleReason: flight.trainingReason,
        igcStatus: flight.igcStatus,
        igcBytes: flight.igcBytes,
        igcSha256: flight.igcSha256,
        igcError: flight.igcError,
        syncedAt: flight.syncedAt,
      })
      .from(flight)
      .where(eq(flight.uuid, uuid))
      .get()!;
    const t = ctx.db.select().from(trace).where(eq(trace.flightUuid, uuid)).get();
    const json = toFlightJson(row, ctx.ids, anonymise);

    return {
      ...json,
      // The record's own keys at gliding.app lead back to the pilot.
      gaId: anonymise ? null : f.gaId,
      isPrivate: f.isPrivate,
      apiIsTraining: f.apiIsTraining,
      trainingRule: {
        value: f.ruleValue,
        confidence: row.trainingConfidence,
        reason: f.ruleReason,
      },
      igc: {
        status: f.igcStatus,
        bytes: f.igcBytes,
        sha256: anonymise ? null : f.igcSha256,
        error: f.igcError,
      },
      syncedAt: f.syncedAt,
      traceDetail: t
        ? {
            parseStatus: t.parseStatus,
            parseWarnings: t.parseWarnings ? (JSON.parse(t.parseWarnings) as unknown) : [],
            fixCount: t.fixCount,
            firstFixUtc: t.firstFixUtc,
            lastFixUtc: t.lastFixUtc,
            bbox:
              t.bboxMinLat === null
                ? null
                : {
                    minLat: t.bboxMinLat,
                    minLon: t.bboxMinLon,
                    maxLat: t.bboxMaxLat,
                    maxLon: t.bboxMaxLon,
                  },
            maxAltAmslM: round1(t.maxAltAmslM),
            minAltAmslM: round1(t.minAltAmslM),
            maxAltAglFieldM: round1(t.maxAltAglFieldM),
            amslMethod: t.amslMethod,
            gnssDatum: t.gnssDatum,
            gnssDatumBasis: t.gnssDatumBasis,
            groundDatumM: round1(t.groundDatumM),
            datumMethod: t.datumMethod,
            datumChannel: t.datumChannel,
            onFieldFixCount: t.onFieldFixCount,
            geoidSepM: round1(t.geoidSepM),
            impliedFieldAmslM: round1(t.impliedFieldAmslM),
            loggerIntervalMedianS: t.loggerIntervalMedianS,
            lodFixCounts: t.lodFixCounts ? (JSON.parse(t.lodFixCounts) as number[]) : null,
            deriveVersion: t.deriveVersion,
            derivedAt: t.derivedAt,
          }
        : null,
    };
  });
}

export interface FlightSelection {
  rows: FlightDbRow[];
  approaches: Map<string, ApproachJson>;
  crossings: Map<string, CrossingJson>;
  proximity?: Record<string, unknown>;
  through?: Record<string, unknown>;
}

/**
 * Flights matching every filter, including the trace-based ones (proximity, gate crossing),
 * with what those tests found for each. Shared by the list, corridor and gate endpoints.
 * Unless the caller may `identify` people, filters cannot be used to do so either.
 */
export function selectFlights(
  ctx: AppContext,
  q: FlightFilters,
  identify: boolean,
  log: FastifyBaseLogger,
): FlightSelection {
  const datum: HeightDatum = q.datum ?? 'amsl';
  const pilots = q.pilot?.flatMap((id) => ctx.ids.pilotId(id) ?? (identify ? [id] : []));
  const conditions = flightConditions({ ...q, pilot: pilots });
  if (!identify && q.registration) conditions.push(eq(aircraft.isClub, true));
  let rows = queryFlights(ctx.db, conditions);
  const approaches = new Map<string, ApproachJson>();
  const crossings = new Map<string, CrossingJson>();
  const out: FlightSelection = { rows, approaches, crossings };

  if (q.near) {
    const field = requireField(ctx);
    const pq = {
      point: q.near,
      radiusM: q.radius ?? DEFAULT_RADIUS_M,
      ceilingM: q.ceiling,
      datum,
      includeUncalibrated: q.includeUncalibrated ?? false,
    };
    let excludedUncalibrated = 0;
    let unreadable = 0;
    for (const r of rows) {
      try {
        const res = evaluateProximity(ctx.tracks, r.uuid, r.derivedAt!, field, pq);
        if (res.kind === 'hit') approaches.set(r.uuid, res.approach);
        else if (res.kind === 'uncalibrated') excludedUncalibrated++;
      } catch (err) {
        unreadable++;
        log.warn({ err, uuid: r.uuid }, 'derived trace unreadable');
      }
    }
    out.proximity = {
      point: pq.point,
      radiusM: pq.radiusM,
      ceilingM: pq.ceilingM ?? null,
      datum,
      includeUncalibrated: pq.includeUncalibrated,
      field,
      ...proximityDefinition(),
      candidates: rows.length,
      excludedUncalibrated,
      unreadable,
    };
    rows = rows.filter((r) => approaches.has(r.uuid));
  }

  if (q.through) {
    const field = requireField(ctx);
    const g: GateQuery = {
      ...q.through,
      pass: q.throughPass ?? 'last',
      direction: q.throughDirection ?? 'any',
    };
    const inRange = (v: number | null, min?: number, max?: number): boolean =>
      (min === undefined || (v !== null && v >= min)) &&
      (max === undefined || (v !== null && v < max));
    let excludedUncalibrated = 0;
    let unreadable = 0;
    const candidates = rows.length;
    rows = rows.filter((r) => {
      try {
        const res = evaluateGate(ctx.tracks, r.uuid, r.derivedAt!, field, g);
        if (res.kind === 'uncalibrated') excludedUncalibrated++;
        if (res.kind !== 'hit') return false;
        const c = res.crossing;
        if (!inRange(c.offsetM, q.throughOffsetMin, q.throughOffsetMax)) return false;
        if (!inRange(c.altAglFieldM, q.throughHeightMin, q.throughHeightMax)) return false;
        crossings.set(r.uuid, c);
        return true;
      } catch (err) {
        unreadable++;
        log.warn({ err, uuid: r.uuid }, 'derived trace unreadable');
        return false;
      }
    });
    out.through = {
      gate: q.through,
      pass: g.pass,
      direction: g.direction,
      offsetM: { min: q.throughOffsetMin ?? null, max: q.throughOffsetMax ?? null },
      heightAglFieldM: { min: q.throughHeightMin ?? null, max: q.throughHeightMax ?? null },
      field,
      ...proximityDefinition(),
      candidates,
      excludedUncalibrated,
      unreadable,
    };
  }

  out.rows = rows;
  return out;
}

export function requireField(ctx: AppContext): FieldReference {
  const field = resolveField(ctx);
  if (!field) {
    throw new ApiError(
      503,
      'no-field-reference',
      'The airfield reference is not known yet: run a sync, or set FIELD_LAT and FIELD_LON.',
    );
  }
  return field;
}
