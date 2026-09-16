import {
  EXAGGERATION_STEP,
  formatExaggeration,
  MAX_EXAGGERATION,
  MIN_EXAGGERATION,
} from '../scene/scene.ts';
import type { AxisPreset } from '../state/api.ts';
import type { Basemap, SceneDim } from '../state/url.ts';

const BASEMAPS: ReadonlyArray<readonly [Basemap, string, string]> = [
  ['chart', 'Chart', 'A faint chart, so traces and density stand out'],
  ['map', 'Map', 'OpenStreetMap in full colour: roads, buildings and names'],
  ['satellite', 'Satellite', 'Aerial imagery: fields, hedgerows, trees and buildings'],
];

export interface SceneControlsProps {
  /** What is on the map now. */
  scene: SceneDim;
  /** Whether 3D was asked for, even where the current mode cannot show it. */
  wants3d: boolean;
  /** False in corridor and gates, which are 2D analyses. */
  available: boolean;
  exaggeration: number;
  curtains: boolean;
  /** Why curtains are not drawn for every track, when they are not. */
  curtainNote: string | null;
  presets: readonly AxisPreset[];
  pickingViewpoint: boolean;
  basemap: Basemap;
  onBasemap: (basemap: Basemap) => void;
  onScene: (scene: SceneDim) => void;
  onExaggeration: (k: number) => void;
  onCurtains: (on: boolean) => void;
  onOverhead: () => void;
  onApproach: (preset: AxisPreset) => void;
  onToggleGroundView: () => void;
}

/** 2D/3D switch on the map, and in 3D the camera presets, exaggeration and curtains. */
export function SceneControls(p: SceneControlsProps) {
  const is3d = p.scene === '3d';
  return (
    <section className="scene-controls" aria-label="Map view">
      <div className="row">
        <div className="seg" role="group" aria-label="View">
          <button type="button" aria-pressed={!is3d} onClick={() => p.onScene('2d')}>
            2D
          </button>
          <button
            type="button"
            aria-pressed={is3d}
            disabled={!p.available}
            title={p.available ? 'Terrain, heights and curtains' : 'Corridor and gates are 2D'}
            onClick={() => p.onScene('3d')}
          >
            3D
          </button>
        </div>
        {is3d && (
          <label className="check">
            <input
              type="checkbox"
              checked={p.curtains}
              onChange={(e) => p.onCurtains(e.target.checked)}
            />
            Curtains
          </label>
        )}
      </div>
      <div className="seg" role="group" aria-label="Base map">
        {BASEMAPS.map(([value, label, title]) => (
          <button
            key={value}
            type="button"
            title={title}
            aria-pressed={p.basemap === value}
            onClick={() => p.onBasemap(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {!p.available && p.wants3d && (
        <p className="scene-note">
          Corridor and gates are 2D analyses; traces and density can be shown in 3D.
        </p>
      )}
      {is3d && (
        <>
          <div className="row" role="group" aria-label="Camera">
            <button type="button" className="btn" onClick={p.onOverhead}>
              Overhead
            </button>
            {p.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="btn"
                title={`Along the ${preset.label.toLowerCase()}, at circuit height`}
                onClick={() => p.onApproach(preset)}
              >
                Final {preset.designator}
              </button>
            ))}
            <button
              type="button"
              className="btn"
              aria-pressed={p.pickingViewpoint}
              title="Stand at a point on the ground and look towards the airfield"
              onClick={p.onToggleGroundView}
            >
              Ground view…
            </button>
          </div>
          <label className="exag">
            <span>Vertical exaggeration</span>
            <output className="num">{formatExaggeration(p.exaggeration)}</output>
            <input
              type="range"
              aria-label="Vertical exaggeration"
              min={MIN_EXAGGERATION}
              max={MAX_EXAGGERATION}
              step={EXAGGERATION_STEP}
              value={p.exaggeration}
              aria-valuetext={
                p.exaggeration === 1 ? 'None: true to scale' : `Heights ×${p.exaggeration}`
              }
              onChange={(e) => p.onExaggeration(Number(e.target.value))}
            />
          </label>
          {p.curtainNote && <p className="scene-note">{p.curtainNote}</p>}
        </>
      )}
    </section>
  );
}
