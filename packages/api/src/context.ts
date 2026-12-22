import { runwayDesignator } from '@swgc/core';
import {
  FIELD_META_KEY,
  readMeta,
  RUNWAY_META_KEY,
  RUNWAYS_META_KEY,
  type Db,
  type FieldMeta,
  type RunwayMeta,
  type RunwaysMeta,
  type RunwayStripMeta,
} from '@swgc/db';
import type { PublicIds } from './access.ts';
import type { ApiConfig } from './config.ts';
import type { TrackCache } from './proximity.ts';

export interface AppContext {
  db: Db;
  config: ApiConfig;
  now: () => Date;
  tracks: TrackCache;
  ids: PublicIds;
}

export class ApiError extends Error {
  override name = 'ApiError';
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface FieldReference {
  lat: number;
  lon: number;
  /** Airfield elevation AMSL, metres; null when unknown. */
  elevationM: number | null;
  /** `env`: API override. Otherwise what the sync recorded and where it got it. */
  source: 'env' | FieldMeta['source'];
}

/** The airfield reference: API override, else what the last sync derived traces against. */
export function resolveField(ctx: AppContext): FieldReference | null {
  const meta = readMeta<FieldMeta>(ctx.db, FIELD_META_KEY);
  const elevationM = ctx.config.fieldElevationM ?? meta?.elevationM ?? null;
  if (ctx.config.field) return { ...ctx.config.field, elevationM, source: 'env' };
  if (meta) return { lat: meta.lat, lon: meta.lon, elevationM, source: meta.source };
  return null;
}

/**
 * The runway strips the last sync measured from ground rolls, busiest first. A database synced
 * before strips were measured separately has only the main runway, its ends named from its
 * true heading.
 */
export function resolveRunways(ctx: AppContext): RunwayStripMeta[] {
  const runways = readMeta<RunwaysMeta>(ctx.db, RUNWAYS_META_KEY);
  if (runways) return runways.strips;
  const old = readMeta<RunwayMeta>(ctx.db, RUNWAY_META_KEY);
  if (!old) return [];
  const designators = [runwayDesignator(old.axisDeg), runwayDesignator(old.axisDeg + 180)];
  return [{ ...old, designators }];
}
