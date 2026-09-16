import { useCallback, useMemo, useState } from 'react';
import { alongTicks } from '../analysis/geometry.ts';
import { BAND_HEX, BAND_INNER_ALPHA, BAND_OUTER_ALPHA, MEDIAN_HEX } from '../map/colours.ts';
import type { CorridorBin, CorridorResponse, Meta } from '../state/api.ts';
import {
  formatDistance,
  formatHeight,
  fromMetres,
  type DisplayDatum,
  type Units,
} from '../state/format.ts';
import type { Loadable } from '../state/hooks.ts';
import { isPresetAxis, type Ui } from '../state/url.ts';
import { BandChart } from './BandChart.tsx';

export interface CorridorPanelProps {
  meta: Meta;
  ui: Ui;
  units: Units;
  /** The axis in use: `ui.axis`, or the busiest runway. */
  axis: string | null;
  result: Loadable<CorridorResponse>;
  hover: number | null;
  onHover: (index: number | null) => void;
  onUi: (patch: Partial<Ui>) => void;
  drawing: boolean;
  onToggleDraw: () => void;
}

const HALF_WIDTHS = [250, 500, 750, 1000, 1500];
const identity = (m: number): number => m;

/** "120 m left" / "35 m right": offsets are left or right of the direction of travel along the axis. */
export function sideLabel(m: number): string {
  if (Math.round(m) === 0) return '0 m';
  return `${formatDistance(Math.abs(m))} ${m > 0 ? 'left' : 'right'}`;
}

/** Mode B (BRIEF §8): the lateral envelope on the map, and the same percentiles of height here. */
export function CorridorPanel(p: CorridorPanelProps) {
  const [datum, setDatum] = useState<DisplayDatum>('aal');
  const presets = p.meta.runways?.presets ?? [];
  const c = p.result.data;
  const onRunway = !!c?.axis.id;
  const ref = c?.axis.referenceAlongM ?? 0;
  const units = p.units;

  const distance = useCallback(
    (alongM: number): string => {
      if (!onRunway) return `${formatDistance(alongM)} from A`;
      const d = ref - alongM;
      return d >= 0
        ? `${formatDistance(d)} before the runway centre`
        : `${formatDistance(-d)} past the runway centre`;
    },
    [onRunway, ref],
  );
  const ticks = useMemo(
    () => (c ? alongTicks(c.axis.lengthM, onRunway ? ref : 0) : []),
    [c, onRunway, ref],
  );
  const tickLabel = useCallback(
    (along: number): string => {
      const km = (onRunway ? ref - along : along) / 1000;
      return Number.isInteger(km) ? String(km) : km.toFixed(1);
    },
    [onRunway, ref],
  );
  const toHeight = useCallback((m: number): number => fromMetres(m, units), [units]);
  const lateral = useMemo(
    () => c?.bins.map((b) => ({ alongM: b.alongM, band: b.crossM, n: b.n })) ?? [],
    [c],
  );
  const heights = useMemo(
    () =>
      c?.bins.map((b) => ({
        alongM: b.alongM,
        band: datum === 'aal' ? b.altAglFieldM : b.altAmslM,
        n: b.n,
      })) ?? [],
    [c, datum],
  );
  const hovered = c && p.hover !== null ? c.bins[p.hover] : undefined;
  const endBelowM = p.meta.definitions.corridor?.approachEndBelowM ?? 60;
  const xLabel = onRunway ? 'km before the runway centre' : 'km from A';

  return (
    <section className="analysis" aria-label="Corridor">
      <header className="analysis-head">
        <h2>Corridor</h2>
      </header>
      <div className="analysis-controls">
        <label className="field-row">
          <span className="help">Axis</span>
          <select
            value={p.axis ?? ''}
            onChange={(e) => p.onUi({ axis: e.target.value || null })}
            aria-label="Corridor axis"
          >
            {presets.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} ({Math.round(r.usage * 100)}% of ground rolls)
              </option>
            ))}
            {p.axis && !isPresetAxis(p.axis) && <option value={p.axis}>Drawn line</option>}
            {!p.axis && <option value="">No runway measured yet</option>}
          </select>
        </label>
        <div className="chips" style={{ padding: 0 }}>
          <button type="button" className="btn" aria-pressed={p.drawing} onClick={p.onToggleDraw}>
            {p.drawing ? 'Click A, then B…' : 'Draw a line on the map'}
          </button>
        </div>
        <div className="pair">
          <label className="field-row">
            <span className="help">Half-width</span>
            <select
              value={p.ui.halfWidthM}
              onChange={(e) => p.onUi({ halfWidthM: Number(e.target.value) })}
            >
              {[...new Set([...HALF_WIDTHS, p.ui.halfWidthM])]
                .sort((a, b) => a - b)
                .map((w) => (
                  <option key={w} value={w}>
                    {formatDistance(w)} each side
                  </option>
                ))}
            </select>
          </label>
          <label className="field-row">
            <span className="help">Each flight counts once</span>
            <select
              value={p.ui.pass}
              onChange={(e) => p.onUi({ pass: e.target.value as Ui['pass'] })}
            >
              <option value="last">Its last pass</option>
              <option value="first">Its first pass</option>
            </select>
          </label>
        </div>
        {isPresetAxis(p.axis) && (
          <label className="check">
            <input
              type="checkbox"
              checked={p.ui.landing}
              onChange={(e) => p.onUi({ landing: e.target.checked })}
            />
            Only passes that end in a landing (below {formatHeight(endBelowM, 'aal', units)})
          </label>
        )}
        <p className="status" role="status">
          {p.result.error ? (
            <span className="error">{p.result.error.message}</span>
          ) : c ? (
            <>
              <strong className="num">
                {c.flights.contributing.toLocaleString('en-GB')} of{' '}
                {c.flights.matched.toLocaleString('en-GB')}
              </strong>{' '}
              flights fly this {onRunway ? 'approach' : 'line'}
              {c.flights.excludedUncalibrated > 0 &&
                ` · ${c.flights.excludedUncalibrated.toLocaleString('en-GB')} uncalibrated not included`}
              {c.flights.noTrace > 0 &&
                ` · ${c.flights.noTrace.toLocaleString('en-GB')} without a trace`}
              {p.result.loading && ' · updating…'}
            </>
          ) : p.axis ? (
            'Computing the corridor…'
          ) : (
            'Draw a line on the map to analyse traffic along it.'
          )}
        </p>
        <div className="key" aria-label="Chart key">
          <span>
            <span
              className="fill"
              style={{ background: BAND_HEX, opacity: BAND_OUTER_ALPHA }}
              aria-hidden="true"
            />
            Middle 90% of flights
          </span>
          <span>
            <span
              className="fill"
              style={{ background: BAND_HEX, opacity: BAND_INNER_ALPHA }}
              aria-hidden="true"
            />
            Middle 50%
          </span>
          <span>
            <span className="line" style={{ background: MEDIAN_HEX }} aria-hidden="true" />
            Median
          </span>
        </div>
      </div>

      {c && (
        <>
          <BandChart
            title="Lateral offset from the axis"
            unit="m"
            bins={lateral}
            binM={c.binM}
            lengthM={c.axis.lengthM}
            toDisplay={identity}
            xTicks={ticks}
            xTickLabel={tickLabel}
            xLabel={xLabel}
            topLabel="left"
            bottomLabel="right"
            includeZero
            hover={p.hover}
            onHover={p.onHover}
          />
          <div className="chart-datum">
            <span className="seg" role="group" aria-label="Height datum">
              <button type="button" aria-pressed={datum === 'aal'} onClick={() => setDatum('aal')}>
                aal
              </button>
              <button
                type="button"
                aria-pressed={datum === 'amsl'}
                onClick={() => setDatum('amsl')}
              >
                amsl
              </button>
            </span>
          </div>
          <BandChart
            title="Height"
            unit={`${units} ${datum}`}
            bins={heights}
            binM={c.binM}
            lengthM={c.axis.lengthM}
            toDisplay={toHeight}
            xTicks={ticks}
            xTickLabel={tickLabel}
            xLabel={xLabel}
            includeZero={datum === 'aal'}
            hover={p.hover}
            onHover={p.onHover}
          />
          <p className="readout" aria-live="polite">
            {readout(hovered, distance, units, datum, c.minBinCount)}
          </p>
          <p className="help" style={{ padding: '0 12px' }}>
            Bins are {formatDistance(c.binM)} long; a band needs at least {c.minBinCount} flights in
            a bin. Offsets are left or right of the direction of travel from A to B.
          </p>
          <details className="bins-table-wrap">
            <summary className="label">Table</summary>
            <BinsTable bins={c.bins} distance={distance} units={units} datum={datum} />
          </details>
        </>
      )}
    </section>
  );
}

