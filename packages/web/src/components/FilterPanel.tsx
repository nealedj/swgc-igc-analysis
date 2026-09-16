import { useMemo, useState, type ReactNode } from 'react';
import type { Meta } from '../state/api.ts';
import {
  CLASS_LABELS,
  formatDistance,
  fromMetres,
  launchLabel,
  toMetres,
  type Units,
} from '../state/format.ts';
import { AIRCRAFT_CLASSES, type Filters } from '../state/url.ts';

export interface FilterPanelProps {
  filters: Filters;
  meta: Meta | null;
  units: Units;
  onChange: (patch: Partial<Filters>) => void;
  picking: boolean;
  onTogglePicking: () => void;
}

function Section(props: { title: string; value?: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="section" open={props.open}>
      <summary>
        <span className="label">{props.title}</span>
        {props.value && <span className="summary-value">{props.value}</span>}
      </summary>
      <div className="section-body">{props.children}</div>
    </details>
  );
}

const numberOrNull = (raw: string): number | null => {
  if (raw.trim() === '') return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
};

const toggle = <T,>(list: readonly T[], item: T): T[] =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

/** Metres ↔ the input's display units, rounded so a typed value reads back unchanged. */
const heightInput = (m: number | null, units: Units): string =>
  m === null ? '' : String(Math.round(fromMetres(m, units)));

