import { useMemo } from 'react';
import {
  axisFrame,
  crossingBearings,
  formatBearing,
  histogram,
  type HistogramBin,
} from '../analysis/geometry.ts';
import type { GateResponse } from '../state/api.ts';
import { formatDistance, formatHeight, type Units } from '../state/format.ts';
import type { Loadable } from '../state/hooks.ts';
import { MAX_GATES, segmentParam, type Gate, type Ui } from '../state/url.ts';
import { Histogram } from './Histogram.tsx';

export type GateMeasure = 'offset' | 'height';

/** A hovered histogram bar, and the flights in it (highlighted on the map). */
export interface GateHover {
  gate: number;
  kind: GateMeasure;
  index: number;
  uuids: ReadonlySet<string>;
}

export interface GatesPanelProps {
  ui: Ui;
  units: Units;
  results: ReadonlyArray<Loadable<GateResponse>>;
  drawing: boolean;
  onToggleDraw: () => void;
  onUi: (patch: Partial<Ui>) => void;
  hover: GateHover | null;
  onHover: (hover: GateHover | null) => void;
  onSelect: (gate: number, kind: GateMeasure, bin: HistogramBin) => void;
}

/** Mode C (BRIEF §8): where and how high traffic crosses each gate; a bar selects its flights. */
export function GatesPanel(p: GatesPanelProps) {
  const { gates } = p.ui;
  return (
    <section className="analysis" aria-label="Gates">
      <header className="analysis-head">
        <h2>Gates</h2>
      </header>
      <div className="analysis-controls">
        <p className="help" style={{ margin: 0 }}>
          Draw a line across the traffic. Each gate shows where flights cross it and how high;
          choose a bar to see those flights as traces.
        </p>
        <div className="chips" style={{ padding: 0 }}>
          <button
            type="button"
            className="btn"
            aria-pressed={p.drawing}
            disabled={!p.drawing && gates.length >= MAX_GATES}
            onClick={p.onToggleDraw}
          >
            {p.drawing ? 'Click A, then B…' : gates.length ? 'Add another gate' : 'Draw a gate'}
          </button>
        </div>
        <label className="field-row">
          <span className="help">A flight that crosses more than once counts at its</span>
          <select
            value={p.ui.pass}
            onChange={(e) => p.onUi({ pass: e.target.value as Ui['pass'] })}
          >
            <option value="last">Last crossing</option>
            <option value="first">First crossing</option>
          </select>
        </label>
      </div>
      {gates.map((g, i) => (
        <GateCard
          key={`${i}:${segmentParam(g)}`}
          index={i}
          gate={g}
          result={p.results[i]}
          units={p.units}
          hover={p.hover?.gate === i ? p.hover : null}
          onHover={p.onHover}
          onSelect={p.onSelect}
          onChange={(next) => p.onUi({ gates: gates.map((x, j) => (j === i ? next : x)) })}
          onRemove={() => {
            p.onHover(null);
            p.onUi({ gates: gates.filter((_, j) => j !== i) });
          }}
        />
      ))}
    </section>
  );
}

