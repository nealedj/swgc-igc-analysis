import {
  capCount,
  colourise,
  rasterise,
  viewBounds,
  type RasterTraces,
  type RasterView,
} from './raster.ts';

export type DensityRequest =
  | { type: 'traces'; traces: RasterTraces }
  | { type: 'render'; id: number; view: RasterView; luts: Uint8ClampedArray[] };

export interface DensityResponse {
  id: number;
  image: ImageBitmap;
  bounds: [number, number, number, number];
  caps: number[];
  ms: number;
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<DensityRequest>) => void) | null;
  postMessage(message: DensityResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let traces: RasterTraces | null = null;

scope.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'traces') {
    traces = msg.traces;
    return;
  }
  if (!traces) return;
  const started = performance.now();
  const { view, luts } = msg;
  const grids = rasterise(traces, view);
  const caps = grids.map(capCount);
  const rgba = colourise(grids, luts, caps, view.width, view.height);
  void createImageBitmap(
    new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer), view.width, view.height),
  ).then((image) =>
    scope.postMessage(
      { id: msg.id, image, bounds: viewBounds(view), caps, ms: performance.now() - started },
      [image],
    ),
  );
};
