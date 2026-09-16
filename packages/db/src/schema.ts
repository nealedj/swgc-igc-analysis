import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const AIRCRAFT_CLASSES = ['glider', 'tug', 'motorglider'] as const;
export type AircraftClass = (typeof AIRCRAFT_CLASSES)[number];

/**
 * Aircraft seen in the fleet or on flight records. Class and seats come from the curated
 * fleet table (or type rules for visitors) — never from the API. API values are kept only
 * as a cross-check for `fleet:audit`.
 */
export const aircraft = sqliteTable('aircraft', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** gliding.app aircraft id (`kist_id`), when the aircraft is in the club's fleet. */
  gaId: integer('ga_id').unique(),
  /** Normalised: uppercase, whitespace → hyphen ("G VENC" → "G-VENC"). */
  registration: text('registration').notNull().unique(),
  registrationRaw: text('registration_raw').notNull(),
  callsign: text('callsign'),
  type: text('type'),
  class: text('class', { enum: AIRCRAFT_CLASSES }),
  seats: integer('seats'),
  /** How class/seats were decided: the curated table, a type rule, or not at all. */
  classSource: text('class_source', { enum: ['fleet-table', 'type-rule', 'none'] })
    .notNull()
    .default('none'),
  isClub: integer('is_club', { mode: 'boolean' }).notNull().default(false),
  isVisitor: integer('is_visitor', { mode: 'boolean' }).notNull().default(false),
  apiSeats: integer('api_seats'),
  apiConfiguration: text('api_configuration'),
  updatedAt: text('updated_at').notNull(),
});

export const pilot = sqliteTable('pilot', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  gaAccountId: integer('ga_account_id').unique(),
  displayName: text('display_name').notNull(),
  normalisedName: text('normalised_name').notNull().unique(),
  isInstructor: integer('is_instructor', { mode: 'boolean' }).notNull().default(false),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  updatedAt: text('updated_at').notNull(),
});

/** Alternative normalised spellings of a pilot's name ("dave neale" → David Neale). */
export const pilotAlias = sqliteTable(
  'pilot_alias',
  {
    pilotId: integer('pilot_id')
      .notNull()
      .references(() => pilot.id, { onDelete: 'cascade' }),
    alias: text('alias').notNull().unique(),
  },
  (t) => [primaryKey({ columns: [t.pilotId, t.alias] })],
);

export const IGC_STATUSES = ['none', 'pending', 'downloaded', 'rejected', 'error'] as const;
export type IgcStatus = (typeof IGC_STATUSES)[number];

export const MATCH_TIERS = [
  'kist-id',
  'registration',
  'callsign',
  'type-rule',
  'unmatched',
] as const;
export type MatchTier = (typeof MATCH_TIERS)[number];

export const flight = sqliteTable(
  'flight',
  {
    uuid: text('uuid').primaryKey(),
    gaId: integer('gliding_app_id'),
    date: text('date').notNull(),
    aircraftId: integer('aircraft_id').references(() => aircraft.id),
    matchTier: text('match_tier', { enum: MATCH_TIERS }).notNull(),
    registrationRaw: text('registration_raw'),
    typeRaw: text('type_raw'),
    p1PilotId: integer('p1_pilot_id').references(() => pilot.id),
    p2PilotId: integer('p2_pilot_id').references(() => pilot.id),
    p1NameRaw: text('p1_name_raw'),
    p2NameRaw: text('p2_name_raw'),
    /** Normalised launch method (see `normaliseLaunchMethod`); raw value kept in raw_json. */
    launchMethod: text('launch_method'),
    departureSite: text('departure_site'),
    arrivalSite: text('arrival_site'),
    /** True when the departure site is the home field; null when the record has no site. */
    isHomeDeparture: integer('is_home_departure', { mode: 'boolean' }),
    /** Local (Europe/London) wall-clock "HH:MM" as recorded; IGC fixes carry the UTC truth. */
    startTime: text('start_time'),
    landTime: text('land_time'),
    durationMin: real('duration_min'),
    isFis: integer('is_fis', { mode: 'boolean' }),
    /** gliding.app's own `is_training` flag, kept as one input to the training rule. */
    apiIsTraining: integer('api_is_training', { mode: 'boolean' }),
    isPrivate: integer('is_private', { mode: 'boolean' }),
    /** Written by the sync from the training rule. */
    isTraining: integer('is_training', { mode: 'boolean' }),
    trainingConfidence: text('training_confidence', { enum: ['high', 'medium', 'low'] }),
    trainingReason: text('training_reason'),
    /** Set by a human; the sync never writes it. Null = no override. */
    isTrainingOverride: integer('is_training_override', { mode: 'boolean' }),
    isDeleted: integer('is_deleted', { mode: 'boolean' }).notNull().default(false),
    igcKey: text('igc_key'),
    igcPath: text('igc_path'),
    igcSha256: text('igc_sha256'),
    igcBytes: integer('igc_bytes'),
    igcStatus: text('igc_status', { enum: IGC_STATUSES }).notNull().default('none'),
    igcError: text('igc_error'),
    /** The API record as last received, for re-deriving without refetching. */
    rawJson: text('raw_json').notNull(),
    syncedAt: text('synced_at').notNull(),
  },
  (t) => [
    index('flight_date_idx').on(t.date),
    index('flight_aircraft_idx').on(t.aircraftId),
    index('flight_p1_idx').on(t.p1PilotId),
    index('flight_training_idx').on(t.isTraining),
    index('flight_launch_idx').on(t.launchMethod),
    index('flight_igc_status_idx').on(t.igcStatus),
  ],
);

