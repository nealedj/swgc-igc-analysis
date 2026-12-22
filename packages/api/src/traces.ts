import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { encodeBundle, LOD_TOLERANCES_M } from '@swgc/core';
import { derivedTracePath, flight, trace } from '@swgc/db';
import { z } from 'zod';
import { mayIdentify, requestedFlight } from './access.ts';
import { ApiError, type AppContext } from './context.ts';
import { ID_RE, list, qNumber } from './query.ts';

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

export const DEFAULT_TRACE_LOD = 2;

/**
 * Traces per request by LOD. Mean fixes per trace on the 2026 season: L0 380, L1 ~220, L2 90,
 * L3 ~30. The caps keep one response to a few megabytes before gzip; a whole season at L2 or
 * L3 takes two requests.
 */
export const MAX_TRACES_PER_REQUEST: readonly number[] = [100, 300, 1000, 1000];

const TraceRequestSchema = z.object({
  ids: list(z.string().regex(ID_RE, 'is not a flight uuid')),
  lod: qNumber(
    z
      .number()
      .int()
      .min(0)
      .max(LOD_TOLERANCES_M.length - 1),
  ),
});

/**
 * `GET /api/traces?ids=…&lod=2`, or `POST /api/traces` with `{ "ids": [...], "lod": 2 }` when
 * the id list is too long for a URL (Node rejects request headers over 16 KB, ~400 uuids).
 *
 * Responds with a "SWGB" bundle (see `encodeBundle`): one entry per requested id, in request
 * order, empty where the flight has no usable trace. Gzipped when the client accepts it.
 */
export function registerTraceRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/traces', (req, reply) => sendTraces(ctx, req.query, req, reply));
  app.post('/api/traces', (req, reply) => sendTraces(ctx, req.body, req, reply));
}

async function sendTraces(
  ctx: AppContext,
  input: unknown,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const q = TraceRequestSchema.parse(input ?? {});
  const identify = mayIdentify(ctx.config, req);
  const ids = q.ids?.map((id) => requestedFlight(ctx.ids, id, identify));
  if (!ids) {
    throw new ApiError(
      400,
      'invalid-query',
      'ids is required: a comma-separated list of flight uuids.',
    );
  }
  const lod = q.lod ?? DEFAULT_TRACE_LOD;
  const max = MAX_TRACES_PER_REQUEST[lod]!;
  if (ids.length > max) {
    throw new ApiError(
      400,
      'too-many-traces',
      `Requested ${ids.length} traces at LOD ${lod}; the limit is ${max}. Split the request, or use a coarser LOD (limits by LOD: ${MAX_TRACES_PER_REQUEST.join(', ')}).`,
    );
  }

  // Null for an id that is not a published one: no trace.
  const unique = [...new Set(ids)].filter((id) => id !== null);
  const derivedAt = new Map(
    ctx.db
      .select({ uuid: trace.flightUuid, derivedAt: trace.derivedAt })
      .from(trace)
      .innerJoin(flight, eq(flight.uuid, trace.flightUuid))
      .where(
        and(
          inArray(trace.flightUuid, unique),
          eq(flight.isDeleted, false),
          eq(trace.parseStatus, 'ok'),
        ),
      )
      .all()
      .map((r) => [r.uuid, r.derivedAt]),
  );

  // Same ids, LOD and derivation timestamps → same bytes. Weak, since gzip varies the encoding.
  const etag = `W/"${createHash('sha256')
    .update(`${lod}|${ids.map((id) => `${id}:${(id && derivedAt.get(id)) ?? '-'}`).join('|')}`)
    .digest('base64url')}"`;
  reply
    .header('ETag', etag)
    .header('Cache-Control', 'private, no-cache')
    .header('Vary', 'Accept-Encoding');
  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
    return reply.code(304).send();
  }

  const blobs = new Map<string, Uint8Array | null>();
  await Promise.all(
    unique.map(async (id) => {
      if (!derivedAt.has(id)) return blobs.set(id, null);
      try {
        const gz = await readFile(derivedTracePath(ctx.config.derivedDir, id, lod));
        return blobs.set(id, new Uint8Array(await gunzipAsync(gz)));
      } catch (err) {
        req.log.warn({ err, uuid: id, lod }, 'derived trace unreadable');
        return blobs.set(id, null);
      }
    }),
  );
  const bundle = encodeBundle(ids.map((id) => (id && blobs.get(id)) || null));
  const missing = ids.filter((id) => !id || !blobs.get(id)).length;

  reply
    .header('Content-Type', 'application/octet-stream')
    .header('X-Trace-Lod', String(lod))
    .header('X-Trace-Count', String(ids.length))
    .header('X-Trace-Missing', String(missing));
  if (/\bgzip\b/i.test(req.headers['accept-encoding'] ?? '')) {
    reply.header('Content-Encoding', 'gzip');
    return reply.send(await gzipAsync(bundle, { level: 6 }));
  }
  return reply.send(Buffer.from(bundle.buffer, bundle.byteOffset, bundle.byteLength));
}
