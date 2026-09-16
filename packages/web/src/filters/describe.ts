import type { Meta } from '../state/api.ts';
import {
  CLASS_LABELS,
  formatDistance,
  formatDuration,
  formatHeight,
  formatShortDate,
  launchLabel,
  toDisplayDatum,
  type Units,
} from '../state/format.ts';
import {
  AIRCRAFT_CLASSES,
  latestSeason,
  sameSegment,
  type Filters,
  type Segment,
} from '../state/url.ts';

export interface ActiveFilter {
  key: string;
  label: string;
  /** Applying this patch removes (or relaxes) the filter. */
  clear: Partial<Filters>;
  clearLabel: string;
}

/** Every active filter as a human label with a way to remove it — chips and empty states. */
export function describeFilters(
  f: Filters,
  meta: Meta | null,
  units: Units,
  gates: readonly Segment[] = [],
): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  const datum = toDisplayDatum(f.datum);

  if (f.through) {
    const t = f.through;
    const i = gates.findIndex((g) => sameSegment(g, t));
    const name = i >= 0 ? `gate ${i + 1}` : 'a gate';
    const m = (v: number): string => `${v < 0 ? '−' : ''}${Math.abs(Math.round(v))}`;
    const parts: string[] = [];
    if (t.offsetMin !== null || t.offsetMax !== null) {
      parts.push(
        t.offsetMin !== null && t.offsetMax !== null
          ? `${m(t.offsetMin)} to ${m(t.offsetMax)} m from its centre`
          : t.offsetMin !== null
            ? `≥ ${m(t.offsetMin)} m from its centre`
            : `< ${m(t.offsetMax!)} m from its centre`,
      );
    }
    if (t.heightMin !== null || t.heightMax !== null) {
      const h = (v: number): string => formatHeight(v, 'aal', units);
      parts.push(
        t.heightMin !== null && t.heightMax !== null
          ? `${h(t.heightMin)} – ${h(t.heightMax)}`
          : t.heightMin !== null
            ? `at or above ${h(t.heightMin)}`
            : `below ${h(t.heightMax!)}`,
      );
    }
    out.push({
      key: 'through',
      label: `Crosses ${name}${parts.length ? `, ${parts.join(', ')}` : ''}`,
      clear: { through: null },
      clearLabel: 'clear the gate selection',
    });
  }

  if (f.near) {
    const ceiling = f.ceilingM !== null ? ` below ${formatHeight(f.ceilingM, datum, units)}` : '';
    out.push({
      key: 'near',
      label: `Within ${formatDistance(f.radiusM)} of point${ceiling}`,
      clear: { near: null, ceilingM: null, includeUncalibrated: false },
      clearLabel: 'clear the point',
    });
  }
  if (f.from || f.to) {
    const season = latestSeason(meta?.dateBounds ?? null);
    const label =
      f.from && f.to
        ? `${formatShortDate(f.from)} – ${formatShortDate(f.to)} ${f.to.slice(0, 4)}`
        : f.from
          ? `From ${formatShortDate(f.from)} ${f.from.slice(0, 4)}`
          : `Until ${formatShortDate(f.to!)} ${f.to!.slice(0, 4)}`;
    out.push({
      key: 'dates',
      label,
      clear: { from: null, to: null },
      clearLabel: season ? 'all dates' : 'clear the dates',
    });
  }
  if (f.classes.length && f.classes.length < AIRCRAFT_CLASSES.length) {
    out.push({
      key: 'class',
      label: f.classes.map((c) => CLASS_LABELS[c] ?? c).join(', '),
      clear: { classes: [] },
      clearLabel: 'all aircraft classes',
    });
  }
  if (f.launch.length) {
    out.push({
      key: 'launch',
      label: f.launch.map(launchLabel).join(', '),
      clear: { launch: [] },
      clearLabel: 'any launch',
    });
  }
  if (f.registrations.length) {
    out.push({
      key: 'registration',
      label: f.registrations.join(', '),
      clear: { registrations: [] },
      clearLabel: 'any aircraft',
    });
  }
  if (f.pilots.length) {
    const names = f.pilots.map(
      (id) => meta?.pilots.find((p) => p.id === id)?.name ?? `Pilot ${id}`,
    );
    out.push({
      key: 'pilot',
      label: `${names.join(', ')}${f.includeP2 ? ' (P1 or P2)' : ' (P1)'}`,
      clear: { pilots: [], includeP2: false },
      clearLabel: 'any pilot',
    });
  }
  if (f.training !== 'all') {
    out.push({
      key: 'training',
      label: f.training === 'yes' ? 'Training' : 'Non-training',
      clear: { training: 'all' },
      clearLabel: 'training and non-training',
    });
  }
  if (f.home !== null || f.site) {
    out.push({
      key: 'site',
      label: f.site ? `From ${f.site}` : f.home ? 'Home departures' : 'Away departures',
      clear: { home: null, site: null },
      clearLabel: 'any departure site',
    });
  }
  if (f.durationMin !== null || f.durationMax !== null) {
    out.push({
      key: 'duration',
      label: rangeLabel('Duration', f.durationMin, f.durationMax, formatDuration),
      clear: { durationMin: null, durationMax: null },
      clearLabel: 'any duration',
    });
  }
  if (f.heightMin !== null || f.heightMax !== null) {
    out.push({
      key: 'height',
      label: rangeLabel('Max height', f.heightMin, f.heightMax, (m) =>
        formatHeight(m, datum, units),
      ),
      clear: { heightMin: null, heightMax: null },
      clearLabel: 'any height',
    });
  }
  return out;
}

function rangeLabel(
  name: string,
  min: number | null,
  max: number | null,
  fmt: (v: number) => string,
): string {
  if (min !== null && max !== null) return `${name} ${fmt(min)} – ${fmt(max)}`;
  return min !== null ? `${name} ≥ ${fmt(min)}` : `${name} ≤ ${fmt(max!)}`;
}

/** Order in which filters are suggested for relaxing when nothing matches: most restrictive first. */
const RELAX_ORDER = [
  'through',
  'near',
  'pilot',
  'registration',
  'dates',
  'height',
  'duration',
  'launch',
  'training',
  'site',
  'class',
];

export interface EmptyState {
  message: string;
  actions: ActiveFilter[];
}

/** "No flights match" that says what to change, with up to three one-click fixes. */
export function emptyState(
  f: Filters,
  meta: Meta | null,
  units: Units,
  gates: readonly Segment[] = [],
): EmptyState {
  if (meta && meta.counts.flights === 0) {
    return {
      message:
        'The API has no flights at all: run the sync, or point the API at the synced data directory (DATA_DIR).',
      actions: [],
    };
  }
  const active = describeFilters(f, meta, units, gates).sort(
    (a, b) => RELAX_ORDER.indexOf(a.key) - RELAX_ORDER.indexOf(b.key),
  );
  if (!active.length) {
    return { message: 'No flights have been synced yet. Run the sync, then reload.', actions: [] };
  }
  const actions = active.slice(0, 3);
  const suggestions = actions.map((a) => a.clearLabel);
  const joined =
    suggestions.length > 1
      ? `${suggestions.slice(0, -1).join(', ')} or ${suggestions[suggestions.length - 1]}`
      : suggestions[0];
  return { message: `No flights match these filters. Try ${joined}.`, actions };
}
