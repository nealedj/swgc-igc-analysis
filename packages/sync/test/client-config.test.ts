import { describe, expect, it } from 'vitest';
import { classifyResponse, GlidingAppClient, SyncError, unwrapRows } from '../src/client.ts';
import { ConfigError, defaultYears, loadConfig, parseYears } from '../src/config.ts';

const res = (status: number, headers: Record<string, string> = {}): Response =>
  new Response(status === 204 ? null : '{}', { status, headers });

describe('classifyResponse', () => {
  it('passes 2xx', () => {
    expect(classifyResponse(res(200), 'club.json')).toBeNull();
  });

  it('distinguishes an egress proxy block from a bad key, both 403', () => {
    expect(
      classifyResponse(res(403, { 'x-deny-reason': 'host_not_allowed' }), 'club.json'),
    ).toMatchObject({
      kind: 'egress-blocked',
    });
    expect(classifyResponse(res(403), 'club.json')).toMatchObject({
      kind: 'auth',
      retryable: false,
    });
  });

  it('reports 404 as a wrong club schema', () => {
    expect(classifyResponse(res(404), 'club.json')).toMatchObject({ kind: 'schema-not-found' });
  });

  it('marks rate limits and server errors retryable', () => {
    expect(classifyResponse(res(429), 'x')).toMatchObject({
      kind: 'rate-limited',
      retryable: true,
    });
    expect(classifyResponse(res(503), 'x')).toMatchObject({ kind: 'server', retryable: true });
    expect(classifyResponse(res(418), 'x')).toMatchObject({ kind: 'unexpected', retryable: false });
  });
});

describe('unwrapRows', () => {
  it('accepts bare arrays, named wrappers and results wrappers', () => {
    expect(unwrapRows([1, 2], 'flights')).toEqual([1, 2]);
    expect(unwrapRows({ flights: [3] }, 'flights')).toEqual([3]);
    expect(unwrapRows({ results: [4] }, 'accounts')).toEqual([4]);
  });

  it('rejects anything else with a description of the shape', () => {
    expect(() => unwrapRows({ detail: 'nope' }, 'flights')).toThrow(/keys detail/);
    expect(() => unwrapRows('text', 'flights')).toThrow(SyncError);
  });
});

describe('GlidingAppClient', () => {
  const KEY = 'SECRET-KEY-DO-NOT-LEAK-123';

  it('sends X-API-KEY and Accept headers to the schema URL', async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const client = new GlidingAppClient({
      schema: 'swgc',
      key: KEY,
      fetch: async (url, init) => {
        seen = { url, headers: init?.headers ?? {} };
        return new Response('{"name":"SWGC"}', { status: 200 });
      },
    });
    await expect(client.club()).resolves.toEqual({ name: 'SWGC' });
    expect(seen).toEqual({
      url: 'https://admin.gliding.app/club/swgc/api/club.json',
      headers: { 'X-API-KEY': KEY, Accept: 'application/json' },
    });
  });

  it('never includes the key in error messages', async () => {
    const client = new GlidingAppClient({ schema: 'swgc', key: KEY, fetch: async () => res(403) });
    const err = await client.club().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).kind).toBe('auth');
    expect(String((err as Error).message)).not.toContain(KEY);
    expect(JSON.stringify(err)).not.toContain(KEY);
  });

  it('retries transient failures with backoff, then succeeds', async () => {
    const statuses = [503, 429];
    const delays: number[] = [];
    const client = new GlidingAppClient({
      schema: 'swgc',
      key: KEY,
      fetch: async () => {
        const s = statuses.shift();
        return s ? res(s) : new Response('[{"id":1}]', { status: 200 });
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    await expect(client.aircraft()).resolves.toEqual([{ id: 1 }]);
    expect(delays).toEqual([2000, 4000]);
  });

  it('gives up after retries on network errors', async () => {
    const client = new GlidingAppClient({
      schema: 'swgc',
      key: KEY,
      retries: 1,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
      sleep: async () => {},
    });
    await expect(client.club()).rejects.toMatchObject({ kind: 'network' });
  });

  it('fetches both active and inactive accounts', async () => {
    const urls: string[] = [];
    const client = new GlidingAppClient({
      schema: 'swgc',
      key: KEY,
      fetch: async (url) => {
        urls.push(url);
        return new Response(url.includes('inactive') ? '[{"id":2}]' : '[{"id":1}]', {
          status: 200,
        });
      },
    });
    await expect(client.accounts()).resolves.toEqual({
      active: [{ id: 1 }],
      inactive: [{ id: 2 }],
    });
    expect(urls[1]).toMatch(/accounts\.json\?inactive=1$/);
  });
});

describe('loadConfig', () => {
  it('names every missing variable without echoing values', () => {
    expect(() => loadConfig({})).toThrow('GA_SCHEMA is not set; GA_KEY is not set');
    expect(() => loadConfig({ GA_SCHEMA: 'swgc', GA_KEY: '   ' })).toThrow(/GA_KEY is not set/);
  });

  it('reports invalid values without printing them', () => {
    const err = (() => {
      try {
        loadConfig({ GA_SCHEMA: 'sw gc/../x', GA_KEY: 'k' });
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(ConfigError);
    expect(err!.message).toMatch(/GA_SCHEMA is invalid/);
    expect(err!.message).not.toContain('sw gc/../x');
  });

  it('applies defaults and derives data paths', () => {
    const cfg = loadConfig({
      GA_SCHEMA: 'swgc',
      GA_KEY: 'k',
      DATA_DIR: '/srv/data',
      HOME_SITES: 'Usk, SWGC ,',
    });
    expect(cfg).toMatchObject({
      dbPath: '/srv/data/sqlite/swgc.db',
      igcDir: '/srv/data/igc',
      derivedDir: '/srv/data/derived',
      igcBaseUrl: 'https://zweefapp.s3.amazonaws.com/media/',
      downloadDelayMs: 250,
      homeSites: ['Usk', 'SWGC'],
      field: undefined,
      runways: ['10', '28', '06'],
    });
  });

  it('takes the club’s runway designators, or none', () => {
    const base = { GA_SCHEMA: 'swgc', GA_KEY: 'k' };
    expect(loadConfig({ ...base, RUNWAYS: '04, 22' }).runways).toEqual(['04', '22']);
    expect(loadConfig({ ...base, RUNWAYS: '' }).runways).toEqual([]);
    expect(() => loadConfig({ ...base, RUNWAYS: '10,6' })).toThrow(/RUNWAYS is invalid/);
  });

  it('requires FIELD_LAT and FIELD_LON together', () => {
    expect(() => loadConfig({ GA_SCHEMA: 'swgc', GA_KEY: 'k', FIELD_LAT: '51.7' })).toThrow(
      /together/,
    );
    expect(
      loadConfig({ GA_SCHEMA: 'swgc', GA_KEY: 'k', FIELD_LAT: '51.7', FIELD_LON: '-2.8' }).field,
    ).toEqual({ lat: 51.7, lon: -2.8 });
  });
});

describe('years', () => {
  it('defaults to the previous and current year so January is not empty', () => {
    expect(defaultYears(new Date('2027-01-02T03:00:00Z'))).toEqual([2026, 2027]);
  });
  it('parses and validates --years', () => {
    expect(parseYears('2026, 2025,2026')).toEqual([2025, 2026]);
    expect(() => parseYears('26')).toThrow(ConfigError);
  });
});