export function FilterPanel({
  filters: f,
  meta,
  units,
  onChange,
  picking,
  onTogglePicking,
}: FilterPanelProps) {
  const [aircraftQuery, setAircraftQuery] = useState('');
  const [pilotQuery, setPilotQuery] = useState('');
  const datumLabel = f.datum === 'field' ? 'aal' : 'amsl';

  const classCounts = useMemo(
    () => new Map((meta?.classes ?? []).map((c) => [c.value, c.flights])),
    [meta],
  );
  const years = useMemo(() => {
    if (!meta?.dateBounds) return [];
    const out: number[] = [];
    for (
      let y = Number(meta.dateBounds.last.slice(0, 4));
      y >= Number(meta.dateBounds.first.slice(0, 4));
      y--
    )
      out.push(y);
    return out;
  }, [meta]);

  const aircraftMatches = useMemo(() => {
    const q = aircraftQuery.trim().toUpperCase().replace(/\s+/g, '');
    if (!meta || !q) return [];
    return meta.aircraft
      .filter(
        (a) =>
          !f.registrations.includes(a.registration) &&
          (a.registration.replace(/-/g, '').includes(q.replace(/-/g, '')) ||
            (a.type ?? '').toUpperCase().includes(q)),
      )
      .slice(0, 8);
  }, [meta, aircraftQuery, f.registrations]);

  const pilotMatches = useMemo(() => {
    const q = pilotQuery.trim().toLowerCase();
    if (!meta || q.length < 2) return [];
    return meta.pilots
      .filter((p) => !f.pilots.includes(p.id) && p.name.toLowerCase().includes(q))
      .slice(0, 8);
  }, [meta, pilotQuery, f.pilots]);

  const pilotName = (id: number): string =>
    meta?.pilots.find((p) => p.id === id)?.name ?? `Pilot ${id}`;

  return (
    <div>
      <Section
        title="Aircraft class"
        value={f.classes.length ? f.classes.map((c) => CLASS_LABELS[c]).join(', ') : 'All'}
        open
      >
        {AIRCRAFT_CLASSES.map((c) => (
          <label key={c} className="check">
            <input
              type="checkbox"
              checked={f.classes.includes(c)}
              onChange={() => onChange({ classes: toggle(f.classes, c) })}
            />
            {CLASS_LABELS[c]}
            <span className="count">{classCounts.get(c)?.toLocaleString('en-GB') ?? ''}</span>
          </label>
        ))}
        {f.classes.length === 0 && (
          <p className="help">No class selected: all classes are shown.</p>
        )}
      </Section>

      <Section
        title="Dates"
        value={f.from || f.to ? `${f.from ?? '…'} – ${f.to ?? '…'}` : 'All'}
        open
      >
        <div className="pair">
          <label className="field-row">
            <span className="help">From</span>
            <input
              type="date"
              value={f.from ?? ''}
              max={f.to ?? undefined}
              onChange={(e) => onChange({ from: e.target.value || null })}
            />
          </label>
          <label className="field-row">
            <span className="help">To</span>
            <input
              type="date"
              value={f.to ?? ''}
              min={f.from ?? undefined}
              onChange={(e) => onChange({ to: e.target.value || null })}
            />
          </label>
        </div>
        <div className="chips" style={{ padding: 0 }}>
          {years.map((y) => (
            <button
              key={y}
              type="button"
              className="btn"
              aria-pressed={f.from === `${y}-01-01` && f.to === `${y}-12-31`}
              onClick={() => onChange({ from: `${y}-01-01`, to: `${y}-12-31` })}
            >
              {y} season
            </button>
          ))}
          <button type="button" className="btn" onClick={() => onChange({ from: null, to: null })}>
            All dates
          </button>
        </div>
      </Section>

      <Section
        title="Training"
        value={f.training === 'all' ? 'All' : f.training === 'yes' ? 'Training' : 'Non-training'}
      >
        <div className="seg" role="group" aria-label="Training status">
          {(['all', 'yes', 'no'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={f.training === v}
              onClick={() => onChange({ training: v })}
            >
              {v === 'all' ? 'All' : v === 'yes' ? 'Training' : 'Non-training'}
            </button>
          ))}
        </div>
        <p className="help">
          Instructional flights by the club&apos;s rule; a hand-set override wins.
        </p>
      </Section>

      <Section
        title="Launch"
        value={f.launch.length ? f.launch.map(launchLabel).join(', ') : 'Any'}
      >
        {(meta?.launchMethods ?? [])
          .filter((l): l is { value: string; flights: number } => l.value !== null)
          .map((l) => (
            <label key={l.value} className="check">
              <input
                type="checkbox"
                checked={f.launch.includes(l.value)}
                onChange={() => onChange({ launch: toggle(f.launch, l.value) })}
              />
              {launchLabel(l.value)}
              <span className="count">{l.flights.toLocaleString('en-GB')}</span>
            </label>
          ))}
      </Section>

      <Section
        title="Departure"
        value={f.site ?? (f.home === true ? 'Home' : f.home === false ? 'Away' : 'Any')}
      >
        <div className="seg" role="group" aria-label="Departure field">
          {([null, true, false] as const).map((v) => (
            <button
              key={String(v)}
              type="button"
              aria-pressed={f.home === v && !f.site}
              onClick={() => onChange({ home: v, site: null })}
            >
              {v === null ? 'Any' : v ? 'Home field' : 'Away'}
            </button>
          ))}
        </div>
        <label className="field-row">
          <span className="help">Departure site</span>
          <select
            value={f.site ?? ''}
            onChange={(e) => onChange({ site: e.target.value || null, home: null })}
          >
            <option value="">Any site</option>
            {(meta?.departureSites ?? []).map((s) => (
              <option key={s.value} value={s.value}>
                {s.value} ({s.flights.toLocaleString('en-GB')})
              </option>
            ))}
          </select>
        </label>
      </Section>

      <Section title="Aircraft" value={f.registrations.length ? f.registrations.join(', ') : 'Any'}>
        {f.registrations.length > 0 && (
          <div className="chips" style={{ padding: 0 }}>
            {f.registrations.map((r) => (
              <span key={r} className="chip">
                {r}
                <button
                  type="button"
                  aria-label={`Remove ${r}`}
                  onClick={() =>
                    onChange({ registrations: f.registrations.filter((x) => x !== r) })
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          type="search"
          placeholder="Registration or type"
          aria-label="Find aircraft by registration or type"
          value={aircraftQuery}
          onChange={(e) => setAircraftQuery(e.target.value)}
        />
        {aircraftMatches.length > 0 && (
          <div className="suggestions">
            {aircraftMatches.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => {
                  onChange({ registrations: [...f.registrations, a.registration] });
                  setAircraftQuery('');
                }}
              >
                <span>
                  {a.registration} <span className="muted">{a.type ?? ''}</span>
                </span>
                <span className="muted num">{a.flights}</span>
              </button>
            ))}
          </div>
        )}
      </Section>

      <Section title="Pilot" value={f.pilots.length ? f.pilots.map(pilotName).join(', ') : 'Any'}>
        {f.pilots.length > 0 && (
          <div className="chips" style={{ padding: 0 }}>
            {f.pilots.map((id) => (
              <span key={id} className="chip">
                {pilotName(id)}
                <button
                  type="button"
                  aria-label={`Remove ${pilotName(id)}`}
                  onClick={() => onChange({ pilots: f.pilots.filter((x) => x !== id) })}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          type="search"
          placeholder="Type at least 2 letters"
          aria-label="Find pilot by name"
          value={pilotQuery}
          onChange={(e) => setPilotQuery(e.target.value)}
        />
        {pilotMatches.length > 0 && (
          <div className="suggestions">
            {pilotMatches.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onChange({ pilots: [...f.pilots, p.id] });
                  setPilotQuery('');
                }}
              >
                <span>{p.name}</span>
                <span className="muted num">{p.flightsAsP1 + p.flightsAsP2}</span>
              </button>
            ))}
          </div>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={f.includeP2}
            disabled={!f.pilots.length}
            onChange={(e) => onChange({ includeP2: e.target.checked })}
          />
          Include flights as P2
        </label>
      </Section>

      <Section
        title="Duration"
        value={
          f.durationMin !== null || f.durationMax !== null
            ? `${f.durationMin ?? 0}–${f.durationMax ?? '…'} min`
            : 'Any'
        }
      >
        <div className="pair">
          <label className="field-row">
            <span className="help">At least (min)</span>
            <input
              type="number"
              min={0}
              value={f.durationMin ?? ''}
              onChange={(e) => onChange({ durationMin: numberOrNull(e.target.value) })}
            />
          </label>
          <label className="field-row">
            <span className="help">At most (min)</span>
            <input
              type="number"
              min={0}
              value={f.durationMax ?? ''}
              onChange={(e) => onChange({ durationMax: numberOrNull(e.target.value) })}
            />
          </label>
        </div>
      </Section>

      <Section title="Height datum and max height" value={`${units} ${datumLabel}`}>
        <div className="seg" role="group" aria-label="Height datum for filters">
          <button
            type="button"
            aria-pressed={f.datum === 'field'}
            onClick={() => onChange({ datum: 'field' })}
          >
            Above airfield (aal)
          </button>
          <button
            type="button"
            aria-pressed={f.datum === 'amsl'}
            onClick={() => onChange({ datum: 'amsl' })}
          >
            Above sea level (amsl)
          </button>
        </div>
        <div className="pair">
          <label className="field-row">
            <span className="help">
              Peak at least ({units} {datumLabel})
            </span>
            <input
              type="number"
              value={heightInput(f.heightMin, units)}
              onChange={(e) => {
                const v = numberOrNull(e.target.value);
                onChange({ heightMin: v === null ? null : toMetres(v, units) });
              }}
            />
          </label>
          <label className="field-row">
            <span className="help">
              Peak at most ({units} {datumLabel})
            </span>
            <input
              type="number"
              value={heightInput(f.heightMax, units)}
              onChange={(e) => {
                const v = numberOrNull(e.target.value);
                onChange({ heightMax: v === null ? null : toMetres(v, units) });
              }}
            />
          </label>
        </div>
        {f.datum === 'field' && (
          <p className="help">
            Height above airfield exists only for flights with a measured ground datum.
          </p>
        )}
      </Section>

      <Section
        title="Passes near a point"
        value={f.near ? `within ${formatDistance(f.radiusM)}` : 'Off'}
        open={!!f.near || picking}
      >
        <div className="chips" style={{ padding: 0 }}>
          <button type="button" className="btn" aria-pressed={picking} onClick={onTogglePicking}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M8 1v3M8 12v3M1 8h3M12 8h3" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            {picking ? 'Click the map…' : f.near ? 'Move point' : 'Pick point on map'}
          </button>
          {f.near && (
            <button
              type="button"
              className="btn"
              onClick={() => onChange({ near: null, ceilingM: null, includeUncalibrated: false })}
            >
              Clear point
            </button>
          )}
        </div>
        {f.near && (
          <>
            <p className="help num">
              {f.near.lat.toFixed(5)}, {f.near.lon.toFixed(5)}
            </p>
            <label className="field-row">
              <span className="help">
                Radius <span className="num">{formatDistance(f.radiusM)}</span>
              </span>
              <input
                type="range"
                min={50}
                max={5000}
                step={50}
                value={f.radiusM}
                onChange={(e) => onChange({ radiusM: Number(e.target.value) })}
              />
            </label>
            <label className="field-row">
              <span className="help">
                At or below ({units} {datumLabel}, optional)
              </span>
              <input
                type="number"
                value={heightInput(f.ceilingM, units)}
                onChange={(e) => {
                  const v = numberOrNull(e.target.value);
                  onChange({ ceilingM: v === null ? null : toMetres(v, units) });
                }}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={f.includeUncalibrated}
                onChange={(e) => onChange({ includeUncalibrated: e.target.checked })}
              />
              Include uncalibrated flights
            </label>
            <p className="help">
              Only airborne passes count: more than {meta?.definitions.airborne.minAglM ?? 10} m
              above the airfield, or away from it. Uncalibrated flights can only be judged by
              groundspeed, which also counts take-off rolls.
            </p>
          </>
        )}
      </Section>
    </div>
  );
}