export const PARSE_STATUSES = ['ok', 'no-fixes', 'no-date', 'error'] as const;

export const trace = sqliteTable('trace', {
  flightUuid: text('flight_uuid')
    .primaryKey()
    .references(() => flight.uuid, { onDelete: 'cascade' }),
  /** SHA-256 of the IGC file this row was derived from; a change forces re-derivation. */
  sourceSha256: text('source_sha256').notNull(),
  fixCount: integer('fix_count').notNull(),
  firstFixUtc: text('first_fix_utc'),
  lastFixUtc: text('last_fix_utc'),
  bboxMinLat: real('bbox_min_lat'),
  bboxMinLon: real('bbox_min_lon'),
  bboxMaxLat: real('bbox_max_lat'),
  bboxMaxLon: real('bbox_max_lon'),
  maxAltAmslM: real('max_alt_amsl_m'),
  minAltAmslM: real('min_alt_amsl_m'),
  maxAltAglFieldM: real('max_alt_agl_field_m'),
  /** Per-flight ground datum in the channel's own reference; null when uncalibrated. */
  groundDatumM: real('ground_datum_m'),
  datumMethod: text('datum_method').notNull(),
  datumChannel: text('datum_channel'),
  onFieldFixCount: integer('on_field_fix_count'),
  amslMethod: text('amsl_method').notNull(),
  geoidSepM: real('geoid_sep_m'),
  impliedFieldAmslM: real('implied_field_amsl_m'),
  /** 'ellipsoid' | 'geoid': what this trace's GNSS altitude was taken to be relative to. */
  gnssDatum: text('gnss_datum'),
  /** How gnss_datum was decided: 'header' | 'field-elevation' | 'fallback' | 'configured'. */
  gnssDatumBasis: text('gnss_datum_basis'),
  loggerIntervalMedianS: real('logger_interval_median_s'),
  lodFixCounts: text('lod_fix_counts'),
  parseStatus: text('parse_status', { enum: PARSE_STATUSES }).notNull(),
  parseWarnings: text('parse_warnings'),
  /** Derivation logic version; a mismatch with the sync's DERIVE_VERSION forces re-derivation. */
  deriveVersion: integer('derive_version').notNull().default(0),
  derivedAt: text('derived_at').notNull(),
});

/**
 * Facts the sync establishes for other processes, as JSON by key. `field` holds the airfield
 * reference and elevation the traces were derived against, so the API measures proximity and
 * "airborne" in the same frame.
 */
export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const syncRun = sqliteTable('sync_run', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  status: text('status', { enum: ['running', 'ok', 'failed'] })
    .notNull()
    .default('running'),
  years: text('years').notNull(),
  recordsSeen: integer('records_seen').notNull().default(0),
  flightsUpserted: integer('flights_upserted').notNull().default(0),
  filesDownloaded: integer('files_downloaded').notNull().default(0),
  filesRejected: integer('files_rejected').notNull().default(0),
  tracesDerived: integer('traces_derived').notNull().default(0),
  unmatchedWithTrace: integer('unmatched_with_trace').notNull().default(0),
  errorsJson: text('errors_json')
    .notNull()
    .default(sql`'[]'`),
});
