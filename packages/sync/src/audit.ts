import { normaliseRegistration } from '@swgc/core';
import type { Db } from '@swgc/db';
import type { ApiAircraft, FleetEntry } from './join.ts';

export interface FleetAuditRow {
  registration: string;
  table: FleetEntry | null;
  api: ApiAircraft[];
  flags: string[];
}

/** What a non-empty API `configuration` implies about class. */
const CONFIGURATION_CLASSES: Record<string, ReadonlyArray<FleetEntry['class']>> = {
  glider: ['glider'],
  sep: ['tug', 'motorglider'],
  tmg: ['motorglider'],
};

/**
 * Compare the curated fleet table with gliding.app's fleet. Flags every disagreement so fleet
 * drift (someone adds an aircraft) surfaces. API class/seat fields are known to be wrong
 * in places; the table wins, but disagreements are still shown.
 */
export function auditFleet(
  api: readonly ApiAircraft[],
  fleet: readonly FleetEntry[],
): FleetAuditRow[] {
  const canonical = new Map<string, FleetEntry>();
  for (const f of fleet)
    for (const reg of [f.registration, ...(f.aliases ?? [])])
      canonical.set(normaliseRegistration(reg), f);

  const rows = new Map<string, FleetAuditRow>();
  for (const f of fleet) {
    const registration = normaliseRegistration(f.registration);
    rows.set(registration, { registration, table: f, api: [], flags: [] });
  }
  for (const a of api) {
    const reg = normaliseRegistration(a.registratie);
    const entry = canonical.get(reg);
    const key = entry ? normaliseRegistration(entry.registration) : reg;
    const row = rows.get(key) ?? { registration: key, table: null, api: [], flags: [] };
    row.api.push(a);
    rows.set(key, row);
  }

  for (const row of rows.values()) {
    const { table, api: apiRows } = row;
    if (!table) row.flags.push('NOT IN FLEET TABLE');
    if (apiRows.length === 0) row.flags.push('not in API fleet');
    if (apiRows.length > 1)
      row.flags.push(
        `${apiRows.length} API entries (${apiRows.map((a) => a.registratie).join(', ')})`,
      );
    if (table) {
      for (const a of apiRows) {
        if (a.pilots != null && a.pilots !== table.seats)
          row.flags.push(`API seats ${a.pilots} ≠ ${table.seats}`);
        const conf = a.configuration?.trim().toLowerCase();
        const allowed = conf ? CONFIGURATION_CLASSES[conf] : undefined;
        if (conf && (!allowed || !allowed.includes(table.class)))
          row.flags.push(`API configuration "${a.configuration}" vs ${table.class}`);
      }
    }
    row.flags = [...new Set(row.flags)];
  }
  return [...rows.values()].sort((a, b) => a.registration.localeCompare(b.registration));
}

export function formatFleetAudit(rows: readonly FleetAuditRow[]): string {
  const header = [
    'REGISTRATION',
    'CLASS',
    'SEATS',
    'TYPE (table)',
    'API type',
    'API seats',
    'API config',
    'FLAGS',
  ];
  const lines = rows.map((r) => [
    r.registration,
    r.table?.class ?? '—',
    r.table ? String(r.table.seats) : '—',
    r.table?.type ?? '—',
    [...new Set(r.api.map((a) => a.type ?? ''))].join(' / ') || '—',
    [...new Set(r.api.map((a) => String(a.pilots ?? '')))].join('/') || '—',
    [...new Set(r.api.map((a) => a.configuration ?? ''))].join('/') || '—',
    r.flags.join('; ') || 'ok',
  ]);
  const widths = header.map((h, i) =>
    Math.min(40, Math.max(h.length, ...lines.map((l) => l[i]!.length))),
  );
  const fmt = (cells: string[]): string =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.slice(0, widths[i]).padEnd(widths[i]!)))
      .join('  ');
  const flagged = rows.filter((r) => r.flags.length).length;
  return [
    fmt(header),
    fmt(widths.map((w) => '-'.repeat(w))),
    ...lines.map(fmt),
    '',
    `${rows.length} aircraft, ${flagged} with flags`,
  ].join('\n');
}

export interface TrainingCrosstabRow {
  isFis: number | null;
  apiIsTraining: number | null;
  seats: number | null;
  hasP2: number;
  p1Instructor: number;
  p2Instructor: number;
  n: number;
}

export interface TrainingListRow {
  date: string;
  startTime: string | null;
  registration: string | null;
  p1: string | null;
  p2: string | null;
  isFis: number | null;
  isTraining: number | null;
  confidence: string | null;
  override: number | null;
}

/**
 * Evidence for what `is_fis` means: cross-tabulated against seats, P2 presence and roster
 * instructors, plus (on request) a per-flight list for a period someone can check by hand.
 */
export function trainingProbe(
  db: Db,
  range: { from?: string | undefined; to?: string | undefined },
): {
  crosstab: TrainingCrosstabRow[];
  verdicts: Array<{ isTraining: number | null; confidence: string | null; n: number }>;
  list: TrainingListRow[];
} {
  const sqlite = db.$client;
  const where = `f.is_deleted = 0 and (@from is null or f.date >= @from) and (@to is null or f.date <= @to)`;
  const params = { from: range.from ?? null, to: range.to ?? null };
  const crosstab = sqlite
    .prepare(
      `select f.is_fis as isFis, f.api_is_training as apiIsTraining, a.seats as seats,
              (f.p2_pilot_id is not null) as hasP2,
              coalesce(p1.is_instructor, 0) as p1Instructor, coalesce(p2.is_instructor, 0) as p2Instructor,
              count(*) as n
       from flight f left join aircraft a on a.id = f.aircraft_id
       left join pilot p1 on p1.id = f.p1_pilot_id left join pilot p2 on p2.id = f.p2_pilot_id
       where ${where} and coalesce(a.class, '') != 'tug'
       group by 1, 2, 3, 4, 5, 6 order by n desc`,
    )
    .all(params) as TrainingCrosstabRow[];
  const verdicts = sqlite
    .prepare(
      `select f.is_training as isTraining, f.training_confidence as confidence, count(*) as n
       from flight f where ${where} group by 1, 2 order by n desc`,
    )
    .all(params) as Array<{ isTraining: number | null; confidence: string | null; n: number }>;
  const list = sqlite
    .prepare(
      `select f.date, f.start_time as startTime, coalesce(a.registration, f.registration_raw) as registration,
              p1.display_name as p1, p2.display_name as p2, f.is_fis as isFis, f.is_training as isTraining,
              f.training_confidence as confidence, f.is_training_override as override
       from flight f left join aircraft a on a.id = f.aircraft_id
       left join pilot p1 on p1.id = f.p1_pilot_id left join pilot p2 on p2.id = f.p2_pilot_id
       where ${where} and coalesce(a.class, '') != 'tug'
       order by f.date, f.start_time`,
    )
    .all(params) as TrainingListRow[];
  return { crosstab, verdicts, list };
}
