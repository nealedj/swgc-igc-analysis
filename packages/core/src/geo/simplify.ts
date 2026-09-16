/** Douglas–Peucker tolerances in metres for derived levels of detail L0–L3. */
export const LOD_TOLERANCES_M = [5, 20, 80, 300] as const;

/**
 * Douglas–Peucker simplification in metres. Pass ENU east/north and, optionally, a height
 * channel so vertical detail (an approach profile) is preserved too.
 *
 * Iterative with an explicit stack: no recursion-depth limit on long traces.
 * Returns the kept indices in ascending order; first and last are always kept.
 */
export function douglasPeucker(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  zs: ArrayLike<number> | null,
  toleranceM: number,
): Uint32Array {
  const n = xs.length;
  if (n <= 2) return Uint32Array.from({ length: n }, (_, i) => i);

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tol2 = toleranceM * toleranceM;
  const z = (i: number): number => (zs === null ? 0 : zs[i]!);

  const stack: number[] = [0, n - 1];
  while (stack.length > 0) {
    const last = stack.pop()!;
    const first = stack.pop()!;
    let maxD2 = -1;
    let maxI = -1;
    for (let i = first + 1; i < last; i++) {
      const d2 = segmentDist2(
        xs[i]!,
        ys[i]!,
        z(i),
        xs[first]!,
        ys[first]!,
        z(first),
        xs[last]!,
        ys[last]!,
        z(last),
      );
      if (d2 > maxD2) {
        maxD2 = d2;
        maxI = i;
      }
    }
    if (maxI >= 0 && maxD2 > tol2) {
      keep[maxI] = 1;
      stack.push(first, maxI, maxI, last);
    }
  }

  let count = 0;
  for (let i = 0; i < n; i++) count += keep[i]!;
  const out = new Uint32Array(count);
  for (let i = 0, k = 0; i < n; i++) if (keep[i]) out[k++] = i;
  return out;
}

/** Squared distance from p to the segment a→b in 3D. */
export function segmentDist2(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + t * dx - px;
  const ey = ay + t * dy - py;
  const ez = az + t * dz - pz;
  return ex * ex + ey * ey + ez * ez;
}