function readout(
  bin: CorridorBin | undefined,
  distance: (alongM: number) => string,
  units: Units,
  datum: DisplayDatum,
  minCount: number,
): string {
  if (!bin) return 'Point at a chart or at the ribbon on the map for the numbers at that distance.';
  const flights = `${bin.n.toLocaleString('en-GB')} flight${bin.n === 1 ? '' : 's'}`;
  if (!bin.crossM) {
    return `${distance(bin.alongM)} · ${flights}: too few for percentiles (${minCount} needed).`;
  }
  const h = datum === 'aal' ? bin.altAglFieldM : bin.altAmslM;
  const height = h
    ? ` · height median ${formatHeight(h.p50, datum, units)}, middle 90% ${formatHeight(h.p5, datum, units)} to ${formatHeight(h.p95, datum, units)}`
    : '';
  return `${distance(bin.alongM)} · ${flights} · lateral median ${sideLabel(bin.crossM.p50)}, middle 90% ${sideLabel(bin.crossM.p5)} to ${sideLabel(bin.crossM.p95)}${height}`;
}

function BinsTable(props: {
  bins: readonly CorridorBin[];
  distance: (alongM: number) => string;
  units: Units;
  datum: DisplayDatum;
}) {
  const h = (m: number | undefined): string =>
    m === undefined ? '—' : formatHeight(m, props.datum, props.units);
  return (
    <table className="bins-table">
      <thead>
        <tr>
          <th scope="col">Distance</th>
          <th scope="col">Flights</th>
          <th scope="col">Lateral median</th>
          <th scope="col">Lateral 5–95%</th>
          <th scope="col">Height median</th>
          <th scope="col">Height 5–95%</th>
        </tr>
      </thead>
      <tbody>
        {props.bins
          .filter((b) => b.n > 0)
          .map((b) => {
            const hp = props.datum === 'aal' ? b.altAglFieldM : b.altAmslM;
            return (
              <tr key={b.alongM}>
                <th scope="row">{props.distance(b.alongM)}</th>
                <td>{b.n}</td>
                <td>{b.crossM ? sideLabel(b.crossM.p50) : '—'}</td>
                <td>{b.crossM ? `${sideLabel(b.crossM.p5)} – ${sideLabel(b.crossM.p95)}` : '—'}</td>
                <td>{h(hp?.p50)}</td>
                <td>{hp ? `${h(hp.p5)} – ${h(hp.p95)}` : '—'}</td>
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}
