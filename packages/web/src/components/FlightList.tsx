import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GROUP_HEX, groupIndex } from '../map/colours.ts';
import type { Flight } from '../state/api.ts';
import {
  formatDistance,
  formatHeight,
  formatShortDate,
  launchLabel,
  type Units,
} from '../state/format.ts';
import type { ColourBy } from '../state/url.ts';

export interface FlightListProps {
  flights: readonly Flight[];
  units: Units;
  colour: ColourBy;
  hovered: string | null;
  pinned: string | null;
  onHover: (uuid: string | null) => void;
  onPin: (uuid: string) => void;
  /** Row height in px; must match `--row-h`. */
  rowHeight?: number;
}

const OVERSCAN = 6;

/**
 * Keyboard-navigable list synced with the map: arrows move, Enter pins, hovering a row
 * highlights its path. Windowed, so a whole season stays cheap.
 */
export function FlightList(p: FlightListProps) {
  const rowHeight = p.rowHeight ?? 52;
  const ref = useRef<HTMLUListElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => setViewport(el.clientHeight || 600);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (active >= p.flights.length) setActive(Math.max(0, p.flights.length - 1));
  }, [p.flights.length, active]);

  // Keep the pinned flight visible when it is pinned from the map.
  useEffect(() => {
    if (!p.pinned) return;
    const i = p.flights.findIndex((f) => f.uuid === p.pinned);
    if (i >= 0) {
      setActive(i);
      scrollIntoView(i);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.pinned, p.flights]);

  const scrollIntoView = (i: number): void => {
    const el = ref.current;
    if (!el) return;
    const top = i * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = top + rowHeight - el.clientHeight;
    }
  };

  const move = (i: number): void => {
    const next = Math.max(0, Math.min(p.flights.length - 1, i));
    setActive(next);
    scrollIntoView(next);
    p.onHover(p.flights[next]?.uuid ?? null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>): void => {
    const page = Math.max(1, Math.floor(viewport / rowHeight) - 1);
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(active + 1),
      ArrowUp: () => move(active - 1),
      PageDown: () => move(active + page),
      PageUp: () => move(active - page),
      Home: () => move(0),
      End: () => move(p.flights.length - 1),
      Enter: () => {
        const f = p.flights[active];
        if (f) p.onPin(f.uuid);
      },
      ' ': () => {
        const f = p.flights[active];
        if (f) p.onPin(f.uuid);
      },
    };
    const action = keys[e.key];
    if (action) {
      e.preventDefault();
      action();
    }
  };

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const last = Math.min(p.flights.length, Math.ceil((scrollTop + viewport) / rowHeight) + OVERSCAN);
  const activeId = p.flights[active] ? `flight-${p.flights[active]!.uuid}` : undefined;

  return (
    <ul
      ref={ref}
      className="list"
      role="listbox"
      aria-label="Flights"
      tabIndex={0}
      aria-activedescendant={activeId}
      onKeyDown={onKeyDown}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onMouseLeave={() => p.onHover(null)}
    >
      <li aria-hidden="true" style={{ height: p.flights.length * rowHeight, listStyle: 'none' }} />
      {p.flights.slice(first, last).map((f, k) => {
        const i = first + k;
        const calibrated = f.trace?.calibrated ?? false;
        const peak = f.trace
          ? calibrated
            ? formatHeight(f.trace.maxAltAglFieldM, 'aal', p.units)
            : formatHeight(f.trace.maxAltAmslM, 'amsl', p.units)
          : 'No trace';
        const registration = f.aircraft?.registration ?? f.registrationRaw ?? 'Unknown aircraft';
        const classes = ['flight-row'];
        if (i === active) classes.push('active');
        if (f.uuid === p.hovered) classes.push('hover');
        return (
          <li
            key={f.uuid}
            id={`flight-${f.uuid}`}
            role="option"
            aria-selected={f.uuid === p.pinned}
            className={classes.join(' ')}
            style={{ top: i * rowHeight }}
            onMouseEnter={() => p.onHover(f.uuid)}
            onClick={() => {
              setActive(i);
              p.onPin(f.uuid);
            }}
          >
            <span className="l1">
              <span
                className="swatch"
                style={{ background: GROUP_HEX[groupIndex(f, p.colour)] }}
                aria-hidden="true"
              />
              {registration}
              <span className="muted"> · {f.aircraft?.type ?? f.typeRaw ?? ''}</span>
            </span>
            <span className="l2">
              <span className="num">
                {formatShortDate(f.date)} {f.startTime ?? ''}
              </span>{' '}
              · {f.p1?.name ?? 'Unknown P1'} · {launchLabel(f.launchMethod)}
            </span>
            <span className="r">
              {f.crossing ? (
                <>
                  {f.crossing.offsetM >= 0 ? '+' : '−'}
                  {formatDistance(Math.abs(f.crossing.offsetM))}
                  <br />
                  <span className="muted">
                    {formatHeight(f.crossing.altAglFieldM, 'aal', p.units)}
                  </span>
                </>
              ) : f.approach ? (
                <>
                  {formatDistance(f.approach.distM)}
                  <br />
                  <span className="muted">
                    {f.approach.altAglFieldM !== null
                      ? formatHeight(f.approach.altAglFieldM, 'aal', p.units)
                      : formatHeight(f.approach.altAmslM, 'amsl', p.units)}
                  </span>
                </>
              ) : (
                <>
                  <span className="muted">max</span>
                  <br />
                  {peak}
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
