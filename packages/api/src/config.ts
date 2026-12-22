import { dataPaths, resolveDataDir, resolveUserPath, type DataPaths } from '@swgc/db';
import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  /** Unset: the repository's `data/`. Relative paths are taken from where the command was run. */
  DATA_DIR: z.string().trim().min(1).optional(),
  /** Loopback by default; set 0.0.0.0 inside a container behind Caddy. */
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Trust X-Forwarded-* from the reverse proxy. */
  TRUST_PROXY: bool.default(false),
  /**
   * Who sees pilot names and private registrations. `members`: only requests the reverse proxy
   * marks as logged in (needs TRUST_PROXY). `everyone`: no login, for local use only.
   */
  NAMES_FOR: z.enum(['members', 'everyone']).default('members'),
  /**
   * Override the airfield reference the sync recorded. Proximity and "airborne" should use the
   * same reference the traces were derived against, so only set this together with the sync's.
   */
  FIELD_LAT: z.coerce.number().min(-90).max(90).optional(),
  FIELD_LON: z.coerce.number().min(-180).max(180).optional(),
  FIELD_ELEVATION_M: z.coerce.number().optional(),
  /** `/api/health` reports `stale` when the last successful sync is older than this. */
  SYNC_STALE_HOURS: z.coerce.number().positive().default(36),
  /** Built web app (`packages/web/dist`) to serve alongside the API. Unset: API only. */
  WEB_DIST: z.string().trim().min(1).optional(),
});

export interface ApiConfig extends DataPaths {
  host: string;
  port: number;
  logLevel: z.infer<typeof EnvSchema>['LOG_LEVEL'];
  trustProxy: boolean;
  namesFor: 'members' | 'everyone';
  field: { lat: number; lon: number } | undefined;
  fieldElevationM: number | undefined;
  syncStaleHours: number;
  webDist: string | undefined;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${String(i.path[0])} is invalid (${i.message})`,
    );
    throw new ConfigError(`Configuration error: ${[...new Set(problems)].join('; ')}.`);
  }
  const e = parsed.data;
  if ((e.FIELD_LAT === undefined) !== (e.FIELD_LON === undefined)) {
    throw new ConfigError('Configuration error: FIELD_LAT and FIELD_LON must be set together.');
  }
  return {
    ...dataPaths(resolveDataDir(e.DATA_DIR, env)),
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    namesFor: e.NAMES_FOR,
    field:
      e.FIELD_LAT !== undefined && e.FIELD_LON !== undefined
        ? { lat: e.FIELD_LAT, lon: e.FIELD_LON }
        : undefined,
    fieldElevationM: e.FIELD_ELEVATION_M,
    syncStaleHours: e.SYNC_STALE_HOURS,
    webDist: e.WEB_DIST ? resolveUserPath(e.WEB_DIST, env) : undefined,
  };
}
