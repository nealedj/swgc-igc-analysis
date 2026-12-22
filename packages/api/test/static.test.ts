import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataPaths, openDb, type Db } from '@swgc/db';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';

let dir: string;
let db: Db;
let app: FastifyInstance;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'swgc-static-'));
  const dist = path.join(dir, 'dist');
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root">SHELL</div>');
  writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  const paths = dataPaths(path.join(dir, 'data'));
  db = openDb(paths.dbPath);
  app = buildApp({
    db,
    config: {
      ...paths,
      host: '127.0.0.1',
      port: 0,
      logLevel: 'silent',
      trustProxy: false,
      namesFor: 'everyone',
      field: undefined,
      fieldElevationM: undefined,
      syncStaleHours: 36,
      webDist: dist,
    },
  });
});

afterAll(async () => {
  await app.close();
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('serving the web app', () => {
  it('serves the shell at / and for client-side links, revalidated every time', async () => {
    for (const url of ['/', '/?class=glider&pin=abc', '/some/shared/link']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('SHELL');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('serves fingerprinted assets as immutable', async () => {
    const res = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('keeps the API in charge of /api, including its JSON 404s', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json().status).toBe(
      'never-synced',
    );
    const missing = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({
      error: 'not-found',
      message: 'No such endpoint: GET /api/nope',
    });
    const post = await app.inject({ method: 'POST', url: '/elsewhere' });
    expect(post.statusCode).toBe(404);
    expect(post.json().error).toBe('not-found');
  });
});