const signed = (v: number): string =>
  v === 0 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v).toLocaleString('en-GB')}`;

function GateCard(props: {
  index: number;
  gate: Gate;
  result: Loadable<GateResponse> | undefined;
  units: Units;
  hover: GateHover | null;
  onHover: (h: GateHover | null) => void;
  onSelect: (gate: number, kind: GateMeasure, bin: HistogramBin) => void;
  onChange: (gate: Gate) => void;
  onRemove: () => void;
}) {
  const { index, gate, units } = props;
  const frame = useMemo(() => axisFrame(gate), [gate]);
  const bearings = crossingBearings(frame.bearingDeg);
  const data = props.result?.data ?? null;
  const offsetBins = useMemo(
    () =>
      data
        ? histogram(
            data.crossings.map((c) => ({ uuid: c.uuid, valueM: c.offsetM })),
            'm',
            { minStep: 10 },
          )
        : [],
    [data],
  );
  const heightBins = useMemo(
    () =>
      data
        ? histogram(
            data.crossings.map((c) => ({ uuid: c.uuid, valueM: c.altAglFieldM })),
            units,
            { targetBins: 10 },
          )
        : [],
    [data, units],
  );
  const hoverOf = (kind: GateMeasure, bins: readonly HistogramBin[]) => ({
    hovered: props.hover?.kind === kind ? props.hover.index : null,
    onHover: (i: number | null) =>
      props.onHover(
        i === null || !bins[i]
          ? null
          : { gate: index, kind, index: i, uuids: new Set(bins[i]!.uuids) },
      ),
    onSelect: (i: number) => bins[i] && props.onSelect(index, kind, bins[i]!),
  });
  const f = data?.flights;
  const title = `Gate ${index + 1}`;

  return (
    <article className="gate-card" aria-label={title}>
      <div className="gate-head">
        <h3>{title}</h3>
        <span className="muted num">
          A→B {formatBearing(frame.bearingDeg)}, {formatDistance(frame.lengthM)}
        </span>
        <span className="spacer" />
        <button type="button" className="btn link" onClick={props.onRemove}>
          Remove
        </button>
      </div>
      <div className="analysis-controls" style={{ borderBottom: 0, paddingBottom: 0 }}>
        <label className="field-row">
          <span className="help">Crossing direction</span>
          <select
            value={gate.direction}
            onChange={(e) =>
              props.onChange({ ...gate, direction: e.target.value as Gate['direction'] })
            }
          >
            <option value="any">Either way</option>
            <option value="ltr">Heading {formatBearing(bearings.ltr)}</option>
            <option value="rtl">Heading {formatBearing(bearings.rtl)}</option>
          </select>
        </label>
        <p className="status" role="status">
          {props.result?.error ? (
            <span className="error">{props.result.error.message}</span>
          ) : f && data ? (
            <>
              <strong className="num">
                {f.crossing.toLocaleString('en-GB')} of {f.matched.toLocaleString('en-GB')}
              </strong>{' '}
              flights cross
              {f.excludedUncalibrated > 0 &&
                ` · ${f.excludedUncalibrated.toLocaleString('en-GB')} uncalibrated not included`}
              {data.summary.offsetM && data.summary.altAglFieldM && (
                <>
                  <br />
                  Median {signed(Math.round(data.summary.offsetM.p50))} m from the centre at{' '}
                  {formatHeight(data.summary.altAglFieldM.p50, 'aal', units)}
                </>
              )}
              {props.result?.loading && ' · updating…'}
            </>
          ) : (
            'Loading crossings…'
          )}
        </p>
      </div>
      {data && (
        <>
          <Histogram
            title="Where they cross (m from the centre, + towards B)"
            bins={offsetBins}
            binLabel={(b) =>
              b.lo === null
                ? `under ${signed(b.hi!)} m from the centre`
                : b.hi === null
                  ? `${signed(b.lo)} m or more from the centre`
                  : `${signed(b.lo)} to ${signed(b.hi)} m from the centre`
            }
            tickLabel={signed}
            {...hoverOf('offset', offsetBins)}
          />
          <Histogram
            title={`How high they cross (${units} aal)`}
            bins={heightBins}
            binLabel={(b) =>
              b.lo === null
                ? `below ${b.hi!.toLocaleString('en-GB')} ${units} aal`
                : b.hi === null
                  ? `${b.lo.toLocaleString('en-GB')} ${units} aal or higher`
                  : `${b.lo.toLocaleString('en-GB')} to ${b.hi.toLocaleString('en-GB')} ${units} aal`
            }
            tickLabel={(v) => v.toLocaleString('en-GB')}
            {...hoverOf('height', heightBins)}
          />
        </>
      )}
    </article>
  );
}
