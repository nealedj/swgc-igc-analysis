import type { Flight } from './api.ts';
export type Units = 'ft' | 'm';

/** Height datums as shown: above airfield level, or above mean sea level. */
export type DisplayDatum = 'aal' | 'amsl';

/** Height datums as the API names them. */
export type ApiDatum = 'field' | 'amsl';

export const FT_PER_M = 1 / 0.3048;

export const toApiDatum = (d: DisplayDatum): ApiDatum => (d === 'aal' ? 'field' : 'amsl');
export const toDisplayDatum = (d: ApiDatum): DisplayDatum => (d === 'field' ? 'aal' : 'amsl');

export function fromMetres(m: number, units: Units): number {
  return units === 'ft' ? m * FT_PER_M : m;
}

export function toMetres(value: number, units: Units): number {
  return units === 'ft' ? value / FT_PER_M : value;
}

const integer = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

/** A height in the chosen units, rounded for display (feet to 10 ft, metres to 1 m). */
export function heightNumber(m: number, units: Units): number {
  const v = fromMetres(m, units);
  return units === 'ft' ? Math.round(v / 10) * 10 : Math.round(v);
}

/**
 * Every height on screen goes through here: value, unit and datum — never a bare number.
 * This is a safety tool, and an unlabelled height is a defect (BRIEF §12).
 */
export function formatHeight(
  m: number | null | undefined,
  datum: DisplayDatum,
  units: Units,
): string {
  if (m === null || m === undefined || !Number.isFinite(m)) return `— ${units} ${datum}`;
  return `${integer.format(heightNumber(m, units))} ${units} ${datum}`;
}

export function formatDistance(m: number | null | undefined): string {
  if (m === null || m === undefined || !Number.isFinite(m)) return '— m';
  if (Math.abs(m) < 1000) return `${integer.format(Math.round(m))} m`;
  return `${(m / 1000).toFixed(Math.abs(m) < 10_000 ? 1 : 0)} km`;
}

export function formatDuration(min: number | null | undefined): string {
  if (min === null || min === undefined || !Number.isFinite(min)) return '—';
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const mm = total % 60;
  return h ? `${h} h ${String(mm).padStart(2, '0')} min` : `${mm} min`;
}

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const shortDateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** `YYYY-MM-DD` → "Sun 14 Jun 2026". */
export function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : dateFmt.format(d);
}

/** `YYYY-MM-DD` → "14 Jun". */
export function formatShortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : shortDateFmt.format(d);
}

const localTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

/** Epoch seconds → local (UK) wall-clock "HH:MM". */
export function formatLocalTime(epochS: number): string {
  return localTime.format(new Date(epochS * 1000));
}

export const LAUNCH_LABELS: Readonly<Record<string, string>> = {
  aerotow: 'Aerotow',
  winch: 'Winch',
  'self-launch': 'Self-launch',
  tmg: 'TMG',
  'tug-tow': 'Tug towing',
  powered: 'Powered',
  other: 'Other',
};

export function launchLabel(v: string | null | undefined): string {
  if (!v) return 'Unknown launch';
  return LAUNCH_LABELS[v] ?? v;
}

export const CLASS_LABELS: Readonly<Record<string, string>> = {
  glider: 'Glider',
  motorglider: 'Motorglider',
  tug: 'Tug',
};

/** The registration, or what can be said without it: private ones are left out when anonymised. */
export function aircraftLabel(f: Pick<Flight, 'aircraft' | 'registrationRaw'>): string {
  return (
    f.aircraft?.registration ??
    f.registrationRaw ??
    (f.aircraft ? 'Private aircraft' : 'Unknown aircraft')
  );
}
