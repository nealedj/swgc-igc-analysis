import { useId, useMemo, type PointerEvent } from 'react';
import { niceStep, runs } from '../analysis/geometry.ts';
import { BAND_HEX, BAND_INNER_ALPHA, BAND_OUTER_ALPHA, MEDIAN_HEX } from '../map/colours.ts';
import type { Percentiles } from '../state/api.ts';

export interface BandBin {
  alongM: number;
  band: Percentiles | null;
  n: number;
}

export interface BandChartProps {
  title: string;
  /** Value axis units as shown, e.g. "m" or "ft aal". */
  unit: string;
  bins: readonly BandBin[];
  binM: number;
  lengthM: number;
  /** Metres → display units. */
  toDisplay: (m: number) => number;
  /** Tick positions, metres along the axis. */
  xTicks: readonly number[];
  xTickLabel: (alongM: number) => string;
  xLabel: string;
  /** Words for the top and bottom of the value axis, e.g. "left" and "right". */
  topLabel?: string;
  bottomLabel?: string;
  includeZero?: boolean;
  hover: number | null;
  onHover: (index: number | null) => void;
}

const W = 356;
const H = 172;
const PAD = { left: 46, right: 10, top: 12, bottom: 32 };
const GRID = '#e1e0d9';
const AXIS = '#555f69';

function rgba(hex: string, alpha: number): string {
  const v = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${alpha})`;
}

/**
 * Percentile bands against distance along an axis: p5–p95 light, p25–p75 dark, median line. Bins
 * without percentiles (too few flights) break the bands rather than being drawn from two values.
 */
export function BandChart(p: BandChartProps) {
  const titleId = useId();
  const { bins, binM, lengthM, toDisplay, includeZero } = p;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const chart = useMemo(() => {
    let lo = includeZero ? 0 : Infinity;
    let hi = includeZero ? 0 : -Infinity;
    for (const b of bins) {
      if (!b.band) continue;
      lo = Math.min(lo, toDisplay(b.band.p5));
      hi = Math.max(hi, toDisplay(b.band.p95));
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !bins.some((b) => b.band)) return null;
    const step = niceStep(hi - lo || 1, 4);
    const yMin = Math.floor(lo / step) * step;
    let yMax = Math.ceil(hi / step) * step;
    if (yMax <= yMin) yMax = yMin + step;
    const x = (along: number): number =>
      PAD.left + (Math.min(Math.max(along, 0), lengthM) / lengthM) * plotW;
    const y = (v: number): number => PAD.top + (1 - (v - yMin) / (yMax - yMin)) * plotH;
    const pt = (along: number, m: number): string =>
      `${x(along).toFixed(1)} ${y(toDisplay(m)).toFixed(1)}`;

    let outer = '';
    let inner = '';
    let median = '';
    for (const run of runs(bins, (b) => b.band !== null)) {
      const first = run[0]!;
      const last = run[run.length - 1]!;
      const st: Array<[number, Percentiles]> = [
        [first.alongM - binM / 2, first.band!],
        ...run.map((b): [number, Percentiles] => [b.alongM, b.band!]),
        [last.alongM + binM / 2, last.band!],
      ];
      const area = (loK: keyof Percentiles, hiK: keyof Percentiles): string =>
        `M${st.map(([s, v]) => pt(s, v[hiK])).join('L')}L${[...st]
          .reverse()
          .map(([s, v]) => pt(s, v[loK]))
          .join('L')}Z`;
      outer += area('p5', 'p95');
      inner += area('p25', 'p75');
      median += `M${st.map(([s, v]) => pt(s, v.p50)).join('L')}`;
    }
    const yTicks: number[] = [];
    for (let v = yMin; v <= yMax + 1e-9; v += step) yTicks.push(Number(v.toFixed(6)) + 0);
    return { x, y, outer, inner, median, yTicks };
  }, [bins, binM, lengthM, toDisplay, includeZero, plotW, plotH]);

  const onMove = (e: PointerEvent<SVGRectElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const along = ((e.clientX - rect.left) / rect.width) * lengthM;
    p.onHover(Math.min(bins.length - 1, Math.max(0, Math.floor(along / binM))));
  };
  const hovered = p.hover !== null ? bins[p.hover] : undefined;

  return (
    <figure className="chart" aria-labelledby={titleId}>
      <figcaption>
        <span id={titleId} className="label">
          {p.title} ({p.unit})
        </span>
      </figcaption>
      {!chart ? (
        <p className="muted">No bins with enough flights for percentiles.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${p.title} in ${p.unit}`}>
          <g className="axis">
            {chart.yTicks.map((v) => (
              <g key={v}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={chart.y(v)}
                  y2={chart.y(v)}
                  stroke={v === 0 ? AXIS : GRID}
                  strokeWidth={1}
                />
                <text x={PAD.left - 6} y={chart.y(v) + 4} textAnchor="end">
                  {v.toLocaleString('en-GB')}
                </text>
              </g>
            ))}
            {p.xTicks.map((along) => (
              <text key={along} x={chart.x(along)} y={H - 18} textAnchor="middle">
                {p.xTickLabel(along)}
              </text>
            ))}
            <text x={PAD.left + plotW / 2} y={H - 4} textAnchor="middle">
              {p.xLabel}
            </text>
            {p.topLabel && (
              <text x={PAD.left + 4} y={PAD.top + 10}>
                {p.topLabel}
              </text>
            )}
            {p.bottomLabel && (
              <text x={PAD.left + 4} y={PAD.top + plotH - 4}>
                {p.bottomLabel}
              </text>
            )}
          </g>
          <path d={chart.outer} fill={rgba(BAND_HEX, BAND_OUTER_ALPHA)} />
          <path d={chart.inner} fill={rgba(BAND_HEX, BAND_INNER_ALPHA)} />
          <path
            d={chart.median}
            fill="none"
            stroke={MEDIAN_HEX}
            strokeWidth={2}
            strokeLinejoin="round"
          />
          {hovered && (
            <g>
              <line
                x1={chart.x(hovered.alongM)}
                x2={chart.x(hovered.alongM)}
                y1={PAD.top}
                y2={PAD.top + plotH}
                stroke={AXIS}
                strokeWidth={1}
              />
              {hovered.band && (
                <circle
                  cx={chart.x(hovered.alongM)}
                  cy={chart.y(toDisplay(hovered.band.p50))}
                  r={4}
                  fill={MEDIAN_HEX}
                  stroke="#f8f7f1"
                  strokeWidth={2}
                />
              )}
            </g>
          )}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={plotW}
            height={plotH}
            fill="transparent"
            onPointerMove={onMove}
            onPointerLeave={() => p.onHover(null)}
          />
        </svg>
      )}
    </figure>
  );
}
