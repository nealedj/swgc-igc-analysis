import { readFileSync } from 'node:fs';
import { normaliseName, normaliseRegistration, normaliseType } from '@swgc/core';
import type { AircraftClass, MatchTier } from '@swgc/db';
import { z } from 'zod';

const FLEET_DIR = new URL('../fleet/', import.meta.url);

// ---------------------------------------------------------------------------------------------
// Curated fleet table and visitor type rules

const FleetEntrySchema = z.object({
  registration: z.string().min(1),
  type: z.string().min(1),
  class: z.enum(['glider', 'tug', 'motorglider']),
  seats: z.number().int().min(1).max(4),
  club: z.boolean(),
  aliases: z.array(z.string().min(1)).optional(),
  notes: z.string().optional(),
});
export type FleetEntry = z.infer<typeof FleetEntrySchema>;

const TypeRuleSchema = z.object({
  pattern: z.string().min(1),
  class: z.enum(['glider', 'tug', 'motorglider']),
  seats: z.number().int().min(1).max(4),
});
export interface TypeRule {
  pattern: RegExp;
  source: string;
  class: AircraftClass;
  seats: number;
}

export function loadFleetTable(
  file: URL | string = new URL('fleet.json', FLEET_DIR),
): FleetEntry[] {
  const parsed = z
    .object({ aircraft: z.array(FleetEntrySchema) })
    .parse(JSON.parse(readFileSync(file, 'utf8')));
  const seen = new Map<string, string>();
  for (const entry of parsed.aircraft) {
    for (const reg of [entry.registration, ...(entry.aliases ?? [])]) {
      const key = normaliseRegistration(reg);
      const prev = seen.get(key);
      if (prev)
        throw new Error(
          `fleet.json: registration ${key} appears on both ${prev} and ${entry.registration}`,
        );
      seen.set(key, entry.registration);
    }
  }
  return parsed.aircraft;
}

export function loadTypeRules(
  file: URL | string = new URL('type-rules.json', FLEET_DIR),
): TypeRule[] {
  const parsed = z
    .object({ rules: z.array(TypeRuleSchema) })
    .parse(JSON.parse(readFileSync(file, 'utf8')));
  return parsed.rules.map((r) => ({
    pattern: new RegExp(r.pattern),
    source: r.pattern,
    class: r.class,
    seats: r.seats,
  }));
}

