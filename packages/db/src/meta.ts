import { eq } from 'drizzle-orm';
import type { Db } from './index.ts';
import { appMeta } from './schema.ts';

export const FIELD_META_KEY = 'field';

/** The airfield reference the traces were derived against, written by the sync's preflight. */
export interface FieldMeta {
  lat: number;
  lon: number;
  /** Airfield elevation AMSL, metres; null when unknown. */
  elevationM: number | null;
  source: 'config' | 'club.json';
}

export function writeMeta(db: Db, key: string, value: unknown, nowIso: string): void {
  const valueJson = JSON.stringify(value);
  db.insert(appMeta)
    .values({ key, valueJson, updatedAt: nowIso })
    .onConflictDoUpdate({ target: appMeta.key, set: { valueJson, updatedAt: nowIso } })
    .run();
}

export function readMeta<T>(db: Db, key: string): T | null {
  const row = db
    .select({ valueJson: appMeta.valueJson })
    .from(appMeta)
    .where(eq(appMeta.key, key))
    .get();
  return row ? (JSON.parse(row.valueJson) as T) : null;
}

export function deleteMeta(db: Db, key: string): void {
  db.delete(appMeta).where(eq(appMeta.key, key)).run();
}

/** Random key (hex) behind the ids and pseudonyms the API publishes; created by the API. */
export const PSEUDONYM_KEY_META_KEY = 'pseudonym-key';

export const RUNWAY_META_KEY = 'runway';

/**
 * The main runway as measured from take-off and landing rolls. Written by syncs before runway
 * strips were measured separately (see `RunwaysMeta`); read only as a fallback.
 */
export interface RunwayMeta {
  /** Middle of the rolled length. */
  lat: number;
  lon: number;
  /** True bearing of the centreline folded into [0, 180); the reciprocal is +180. */
  axisDeg: number;
  /** Rolled length along the centreline (2nd–98th percentile), metres. */
  lengthM: number;
  /** Lateral spread of rolls (5th–95th percentile), metres. */
  widthM: number;
  segments: number;
  flights: number;
  /** Share of all roll distance on this runway. */
  share: number;
  /** Share of roll distance travelling towards `axisDeg`, not its reciprocal: how often each end is used. */
  towardsAxisShare: number;
  source: 'measured';
}

export const RUNWAYS_META_KEY = 'runways';

/** One end of a runway strip. */
export interface RunwayEndMeta {
  /** Where the rolls run out. */
  lat: number;
  lon: number;
  /** The strip's heading at this end, folded into [0, 180): what a landing lines up on. */
  axisDeg: number;
}

/** One measured runway strip, with the club's designators for it. */
export interface RunwayStripMeta extends Omit<RunwayMeta, 'source'> {
  /** e.g. ["10", "28"], or ["06"] for a strip the club uses one way. */
  designators: string[];
  /** Centreline through the rolls (follows a curved strip); absent from older syncs. */
  path?: Array<{ lat: number; lon: number }>;
  /** The ends behind and ahead of `axisDeg`; absent from older syncs. */
  ends?: [RunwayEndMeta, RunwayEndMeta];
}

/** Every runway strip measured from rolls, busiest first; written after each derive. */
export interface RunwaysMeta {
  strips: RunwayStripMeta[];
  source: 'measured';
}
