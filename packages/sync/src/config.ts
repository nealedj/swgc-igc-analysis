import { isRunwayDesignator } from '@swgc/core';
import { dataPaths, resolveDataDir } from '@swgc/db';
import { z } from 'zod';

const commaList = z
  .string()
  .transform((s) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  )
  .optional();

/**
 * Credentials come from the environment only — never argv, never logged, never echoed.
 * Validation errors name what is missing or malformed without printing any value.
 */
const EnvSchema = z.object({
  GA_SCHEMA: z
    .string()
    .trim()
    .min(1)
    .regex(/^[a-z0-9_-]+$/i, 'must be a club schema name like "swgc"'),
  GA_KEY: z.string().trim().min(1),
  /** Unset: the repository's `data/`. Relative paths are taken from where the command was run. */
  DATA_DIR: z.string().trim().min(1).optional(),
  GA_BASE_URL: z.url().optional(),
  IGC_BASE_URL: z.url().default('https://zweefapp.s3.amazonaws.com/media/'),
  DOWNLOAD_DELAY_MS: z.coerce.number().int().min(0).default(250),
  /** Override the airfield reference point from club.json. */
  FIELD_LAT: z.coerce.number().min(-90).max(90).optional(),
  FIELD_LON: z.coerce.number().min(-180).max(180).optional(),
  /** Airfield elevation AMSL in metres. Defaults to club.json `airfield_altitude`. */
  FIELD_ELEVATION_M: z.coerce.number().optional(),
  /**
   * What GNSS altitudes are relative to: `auto` (per trace, from the HFALG header or the
   * trace's ground altitude against the field elevation), or force `geoid` / `ellipsoid`.
   */
  GNSS_ALTITUDE_DATUM: z.enum(['auto', 'geoid', 'ellipsoid']).default('auto'),
  /** Extra departure-site names that count as the home field. */
  HOME_SITES: commaList,
  /** Account groups that mark instructors. */
  INSTRUCTOR_GROUPS: commaList,
  /**
   * The club's runway designators, comma-separated. Reciprocals ("10,28") are one strip; a
   * designator alone ("06") is a strip used one way. Each strip is measured from ground rolls.
   * Set empty to measure only the busiest strip and name its ends from its true heading.
   */
  RUNWAYS: commaList,
});

/** South Wales Gliding Club, Usk: 10/28, and 06 when launching from the south-west. */
export const DEFAULT_RUNWAYS = ['10', '28', '06'];

export interface SyncConfig {
  schema: string;
  key: string;
  dataDir: string;
  dbPath: string;
  igcDir: string;
  derivedDir: string;
  gaBaseUrl: string | undefined;
  igcBaseUrl: string;
  downloadDelayMs: number;
  field: { lat: number; lon: number } | undefined;
  fieldElevationM: number | undefined;
  gnssAltitudeDatum: 'auto' | 'geoid' | 'ellipsoid';
  homeSites: string[];
  instructorGroups: string[] | undefined;
  /** Runway designators (see `RUNWAYS`); empty to measure only the busiest strip. */
  runways: string[];
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => {
      const name = String(i.path[0]);
      const missing = env[name] === undefined || env[name]?.trim() === '';
      return missing ? `${name} is not set` : `${name} is invalid (${i.message})`;
    });
    throw new ConfigError(`Configuration error: ${[...new Set(problems)].join('; ')}.`);
  }
  const e = parsed.data;
  if ((e.FIELD_LAT === undefined) !== (e.FIELD_LON === undefined)) {
    throw new ConfigError('Configuration error: FIELD_LAT and FIELD_LON must be set together.');
  }
  const runways = e.RUNWAYS ?? DEFAULT_RUNWAYS;
  if (!runways.every(isRunwayDesignator)) {
    throw new ConfigError(
      'Configuration error: RUNWAYS is invalid (comma-separated two-digit designators, 01–36).',
    );
  }
  return {
    schema: e.GA_SCHEMA,
    key: e.GA_KEY,
    ...dataPaths(resolveDataDir(e.DATA_DIR, env)),
    gaBaseUrl: e.GA_BASE_URL,
    igcBaseUrl: e.IGC_BASE_URL.endsWith('/') ? e.IGC_BASE_URL : `${e.IGC_BASE_URL}/`,
    downloadDelayMs: e.DOWNLOAD_DELAY_MS,
    field:
      e.FIELD_LAT !== undefined && e.FIELD_LON !== undefined
        ? { lat: e.FIELD_LAT, lon: e.FIELD_LON }
        : undefined,
    fieldElevationM: e.FIELD_ELEVATION_M,
    gnssAltitudeDatum: e.GNSS_ALTITUDE_DATUM,
    homeSites: e.HOME_SITES ?? [],
    instructorGroups: e.INSTRUCTOR_GROUPS,
    runways,
  };
}

/** The current and previous calendar year: a January run must not silently sync nothing. */
export function defaultYears(now: Date = new Date()): number[] {
  const y = now.getUTCFullYear();
  return [y - 1, y];
}

export function parseYears(raw: string): number[] {
  const years = raw.split(',').map((s) => s.trim());
  if (years.length === 0 || years.some((y) => !/^\d{4}$/.test(y))) {
    throw new ConfigError(
      `--years must be a comma-separated list of four-digit years, got "${raw}"`,
    );
  }
  return [...new Set(years.map(Number))].sort();
}
