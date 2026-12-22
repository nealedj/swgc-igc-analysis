import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Db } from '@swgc/db';
import { z } from 'zod';
import { KeyedIds, registerLoginRoute, type PublicIds } from './access.ts';
import type { ApiConfig } from './config.ts';
import { registerAnalysisRoutes } from './analysis.ts';
import { ApiError, type AppContext } from './context.ts';
import { registerFlightRoutes } from './flights.ts';
import { registerHealthRoutes } from './health.ts';
import { registerMetaRoutes } from './meta.ts';
import { TrackCache } from './proximity.ts';
import { issuesOf } from './query.ts';
import { registerTraceRoutes } from './traces.ts';

export interface BuildAppOptions {
  db: Db;
  config: ApiConfig;
  now?: () => Date;
  /** How stored ids are published; keyed pseudonyms unless a test needs readable ones. */
  ids?: PublicIds;
  logger?: FastifyServerOptions['logger'];
}

export function buildApp(opts: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: opts.config.trustProxy,
    bodyLimit: 256 * 1024,
  });
  const now = opts.now ?? (() => new Date());
  const ctx: AppContext = {
    db: opts.db,
    config: opts.config,
    now,
    tracks: new TrackCache(opts.config.derivedDir),
    ids: opts.ids ?? new KeyedIds(opts.db, now().toISOString()),
  };

  // Flight lists are large, repetitive JSON. Trace bundles are gzipped by their route and pass through.
  void app.register(fastifyCompress, { global: true, encodings: ['gzip'], threshold: 1024 });

  const webDist = opts.config.webDist;
  if (webDist) {
    void app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      setHeaders: (res, filePath) => {
        // Vite fingerprints everything under assets/; the shell must always be revalidated.
        res.header(
          'Cache-Control',
          /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
  }

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof z.ZodError) {
      const issues = issuesOf(err);
      return reply.code(400).send({
        error: 'invalid-query',
        message: `Invalid request: ${issues.map((i) => `${i.param} ${i.message}`).join('; ')}.`,
        issues,
      });
    }
    if (err instanceof ApiError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad-request', message: (err as Error).message });
    }
    req.log.error({ err }, 'request failed');
    return reply
      .code(500)
      .send({ error: 'internal', message: 'Internal error; see the server log.' });
  });

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0]!;
    const isApi = path === '/api' || path.startsWith('/api/');
    // Client-side routes (shared links) get the app shell; unknown API paths stay JSON.
    if (webDist && !isApi && (req.method === 'GET' || req.method === 'HEAD')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    }
    return reply
      .code(404)
      .send({ error: 'not-found', message: `No such endpoint: ${req.method} ${path}` });
  });

  // Registered as a plugin so the routes load after the compression hook is in place.
  void app.register(async (scope) => {
    // The same URL answers differently once logged in, so responses must not be stored.
    scope.addHook('onRequest', async (_req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
    });
    registerLoginRoute(scope);
    registerHealthRoutes(scope, ctx);
    registerMetaRoutes(scope, ctx);
    registerFlightRoutes(scope, ctx);
    registerTraceRoutes(scope, ctx);
    registerAnalysisRoutes(scope, ctx);
  });
  return app;
}
