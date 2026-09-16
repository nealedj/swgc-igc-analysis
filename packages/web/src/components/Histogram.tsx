import { useId, type KeyboardEvent } from 'react';
import type { HistogramBin } from '../analysis/geometry.ts';
import { BAND_HEX, MAGENTA } from '../map/colours.ts';

export interface HistogramProps {
  title: string;
  bins: readonly HistogramBin[];
  /** A bin's range in words, with units and datum. */
  binLabel: (b: HistogramBin) => string;
  tickLabel: (v: number) => string;
  hovered: number | null;
  onHover: (index: number | null) => void;
  onSelect: (index: number) => void;
}

const W = 356;
const H = 118;
const PAD = { left: 34, right: 8, top: 14, bottom: 22 };
const AXIS = '#555f69';

/**
 * Counts per bin; every column is a button that selects its flights. Open-ended tail bins are
 * marked "<" and "≥" under their bars.
 */
export function Histogram(p: HistogramProps) {
  const titleId = useId();
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const max = Math.max(1, ...p.bins.map((b) => b.uuids.length));
  const bw = p.bins.length ? plotW / p.bins.length : plotW;
  const every = Math.max(1, Math.ceil((p.bins.length + 1) / 6));
  const edges = p.bins.length ? [...p.bins.map((b) => b.lo), p.bins[p.bins.length - 1]!.hi] : [];
  const hovered = p.hovered !== null ? p.bins[p.hovered] : undefined;
  const count = (n: number): string => `${n} flight${n === 1 ? '' : 's'}`;

  const onKey = (e: KeyboardEvent<SVGRectElement>, i: number): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      p.onSelect(i);
    }
  };

  return (
    <figure className="chart" aria-labelledby={titleId}>
      <figcaption>
        <span id={titleId} className="label">
          {p.title}
        </span>
      </figcaption>
      {p.bins.length === 0 ? (
        <p className="muted">No crossings.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`}>
          <g className="axis">
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={PAD.top + plotH}
              y2={PAD.top + plotH}
              stroke={AXIS}
            />
            <text x={PAD.left - 6} y={PAD.top + 4} textAnchor="end">
              {max}
            </text>
            <text x={PAD.left - 6} y={PAD.top + plotH} textAnchor="end">
              0
            </text>
            {edges.map((v, i) =>
              // Edges beside an open-ended bin would collide with its "<" / "≥" marker.
              v !== null &&
              (i % every === 0 || i === edges.length - 1) &&
              p.bins[i]?.hi !== null &&
              !(i === 1 && p.bins[0]?.lo === null) ? (
                <text key={i} x={PAD.left + i * bw} y={H - 6} textAnchor="middle">
                  {p.tickLabel(v)}
                </text>
              ) : null,
            )}
            {p.bins.map((b, i) =>
              b.lo === null || b.hi === null ? (
                <text key={`open-${i}`} x={PAD.left + (i + 0.5) * bw} y={H - 6} textAnchor="middle">
                  {b.lo === null ? '<' : '≥'}
                </text>
              ) : null,
            )}
          </g>
          {p.bins.map((b, i) => {
            const h = (b.uuids.length / max) * plotH;
            const active = i === p.hovered;
            return (
              <g key={`${b.lo}:${b.hi}`}>
                <rect
                  x={PAD.left + i * bw + 1}
                  y={PAD.top + plotH - h}
                  width={Math.max(1, bw - 2)}
                  height={h}
                  rx={b.uuids.length ? 1 : 0}
                  fill={active ? MAGENTA : BAND_HEX}
                  pointerEvents="none"
                />
                {active && (
                  <text
                    className="count"
                    x={PAD.left + (i + 0.5) * bw}
                    y={PAD.top + plotH - h - 3}
                    textAnchor="middle"
                  >
                    {b.uuids.length}
                  </text>
                )}
                <rect
                  className="bar-hit"
                  role="button"
                  tabIndex={0}
                  aria-label={`${p.binLabel(b)}: ${count(b.uuids.length)}. Show them as traces.`}
                  x={PAD.left + i * bw}
                  y={PAD.top}
                  width={bw}
                  height={plotH}
                  fill="transparent"
                  onPointerEnter={() => p.onHover(i)}
                  onPointerLeave={() => p.onHover(null)}
                  onFocus={() => p.onHover(i)}
                  onBlur={() => p.onHover(null)}
                  onClick={() => b.uuids.length && p.onSelect(i)}
                  onKeyDown={(e) => b.uuids.length && onKey(e, i)}
                />
              </g>
            );
          })}
        </svg>
      )}
      <p className="readout num" aria-live="polite">
        {hovered
          ? `${p.binLabel(hovered)}: ${count(hovered.uuids.length)}${hovered.uuids.length ? ' — click to show them as traces' : ''}`
          : ' '}
      </p>
    </figure>
  );
}
