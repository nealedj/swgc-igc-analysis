import type { Flight } from '../state/api.ts';
import type { ColourBy } from '../state/url.ts';

export const INK = '#182029';
export const INK_2 = '#555f69';
export const PAPER = '#f8f7f1';
/** Aeronautical information: the pinned flight, the proximity point. */
export const MAGENTA = '#b22578';
/** The airfield and interactive controls. */
export const BLUE = '#0065d2';

/**
 * Categorical group colours, in fixed order. Validated all-pairs together with MAGENTA on the
 * paper surface (overlapping lines: every pair can touch): worst CVD ΔE 9.2, normal-vision
 * ΔE 21.7. Orange and aqua fall below 3:1 against paper, so every use carries a text legend
 * and the flight list is the table view. Three is the all-pairs cap: more groups fold into
 * the last one rather than inventing hues.
 */
export const GROUP_HEX = ['#2a78d6', '#eb6834', '#1baf7a'] as const;

/**
 * Corridor percentile bands (sequential, one hue): the density ramp's blue at two opacities, the
 * wider p5–p95 band lighter, and the median in the ramp's darkest step.
 */
export const BAND_HEX = '#2a78d6';
export const BAND_OUTER_ALPHA = 0.22;
export const BAND_INNER_ALPHA = 0.5;
export const MEDIAN_HEX = '#0d366b';

export interface Group {
  label: string;
  hex: string;
}

export function groupsFor(colourBy: ColourBy): Group[] {
  const labels =
    colourBy === 'launch'
      ? ['Aerotow', 'Winch', 'Other launch']
      : colourBy === 'class'
        ? ['Glider', 'Motorglider', 'Tug']
        : ['All flights'];
  return labels.map((label, i) => ({ label, hex: GROUP_HEX[i]! }));
}

export function groupIndex(f: Flight, colourBy: ColourBy): number {
  if (colourBy === 'launch') {
    return f.launchMethod === 'aerotow' ? 0 : f.launchMethod === 'winch' ? 1 : 2;
  }
  if (colourBy === 'class') {
    return f.aircraft?.class === 'glider' ? 0 : f.aircraft?.class === 'motorglider' ? 1 : 2;
  }
  return 0;
}

export function hexToRgb(hex: string): [number, number, number] {
  const v = Number.parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** OKLCH → sRGB 0–255 (clamped). */
export function oklchToRgb(l: number, c: number, hDeg: number): [number, number, number] {
  const a = c * Math.cos((hDeg * Math.PI) / 180);
  const b = c * Math.sin((hDeg * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return lin.map((x) => {
    const v = Math.max(0, Math.min(1, x));
    return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  }) as [number, number, number];
}

const toHex = ([r, g, b]: readonly number[]): string =>
  `#${[r, g, b].map((v) => v!.toString(16).padStart(2, '0')).join('')}`;

/** The reference sequential blue, light → dark. */
const BLUE_RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];

/** Same lightness steps as the blue ramp, one hue each: the second and third group ramps. */
function oneHueRamp(hue: number): string[] {
  const steps: Array<[number, number]> = [
    [0.92, 0.04],
    [0.84, 0.08],
    [0.75, 0.12],
    [0.66, 0.14],
    [0.56, 0.13],
    [0.45, 0.11],
    [0.35, 0.09],
  ];
  return steps.map(([l, c]) => toHex(oklchToRgb(l, c, hue)));
}

const RAMPS = [BLUE_RAMP, oneHueRamp(45), oneHueRamp(165)];

/** Sequential (one hue, light → dark) ramp stops for a density group. */
export function rampStops(group: number): string[] {
  return RAMPS[Math.min(group, RAMPS.length - 1)]!;
}

/**
 * On aerial imagery a single trace starts almost clear and opacity rises with the square of the
 * ramp position, so only concentrated traffic hides the ground: a season covers every pixel of
 * the view, and a linear rise washed the whole image blue.
 */
export const IMAGERY_MIN_ALPHA = 0.08;
export const IMAGERY_ALPHA_CURVE = 2;

/**
 * 256-entry RGBA lookup for density: entry 0 is transparent (no traces), entries 1–255 run the
 * ramp with opacity rising from `minAlpha` (0.35 on the chart) as the ramp position raised to
 * `alphaCurve`, so a single trace is faint but visible over the map.
 */
export function rampLut(
  stops: readonly string[],
  minAlpha = 0.35,
  alphaCurve = 1,
): Uint8ClampedArray {
  const rgb = stops.map(hexToRgb);
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 1; i < 256; i++) {
    const t = (i - 1) / 254;
    const x = t * (rgb.length - 1);
    const k = Math.min(Math.floor(x), rgb.length - 2);
    const f = x - k;
    const a = rgb[k]!;
    const b = rgb[k + 1]!;
    lut[i * 4] = a[0] + (b[0] - a[0]) * f;
    lut[i * 4 + 1] = a[1] + (b[1] - a[1]) * f;
    lut[i * 4 + 2] = a[2] + (b[2] - a[2]) * f;
    lut[i * 4 + 3] = 255 * (minAlpha + (1 - minAlpha) * t ** alphaCurve);
  }
  return lut;
}
