import { useState } from 'react';
import { groupsFor } from '../map/colours.ts';
import { modeExplanation, tracesNeedWarning, type ShownMode } from '../map/modes.ts';
import type { ColourBy, DensityKind, Mode } from '../state/url.ts';

export interface ModeBarProps {
  count: number;
  shown: ShownMode;
  mode: Mode;
  density: DensityKind;
  colour: ColourBy;
  loading: boolean;
  onMode: (mode: Mode) => void;
  onDensity: (density: DensityKind) => void;
  onColour: (colour: ColourBy) => void;
  /** Set in 3D, where density is a sample of representative tracks. */
  scene?: { sampled: number | null } | null;
}

/** What is on the map and why, with a manual override that warns before an unreadable mat. */
export function ModeBar(p: ModeBarProps) {
  const [pendingTraces, setPendingTraces] = useState(false);
  const chooseTraces = (): void => {
    if (tracesNeedWarning(p.count)) setPendingTraces(true);
    else p.onMode('traces');
  };
  const analysis = p.shown === 'corridor' || p.shown === 'gates';
  const groups = p.shown === 'corridor' ? [] : groupsFor(p.colour);

  return (
    <section className="modebar" aria-label="Display mode">
      <div className="why" role="status" aria-live="polite">
        {p.loading
          ? 'Loading flights…'
          : modeExplanation(p.shown, p.count, p.mode === 'auto' || analysis, p.scene ?? null)}
      </div>
      <div className="row">
        <div className="seg" role="group" aria-label="Mode">
          <button type="button" aria-pressed={p.mode === 'auto'} onClick={() => p.onMode('auto')}>
            Auto
          </button>
          <button
            type="button"
            aria-pressed={p.mode === 'density'}
            onClick={() => p.onMode('density')}
          >
            Density
          </button>
          <button type="button" aria-pressed={p.mode === 'traces'} onClick={chooseTraces}>
            Traces
          </button>
          <button
            type="button"
            aria-pressed={p.mode === 'corridor'}
            onClick={() => p.onMode('corridor')}
          >
            Corridor
          </button>
          <button type="button" aria-pressed={p.mode === 'gates'} onClick={() => p.onMode('gates')}>
            Gates
          </button>
        </div>
        {p.shown === 'density' && !p.scene && (
          <label className="check">
            <span className="visually-hidden">Density rendering</span>
            <select
              value={p.density}
              onChange={(e) => p.onDensity(e.target.value as DensityKind)}
              aria-label="Density rendering"
            >
              <option value="accumulate">Accumulated</option>
              <option value="additive">Blended lines</option>
            </select>
          </label>
        )}
        {p.shown !== 'corridor' && (
          <select
            value={p.colour}
            onChange={(e) => p.onColour(e.target.value as ColourBy)}
            aria-label="Colour by"
          >
            <option value="launch">Colour: launch</option>
            <option value="class">Colour: class</option>
            <option value="none">Colour: none</option>
          </select>
        )}
      </div>
      {pendingTraces && (
        <div className="warning" role="alert">
          <span>
            {p.count.toLocaleString('en-GB')} overlapping traces will be an unreadable mat. Filter
            to 30 or fewer, or keep density.
          </span>
          <div className="row">
            <button type="button" className="btn" onClick={() => setPendingTraces(false)}>
              Keep density
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setPendingTraces(false);
                p.onMode('traces');
              }}
            >
              Show traces anyway
            </button>
          </div>
        </div>
      )}
      {!pendingTraces && p.mode === 'traces' && tracesNeedWarning(p.count) && (
        <div className="warning">
          <span>
            {p.count.toLocaleString('en-GB')} traces overlap; density shows the spread more clearly.
          </span>
          <div className="row">
            <button type="button" className="btn" onClick={() => p.onMode('auto')}>
              Back to automatic
            </button>
          </div>
        </div>
      )}
      <div className="row" aria-label="Colour key">
        {groups.map((g) => (
          <span key={g.label} className="muted">
            <span className="swatch" style={{ background: g.hex, height: 3 }} aria-hidden="true" />
            {g.label}
          </span>
        ))}
      </div>
    </section>
  );
}
