import { z } from 'zod';

/** `club.json` — only the fields the sync relies on. `airfield_altitude` units are not stated. */
export const ClubSchema = z.looseObject({
  name: z.string().nullish(),
  full_name: z.string().nullish(),
  airfield: z.string().nullish(),
  /** Site code used in flight records. gliding.app renamed `airfield_icao` to this in 2026. */
  airfield_abr: z.string().nullish(),
  airfield_icao: z.string().nullish(),
  airfield_altitude: z.number().nullish(),
  airfield_latitude: z.number().nullish(),
  airfield_longitude: z.number().nullish(),
});
export type Club = z.infer<typeof ClubSchema>;

/**
 * One record from `flights.json`. Field names are Dutch; the API's real names differ from some
 * early notes (`start_tijd`, not `starttijd`). Unused fields are kept in `raw_json`.
 */
export const ApiFlightSchema = z.looseObject({
  uuid: z.string().min(1),
  id: z.number().int(),
  datum: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_deleted: z.boolean().nullish(),
  kist_id: z.number().int().nullish(),
  registratie: z.string().nullish(),
  type: z.string().nullish(),
  gezagvoerder_id: z.number().int().nullish(),
  gezagvoerder_naam: z.string().nullish(),
  tweede_inzittende_id: z.number().int().nullish(),
  tweede_inzittende_naam: z.string().nullish(),
  start_methode: z.string().nullish(),
  is_fis: z.boolean().nullish(),
  is_training: z.boolean().nullish(),
  is_prive: z.boolean().nullish(),
  vertrek_vliegveld: z.string().nullish(),
  aankomst_vliegveld: z.string().nullish(),
  start_tijd: z.string().nullish(),
  landings_tijd: z.string().nullish(),
  vluchtduur: z.number().nullish(),
  igc: z.string().nullish(),
});
export type ApiFlight = z.infer<typeof ApiFlightSchema>;

/**
 * gliding.app launch codes → normalised launch method. Mapping confirmed against 2026 data by
 * cross-tabulating each code with aircraft class (e.g. every `sep-a` is the tug's own flight).
 */
export const LAUNCH_METHODS: Readonly<Record<string, string>> = {
  sleep: 'aerotow',
  lier: 'winch',
  zelf: 'self-launch',
  tmg: 'tmg',
  'sep-a': 'tug-tow',
  'tmg-a': 'tug-tow',
  sep: 'powered',
  overig: 'other',
};

export function normaliseLaunchMethod(raw: string | null | undefined): string | null {
  const code = raw?.trim().toLowerCase();
  if (!code) return null;
  return LAUNCH_METHODS[code] ?? code;
}

/**
 * Builds a matcher for "departed from the home field". Site names are free text, so compare
 * case- and space-insensitively against the club's ICAO-style code, names and any extras.
 * Returns null for records with no departure site.
 */
export function homeSiteMatcher(
  names: ReadonlyArray<string | null | undefined>,
): (site: string | null | undefined) => boolean | null {
  const key = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const home = new Set(names.filter((n): n is string => !!n?.trim()).map(key));
  return (site) => (site?.trim() ? home.has(key(site)) : null);
}
