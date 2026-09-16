/**
 * gliding.app API client. Most of what matters here is not discoverable from the API:
 * see BRIEF.md §3. Every failure is classified once, in `classifyResponse`.
 */

export type FailureKind =
  | 'egress-blocked'
  | 'auth'
  | 'schema-not-found'
  | 'rate-limited'
  | 'server'
  | 'network'
  | 'bad-payload'
  | 'unexpected';

export class SyncError extends Error {
  override name = 'SyncError';
  readonly kind: FailureKind;
  readonly retryable: boolean;

  constructor(kind: FailureKind, message: string, retryable = false) {
    super(message);
    this.kind = kind;
    this.retryable = retryable;
  }
}

export interface ResponseLike {
  status: number;
  headers: { get(name: string): string | null };
}

/**
 * Diagnose a response. A blocked egress path and a bad key both return 403: an egress proxy
 * sets `x-deny-reason`, the API does not, so that header is checked first. 404 means the
 * club schema is wrong regardless of the key.
 *
 * Messages never include the key, and name the URL path without query credentials.
 */
export function classifyResponse(res: ResponseLike, what: string): SyncError | null {
  if (res.status >= 200 && res.status < 300) return null;
  const denyReason = res.headers.get('x-deny-reason');
  if (denyReason) {
    return new SyncError(
      'egress-blocked',
      `${what}: blocked by an egress proxy (${denyReason}), not by gliding.app. Check network policy.`,
    );
  }
  switch (res.status) {
    case 401:
    case 403:
      return new SyncError(
        'auth',
        `${what}: HTTP ${res.status} from gliding.app — the API key (GA_KEY) was rejected or lacks permission.`,
      );
    case 404:
      return new SyncError(
        'schema-not-found',
        `${what}: HTTP 404 — the club schema (GA_SCHEMA) is wrong; this happens regardless of key validity.`,
      );
    case 429:
      return new SyncError('rate-limited', `${what}: HTTP 429 rate limited`, true);
    default:
      if (res.status >= 500)
        return new SyncError('server', `${what}: HTTP ${res.status} server error`, true);
      return new SyncError('unexpected', `${what}: unexpected HTTP ${res.status}`);
  }
}

/**
 * Response shapes differ across endpoints: some return a bare array, some wrap it
 * (`{"flights": [...]}`). Use this everywhere rows are read.
 */
export function unwrapRows(payload: unknown, key: string): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    const v = obj[key] ?? obj['results'];
    if (Array.isArray(v)) return v;
  }
  const shape =
    payload && typeof payload === 'object'
      ? `object with keys ${Object.keys(payload).join(', ')}`
      : typeof payload;
  throw new SyncError('bad-payload', `Expected an array or {"${key}": [...]}, got ${shape}`);
}

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<Response>;

export interface ClientOptions {
  schema: string;
  key: string;
  baseUrl?: string | undefined;
  fetch?: FetchLike | undefined;
  retries?: number | undefined;
  retryDelayMs?: number | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

export const DEFAULT_BASE_URL = 'https://admin.gliding.app/club/{schema}/api/';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GlidingAppClient {
  readonly #key: string;
  readonly #base: string;
  readonly #fetch: FetchLike;
  readonly #retries: number;
  readonly #retryDelayMs: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(opts: ClientOptions) {
    this.#key = opts.key;
    this.#base = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(
      '{schema}',
      encodeURIComponent(opts.schema),
    );
    this.#fetch = opts.fetch ?? fetch;
    this.#retries = opts.retries ?? 3;
    this.#retryDelayMs = opts.retryDelayMs ?? 2000;
    this.#sleep = opts.sleep ?? sleep;
  }

  /** GET a JSON endpoint relative to the club API base, with retries on transient failures. */
  async getJson(path: string): Promise<unknown> {
    const url = new URL(path, this.#base).toString();
    let lastError: SyncError | null = null;
    for (let attempt = 0; attempt <= this.#retries; attempt++) {
      if (attempt > 0) await this.#sleep(this.#retryDelayMs * 2 ** (attempt - 1));
      let res: Response;
      try {
        res = await this.#fetch(url, {
          headers: { 'X-API-KEY': this.#key, Accept: 'application/json' },
        });
      } catch (err) {
        lastError = new SyncError('network', `${path}: network error (${errorMessage(err)})`, true);
        continue;
      }
      const failure = classifyResponse(res, path);
      if (failure) {
        await res.body?.cancel();
        if (!failure.retryable) throw failure;
        lastError = failure;
        continue;
      }
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new SyncError('bad-payload', `${path}: response is not JSON (${text.length} bytes)`);
      }
    }
    throw lastError ?? new SyncError('unexpected', `${path}: failed`);
  }

  /** Cheap preflight before any bulk fetch: fails fast on network, schema or key problems. */
  club(): Promise<unknown> {
    return this.getJson('club.json');
  }

  async aircraft(): Promise<unknown[]> {
    return unwrapRows(await this.getJson('aircraft.json'), 'aircraft');
  }

  /** Active and inactive members. Inactive must be fetched too, or some P1/P2 references dangle. */
  async accounts(): Promise<{ active: unknown[]; inactive: unknown[] }> {
    const active = unwrapRows(await this.getJson('accounts.json'), 'accounts');
    const inactive = unwrapRows(await this.getJson('accounts.json?inactive=1'), 'accounts');
    return { active, inactive };
  }

  async flights(year: number): Promise<unknown[]> {
    return unwrapRows(await this.getJson(`flights.json?year=${year}`), 'flights');
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error ? `${err.message}: ${cause.message}` : err.message;
  }
  return String(err);
}
