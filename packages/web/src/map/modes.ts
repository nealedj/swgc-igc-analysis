/** Individual traces are chosen automatically at or below this many flights (BRIEF §8, Mode D). */
export const TRACES_MAX = 30;
/** Density is chosen automatically above this many flights (Mode A). */
export const DENSITY_ABOVE = 50;

/** What automatic selection chooses between. */
export type AutoMode = 'density' | 'traces';
/** What is on the map: the automatic modes, or an analysis mode chosen by hand. */
export type ShownMode = AutoMode | 'corridor' | 'gates';

/**
 * Automatic mode for a result set. Between the thresholds the previous automatic choice
 * stands, so nudging a filter back and forth around one number does not flip the display.
 */
export function chooseMode(count: number, previous: AutoMode): AutoMode {
  if (count <= TRACES_MAX) return 'traces';
  if (count > DENSITY_ABOVE) return 'density';
  return previous;
}

/** Per-line alpha for additive density: overlapping paths accumulate into the modal path. */
export function additiveAlpha(count: number): number {
  return Math.min(0.5, Math.max(0.02, 3 / Math.max(count, 1)));
}

const plural = (n: number): string => `${n.toLocaleString('en-GB')} flight${n === 1 ? '' : 's'}`;

/**
 * The mode bar always says what is shown and why. In 3D, density is a sample of `sampled`
 * representative tracks, and says so.
 */
export function modeExplanation(
  shown: ShownMode,
  count: number,
  automatic: boolean,
  scene: { sampled: number | null; unusual?: number } | null = null,
): string {
  const what = scene
    ? shown === 'density'
      ? `Showing ${scene.sampled === null ? 'representative tracks' : `${scene.sampled} representative track${scene.sampled === 1 ? '' : 's'}`} in 3D`
      : 'Showing individual traces in 3D'
    : {
        density: 'Showing density',
        traces: 'Showing individual traces',
        corridor: 'Showing the corridor',
        gates: 'Showing gates',
      }[shown];
  const why = automatic ? `${plural(count)} match` : `${plural(count)} match, chosen manually`;
  const left = scene?.unusual ? ` (${plural(scene.unusual)} with unusual tracks left out)` : '';
  return `${what} — ${why}${left}`;
}

/** Whether asking for individual traces needs a warning first. */
export function tracesNeedWarning(count: number): boolean {
  return count > TRACES_MAX;
}
