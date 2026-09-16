import { decodeBundle, type DecodedTrace } from '@swgc/core';
import { requestError } from './api.ts';

/**
 * Level of detail for the current zoom (Douglas–Peucker tolerances 5 / 20 / 80 / 300 m).
 * Full resolution only close in and for small sets — never a season at overview zoom.
 */
export function lodForZoom(zoom: number, flightCount: number): number {
  if (zoom < 10) return 3;
  if (zoom < 12) return 2;
  if (zoom < 14 || flightCount > 100) return 1;
  return 0;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!(size >= 1)) throw new RangeError('chunk size must be at least 1');
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface TraceRef {
  uuid: string;
  /** When the sync last derived the trace; a change invalidates the cached geometry. */
  derivedAt: string;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const CONCURRENT_REQUESTS = 3;

/** Decoded traces by flight and LOD, fetched in chunks the API accepts. */
export class TraceStore {
  readonly #cache = new Map<string, { derivedAt: string; trace: DecodedTrace | null }>();
  readonly #fetch: FetchLike;

  constructor(fetchImpl: FetchLike = (url, init) => fetch(url, init)) {
    this.#fetch = fetchImpl;
  }

  async load(
    refs: readonly TraceRef[],
    lod: number,
    maxPerRequest: readonly number[],
    signal?: AbortSignal,
  ): Promise<Map<string, DecodedTrace | null>> {
    const key = (uuid: string): string => `${uuid}:${lod}`;
    const missing = refs.filter((r) => this.#cache.get(key(r.uuid))?.derivedAt !== r.derivedAt);
    const batches = chunk(missing, maxPerRequest[lod] ?? 100);

    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < batches.length) {
        const batch = batches[next++]!;
        const init: RequestInit = {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ids: batch.map((r) => r.uuid), lod }),
        };
        if (signal) init.signal = signal;
        const res = await this.#fetch('/api/traces', init);
        if (!res.ok) throw await requestError(res);
        const traces = decodeBundle(new Uint8Array(await res.arrayBuffer()));
        batch.forEach((r, i) =>
          this.#cache.set(key(r.uuid), { derivedAt: r.derivedAt, trace: traces[i] ?? null }),
        );
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENT_REQUESTS, batches.length) }, worker),
    );

    return new Map(refs.map((r) => [r.uuid, this.#cache.get(key(r.uuid))?.trace ?? null]));
  }
}
