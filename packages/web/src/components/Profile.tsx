import { useId, useMemo, useState, type PointerEvent } from 'react';
import type { DecodedTrace } from '@swgc/core';
import {
  fromMetres,
  formatHeight,
  formatLocalTime,
  type DisplayDatum,
  type Units,
} from '../state/format.ts';

export interface ProfileProps {
  trace: DecodedTrace | null;
  calibrated: boolean;
  units: Units;
  loading: boolean;
}

const W = 356;
const H = 190;
const PAD = { left: 48, right: 10, top: 10, bottom: 26 };
const LINE = '#2a78d6';
const GRID = '#e1e0d9';
const AXIS = '#555f69';

function niceStep(range: number, target: number): number {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
}

/** Vertical profile of one flight: height against local time, one datum at a time. */
export function Profile({ trace, calibrated, units, loading }: ProfileProps) {
  const [datum, setDatum] = useState<DisplayDatum>(calibrated ? 'aal' : 'amsl');
  const [hover, setHover] = useState<number | null>(null);
  const titleId = useId();
  const effectiveDatum: DisplayDatum = calibrated ? datum : 'amsl';

  const chart = useMemo(() => {
    if (!trace || trace.fixCount < 2) return null;
    const heights = effectiveDatum === 'aal' ? trace.altAglFieldM : trace.altAmslM;
    const t0 = trace.tEpochS[0]!;
    const t1 = trace.tEpochS[trace.fixCount - 1]!;
    let lo = 0;
    let hi = -Infinity;
    for (let i = 0; i < trace.fixCount; i++) {
      const v = heights[i]!;
      if (Number.isNaN(v)) continue;
      const u = fromMetres(v, units);
      if (u < lo) lo = u;
      if (u > hi) hi = u;
    }
    if (!Number.isFinite(hi)) return null;
    const yStep = niceStep(hi - lo || 1, 4);
    // Start at 0 unless the trace genuinely goes below the datum (GNSS noise on the ground does not count).
    const yMin = lo >= -0.1 * yStep ? Math.min(0, lo) : Math.floor(lo / yStep) * yStep;
    const yMax = Math.ceil(hi / yStep) * yStep || yStep;
    const x = (t: number): number =>
      PAD.left + ((t - t0) / (t1 - t0 || 1)) * (W - PAD.left - PAD.right);
    const y = (u: number): number =>
      H - PAD.bottom - ((u - yMin) / (yMax - yMin)) * (H - PAD.top - PAD.bottom);

    let d = '';
    let pen = false;
    for (let i = 0; i < trace.fixCount; i++) {
      const v = heights[i]!;
      if (Number.isNaN(v)) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(trace.tEpochS[i]!).toFixed(1)} ${y(fromMetres(v, units)).toFixed(1)}`;
      pen = true;
    }
    const yTicks: number[] = [];
    for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax + 1e-9; v += yStep) yTicks.push(v + 0); // + 0 turns -0 into 0
    const minutes = (t1 - t0) / 60;
    const stepMin =
      minutes <= 20 ? 5 : minutes <= 45 ? 10 : minutes <= 90 ? 15 : minutes <= 180 ? 30 : 60;
    const xTicks: number[] = [];
    for (let t = Math.ceil(t0 / (stepMin * 60)) * stepMin * 60; t <= t1; t += stepMin * 60)
      xTicks.push(t);
    return { d, x, y, yTicks, xTicks, heights, t0, t1 };
  }, [trace, effectiveDatum, units]);

  const onMove = (e: PointerEvent<SVGRectElement>): void => {
    if (!trace || !chart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * (W - PAD.left - PAD.right);
    const t = chart.t0 + (px / (W - PAD.left - PAD.right)) * (chart.t1 - chart.t0);
    let lo = 0;
    let hi = trace.fixCount - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (trace.tEpochS[mid]! < t) lo = mid;
      else hi = mid;
    }
    setHover(Math.abs(trace.tEpochS[lo]! - t) < Math.abs(trace.tEpochS[hi]! - t) ? lo : hi);
  };

  const unitDatum = `${units} ${effectiveDatum}`;
  return (
    <figure className="profile" aria-labelledby={titleId}>
      <figcaption>
        <span id={titleId} className="label">
          Height profile ({unitDatum})
        </span>
        {calibrated && (
          <span
            className="seg"
            role="group"
            aria-label="Height datum"
            style={{ marginLeft: 'auto' }}
          >
            <button type="button" aria-pressed={datum === 'aal'} onClick={() => setDatum('aal')}>
              aal
            </button>
            <button type="button" aria-pressed={datum === 'amsl'} onClick={() => setDatum('amsl')}>
              amsl
            </button>
          </span>
        )}
      </figcaption>
      {!calibrated && trace && (
        <p className="note">
          Uncalibrated: no ground datum was measured on the airfield, so there is no height above
          airfield level for this flight. Heights shown are above mean sea level.
        </p>
      )}
      {loading && !chart && <p className="muted">Loading trace…</p>}
      {!loading && !chart && <p className="muted">No trace recorded for this flight.</p>}
      {chart && trace && (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Height in ${unitDatum} against local time`}
        >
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
            {chart.xTicks.map((t) => (
              <text key={t} x={chart.x(t)} y={H - 8} textAnchor="middle">
                {formatLocalTime(t)}
              </text>
            ))}
          </g>
          <path d={chart.d} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" />
          {hover !== null && !Number.isNaN(chart.heights[hover]!) && (
            <g>
              <line
                x1={chart.x(trace.tEpochS[hover]!)}
                x2={chart.x(trace.tEpochS[hover]!)}
                y1={PAD.top}
                y2={H - PAD.bottom}
                stroke={AXIS}
                strokeWidth={1}
              />
              <circle
                cx={chart.x(trace.tEpochS[hover]!)}
                cy={chart.y(fromMetres(chart.heights[hover]!, units))}
                r={4}
                fill={LINE}
                stroke="#f8f7f1"
                strokeWidth={2}
              />
            </g>
          )}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={W - PAD.left - PAD.right}
            height={H - PAD.top - PAD.bottom}
            fill="transparent"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          />
        </svg>
      )}
      {chart && trace && (
        <p
          className="num muted"
          aria-live="polite"
          style={{ margin: '4px 0 0', minHeight: '1.35em' }}
        >
          {hover !== null
            ? `${formatLocalTime(trace.tEpochS[hover]!)} · ${formatHeight(trace.altAglFieldM[hover], 'aal', units)} · ${formatHeight(trace.altAmslM[hover], 'amsl', units)}`
            : 'Point at the chart for time and height.'}
        </p>
      )}
    </figure>
  );
}
