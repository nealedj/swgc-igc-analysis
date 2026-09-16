import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getJson, type FlightList } from './api.ts';
import { parseState, serialiseState, type AppState } from './url.ts';

export type Updater = (next: (s: AppState) => AppState, opts?: { push?: boolean }) => void;

/**
 * The URL is the source of truth: every change is written back (replaceState, or pushState for
 * pinning a flight so Back unpins), and Back/Forward re-read it.
 */
export function useUrlState(): { state: AppState; update: Updater; explicit: boolean } {
  const [initial] = useState(() => parseState(window.location.search));
  const [state, setState] = useState<AppState>(initial.state);
  const stateRef = useRef(state);

  const update = useCallback<Updater>((next, opts) => {
    const s = next(stateRef.current);
    stateRef.current = s;
    const qs = serialiseState(s);
    const url = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    if (opts?.push) window.history.pushState(null, '', url);
    else window.history.replaceState(null, '', url);
    setState(s);
  }, []);

  useEffect(() => {
    const onPop = (): void => {
      const s = parseState(window.location.search).state;
      stateRef.current = s;
      setState(s);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  return { state, update, explicit: initial.explicit };
}

export function useMediaQuery(query: string): boolean {
  const get = (): boolean =>
    typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const on = (): void => setMatches(mql.matches);
    on();
    mql.addEventListener('change', on);
    return () => mql.removeEventListener('change', on);
  }, [query]);
  return matches;
}

export const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface Loadable<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
}

/** JSON from `url`, debounced, cancelling superseded requests and keeping the last good data. */
export function useJson<T>(url: string | null, debounceMs = 250): Loadable<T> {
  const [result, setResult] = useState<Loadable<T>>({
    data: null,
    error: null,
    loading: url !== null,
  });
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    setResult((r) => ({ ...r, loading: true }));
    const timer = setTimeout(() => {
      getJson<T>(url, controller.signal)
        .then((data) => setResult({ data, error: null, loading: false }))
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setResult((r) => ({ data: r.data, error: error as Error, loading: false }));
        });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, debounceMs]);
  return result;
}

/** `/api/flights` for a query string. */
export function useFlights(query: string | null, debounceMs = 250): Loadable<FlightList> {
  return useJson<FlightList>(query === null ? null : `/api/flights?${query}`, debounceMs);
}

/** Several JSON resources at once (one per gate), each keeping its last good data. */
export function useJsonAll<T>(urls: readonly string[], debounceMs = 250): Array<Loadable<T>> {
  const key = urls.join('\n');
  const [results, setResults] = useState<ReadonlyMap<string, Loadable<T>>>(() => new Map());
  useEffect(() => {
    const list = key ? key.split('\n') : [];
    if (!list.length) return;
    const controller = new AbortController();
    setResults(
      (prev) =>
        new Map(
          list.map((u) => [u, { data: prev.get(u)?.data ?? null, error: null, loading: true }]),
        ),
    );
    const timer = setTimeout(() => {
      for (const u of list) {
        getJson<T>(u, controller.signal)
          .then((data) =>
            setResults((prev) => new Map(prev).set(u, { data, error: null, loading: false })),
          )
          .catch((error: unknown) => {
            if (controller.signal.aborted) return;
            setResults((prev) =>
              new Map(prev).set(u, {
                data: prev.get(u)?.data ?? null,
                error: error as Error,
                loading: false,
              }),
            );
          });
      }
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, debounceMs]);
  return useMemo(
    () =>
      (key ? key.split('\n') : []).map(
        (u) => results.get(u) ?? { data: null, error: null, loading: true },
      ),
    [key, results],
  );
}
