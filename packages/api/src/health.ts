import { existsSync, statSync } from 'node:fs';
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { syncRun } from '@swgc/db';
import { z } from 'zod';
import type { AppContext } from './context.ts';
import { qBool } from './query.ts';

export type HealthStatus = 'ok' | 'stale' | 'failing' | 'never-synced';

export function healthReport(ctx: AppContext) {
  const { db, config } = ctx;
  const now = ctx.now();
  const latest = db.select().from(syncRun).orderBy(desc(syncRun.id)).limit(1).get();
  const lastOk = db
    .select({ finishedAt: syncRun.finishedAt })
    .from(syncRun)
    .where(eq(syncRun.status, 'ok'))
    .orderBy(desc(syncRun.id))
    .limit(1)
    .get();
  const lastOkAt = lastOk?.finishedAt ?? null;
  const ageHours = lastOkAt ? (now.getTime() - Date.parse(lastOkAt)) / 3_600_000 : null;

  let status: HealthStatus;
  if (!latest) status = 'never-synced';
  else if (latest.status === 'failed') status = 'failing';
  else if (ageHours === null || ageHours > config.syncStaleHours) status = 'stale';
  else status = 'ok';

  const c = db.$client
    .prepare(
      `select count(*) as flights,
              coalesce(sum(f.igc_status = 'downloaded'), 0) as igcDownloaded,
              coalesce(sum(f.igc_status in ('pending', 'error')), 0) as igcOutstanding,
              coalesce(sum(f.igc_status = 'rejected'), 0) as igcRejected,
              coalesce(sum(t.parse_status = 'ok'), 0) as tracesOk,
              coalesce(sum(t.parse_status <> 'ok'), 0) as tracesFailed
         from flight f left join trace t on t.flight_uuid = f.uuid
        where f.is_deleted = 0`,
    )
    .get() as Record<string, number>;

  const size = (p: string): number => (existsSync(p) ? statSync(p).size : 0);
  return {
    status,
    checkedAt: now.toISOString(),
    lastSuccessfulSyncAt: lastOkAt,
    hoursSinceSuccessfulSync: ageHours === null ? null : Math.round(ageHours * 10) / 10,
    staleAfterHours: config.syncStaleHours,
    lastRun: latest
      ? {
          id: latest.id,
          status: latest.status,
          startedAt: latest.startedAt,
          finishedAt: latest.finishedAt,
          years: latest.years,
          recordsSeen: latest.recordsSeen,
          filesDownloaded: latest.filesDownloaded,
          filesRejected: latest.filesRejected,
          tracesDerived: latest.tracesDerived,
          unmatchedWithTrace: latest.unmatchedWithTrace,
          errorCount: (JSON.parse(latest.errorsJson) as unknown[]).length,
        }
      : null,
    database: { bytes: size(config.dbPath) + size(`${config.dbPath}-wal`) },
    counts: c,
  };
}

/**
 * Always 200 while the database is readable, so a container healthcheck tracks the process.
 * `?strict=1` returns 503 unless the sync is healthy, for cron and uptime alerting.
 */
export function registerHealthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/health', (req, reply) => {
    const { strict } = z.object({ strict: qBool }).parse(req.query);
    let report: ReturnType<typeof healthReport>;
    try {
      report = healthReport(ctx);
    } catch (err) {
      req.log.error({ err }, 'health check failed');
      return reply.code(503).send({ status: 'error', message: 'Database unavailable.' });
    }
    return reply.code(strict && report.status !== 'ok' ? 503 : 200).send(report);
  });
}
