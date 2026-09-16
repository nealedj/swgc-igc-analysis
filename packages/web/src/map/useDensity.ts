import { useEffect, useRef, useState } from 'react';
import type { RasterView } from '../density/raster.ts';
import type { DensityRequest, DensityResponse } from '../density/worker.ts';
import type { PackedPath } from '../state/packTraces.ts';
import type { LatLon } from '../state/url.ts';

export interface DensityImage {
  image: ImageBitmap;
  bounds: [number, number, number, number];
  /** Trace count at which each group's ramp saturates. */
  caps: number[];
  ms: number;
}

/**
 * Accumulation density rendered off the main thread. Geometry is sent when the result set
 * changes; each map move asks for a new image, and stale images are dropped.
 */
export function useDensity(opts: {
  enabled: boolean;
  paths: readonly PackedPath[];
  groups: Uint8Array;
  groupCount: number;
  origin: LatLon | null;
  view: RasterView | null;
  luts: Uint8ClampedArray[];
}): DensityImage | null {
  const { enabled, paths, groups, groupCount, origin, view, luts } = opts;
  const worker = useRef<Worker | null>(null);
  const latest = useRef(0);
  const [image, setImage] = useState<DensityImage | null>(null);

  useEffect(() => {
    const w = new Worker(new URL('../density/worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<DensityResponse>) => {
      const r = e.data;
      if (r.id !== latest.current) {
        r.image.close();
        return;
      }
      setImage((prev) => {
        if (prev && prev.image !== r.image) prev.image.close();
        return { image: r.image, bounds: r.bounds, caps: r.caps, ms: r.ms };
      });
    };
    worker.current = w;
    return () => {
      w.terminate();
      worker.current = null;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !origin || !worker.current) return;
    const msg: DensityRequest = {
      type: 'traces',
      traces: { paths: paths.map((p) => p.path), groups, groupCount, origin },
    };
    worker.current.postMessage(msg);
  }, [enabled, paths, groups, groupCount, origin]);

  useEffect(() => {
    if (!enabled || !origin || !view || !worker.current || view.width < 1 || view.height < 1)
      return;
    latest.current += 1;
    const msg: DensityRequest = { type: 'render', id: latest.current, view, luts };
    worker.current.postMessage(msg);
  }, [enabled, origin, view, luts, paths, groups, groupCount]);

  return enabled ? image : null;
}