export function classifyType(
  type: string | null | undefined,
  rules: readonly TypeRule[],
): TypeRule | null {
  const t = normaliseType(type);
  if (!t) return null;
  return rules.find((r) => r.pattern.test(t)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// API records (validated loosely: only the fields we rely on)

export const ApiAircraftSchema = z.looseObject({
  id: z.number().int(),
  callsign: z.string().nullish(),
  registratie: z.string(),
  type: z.string().nullish(),
  category: z.string().nullish(),
  configuration: z.string().nullish(),
  pilots: z.number().int().nullish(),
});
export type ApiAircraft = z.infer<typeof ApiAircraftSchema>;

export const ApiAccountSchema = z.looseObject({
  id: z.number().int(),
  name: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  is_active: z.boolean(),
  groups: z.array(z.string()).default([]),
});
export type ApiAccount = z.infer<typeof ApiAccountSchema>;

// ---------------------------------------------------------------------------------------------
// Three-tier aircraft join

export interface AircraftMatch {
  tier: MatchTier;
  /** Canonical registration key for the `aircraft` row; null when unmatched. */
  registration: string | null;
  fleet: FleetEntry | null;
  api: ApiAircraft | null;
  rule: TypeRule | null;
}

export interface FlightAircraftFields {
  kist_id: number | null;
  registratie: string | null;
  type: string | null;
}

/** Prefix for visitor rows that have a type but no registration. */
export const TYPE_ONLY_PREFIX = 'TYPE:';

/**
 * Resolves a flight record to an aircraft, in order:
 *   1. `kist_id` against the API fleet;
 *   2. normalised registration against the curated table (incl. aliases) and API fleet;
 *   2b. registration equal to a fleet callsign (flights logged as "EHY" for G-DEHY);
 *   3. free-text type rules, for visiting and privately-based aircraft outside the fleet.
 * An id-only join silently drops null-`kist_id` records; never skip tiers 2–3.
 */
export class AircraftResolver {
  readonly #apiById = new Map<number, ApiAircraft>();
  readonly #fleetByReg = new Map<string, FleetEntry>();
  /** Normalised registration (API or curated) → canonical registration. */
  readonly #canonical = new Map<string, string>();
  readonly #byCallsign = new Map<string, string>();
  readonly #rules: readonly TypeRule[];

  constructor(
    api: readonly ApiAircraft[],
    fleet: readonly FleetEntry[],
    rules: readonly TypeRule[],
  ) {
    this.#rules = rules;
    for (const f of fleet) {
      for (const reg of [f.registration, ...(f.aliases ?? [])]) {
        const key = normaliseRegistration(reg);
        this.#fleetByReg.set(key, f);
        this.#canonical.set(key, normaliseRegistration(f.registration));
      }
    }
    const callsignTargets = new Map<string, Set<string>>();
    for (const a of api) {
      this.#apiById.set(a.id, a);
      const key = normaliseRegistration(a.registratie);
      if (!this.#canonical.has(key)) this.#canonical.set(key, key);
      const callsign = a.callsign?.trim().toUpperCase();
      if (callsign) {
        const set = callsignTargets.get(callsign) ?? new Set();
        set.add(this.#canonical.get(key)!);
        callsignTargets.set(callsign, set);
      }
    }
    // Only unambiguous callsigns are usable as a join key.
    for (const [callsign, targets] of callsignTargets) {
      if (targets.size === 1) this.#byCallsign.set(callsign, [...targets][0]!);
    }
  }

  fleetEntry(registration: string): FleetEntry | null {
    return this.#fleetByReg.get(registration) ?? null;
  }

  /** The API aircraft whose registration canonicalises to `registration` (first, if several). */
  apiFor(registration: string): ApiAircraft | null {
    for (const a of this.#apiById.values()) {
      if (this.#canonical.get(normaliseRegistration(a.registratie)) === registration) return a;
    }
    return null;
  }

  resolve(f: FlightAircraftFields): AircraftMatch {
    const matched = (
      tier: MatchTier,
      registration: string,
      api: ApiAircraft | null,
    ): AircraftMatch => ({
      tier,
      registration,
      fleet: this.#fleetByReg.get(registration) ?? null,
      api: api ?? this.apiFor(registration),
      rule: null,
    });

    if (f.kist_id != null) {
      const api = this.#apiById.get(f.kist_id);
      if (api)
        return matched(
          'kist-id',
          this.#canonical.get(normaliseRegistration(api.registratie))!,
          api,
        );
    }
    const reg = normaliseRegistration(f.registratie);
    if (reg) {
      const canonical = this.#canonical.get(reg);
      if (canonical) return matched('registration', canonical, null);
      const viaCallsign = this.#byCallsign.get(reg);
      if (viaCallsign) return matched('callsign', viaCallsign, null);
    }
    const rule = classifyType(f.type, this.#rules);
    if (rule) {
      return {
        tier: 'type-rule',
        registration: reg || `${TYPE_ONLY_PREFIX}${normaliseType(f.type)}`,
        fleet: null,
        api: null,
        rule,
      };
    }
    return { tier: 'unmatched', registration: null, fleet: null, api: null, rule: null };
  }
}

// ---------------------------------------------------------------------------------------------
// Pilots

/** Account groups that mark a member as an instructor. */
export const DEFAULT_INSTRUCTOR_GROUPS = ['instructeur', 'basic_instructor'] as const;

export interface PilotRef {
  /** gliding.app account id when known. */
  accountId: number | null;
  normalisedName: string;
  displayName: string;
  via: 'account-id' | 'name' | 'name-only';
}

/**
 * Resolves P1/P2 references. Account ids are authoritative (the flight's name always matches
 * the account's in 2026 data); names are the fallback, via exact normalised match to a single
 * account (full name or first + last). Names matching nobody become name-only pilots.
 */
export class PilotDirectory {
  readonly accounts = new Map<number, ApiAccount>();
  readonly #byName = new Map<string, number | 'ambiguous'>();
  readonly #instructorGroups: ReadonlySet<string>;

  constructor(
    accounts: readonly ApiAccount[],
    instructorGroups: readonly string[] = DEFAULT_INSTRUCTOR_GROUPS,
  ) {
    this.#instructorGroups = new Set(instructorGroups);
    for (const a of accounts) {
      this.accounts.set(a.id, a);
      for (const key of accountNameKeys(a)) {
        const prev = this.#byName.get(key);
        this.#byName.set(key, prev === undefined || prev === a.id ? a.id : 'ambiguous');
      }
    }
  }

  isInstructor(accountId: number | null): boolean {
    if (accountId == null) return false;
    return this.accounts.get(accountId)?.groups.some((g) => this.#instructorGroups.has(g)) ?? false;
  }

  resolve(
    accountId: number | null | undefined,
    rawName: string | null | undefined,
  ): PilotRef | null {
    if (accountId != null) {
      const a = this.accounts.get(accountId);
      if (a) return { accountId, ...accountDisplay(a), via: 'account-id' };
    }
    const normalised = normaliseName(rawName);
    if (!normalised) return null;
    const hit = this.#byName.get(normalised);
    if (typeof hit === 'number')
      return { accountId: hit, ...accountDisplay(this.accounts.get(hit)!), via: 'name' };
    return {
      accountId: null,
      normalisedName: normalised,
      displayName: rawName!.trim().replace(/\s+/g, ' '),
      via: 'name-only',
    };
  }
}

export function accountNameKeys(a: ApiAccount): string[] {
  const keys = [normaliseName(a.name), normaliseName(`${a.first_name ?? ''} ${a.last_name ?? ''}`)];
  return [...new Set(keys.filter(Boolean))];
}

function accountDisplay(a: ApiAccount): { normalisedName: string; displayName: string } {
  const displayName = (
    a.name?.trim() ||
    `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim() ||
    `account ${a.id}`
  ).replace(/\s+/g, ' ');
  return { normalisedName: normaliseName(displayName) || `account-${a.id}`, displayName };
}
