import { parseArgs } from 'node:util';
import { openDb } from '@swgc/db';
import { GlidingAppClient, SyncError } from './client.ts';
import { auditFleet, formatFleetAudit, trainingProbe } from './audit.ts';
import { ConfigError, defaultYears, loadConfig, parseYears } from './config.ts';
import { ApiAircraftSchema, loadFleetTable } from './join.ts';
import { runSync, type SyncReport } from './sync.ts';

const USAGE = `Usage: node src/cli.ts <command> [options]

Commands:
  sync          Sync flights and traces from gliding.app
                  --years 2025,2026   calendar years (default: previous and current)
                  --limit N           stop after N download attempts
                  --skip-download     index only
                  --skip-derive       do not parse traces
  fleet-audit   Compare the curated fleet table with gliding.app's fleet
  probe-fis     Cross-tabulate is_fis against seats, P2 and instructors (from the local DB)
                  --from YYYY-MM-DD --to YYYY-MM-DD   restrict to a period
                  --list              print each flight, with names, for checking by hand

Environment: GA_SCHEMA, GA_KEY (required); DATA_DIR, FIELD_LAT, FIELD_LON, FIELD_ELEVATION_M,
HOME_SITES, INSTRUCTOR_GROUPS, DOWNLOAD_DELAY_MS (optional).

Exit codes: 0 ok, 1 completed with errors, 2 could not run (configuration, network, auth).`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'sync':
      return syncCommand(rest);
    case 'fleet-audit':
      return fleetAuditCommand();
    case 'probe-fis':
      return probeFisCommand(rest);
    case undefined:
    case '-h':
    case '--help':
      console.log(USAGE);
      return command === undefined ? 2 : 0;
    default:
      console.error(`Unknown command "${command}".\n\n${USAGE}`);
      return 2;
  }
}

async function syncCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      years: { type: 'string' },
      limit: { type: 'string' },
      'skip-download': { type: 'boolean', default: false },
      'skip-derive': { type: 'boolean', default: false },
    },
    strict: true,
  });
  const cfg = loadConfig();
  console.log(`data directory ${cfg.dataDir}`);
  const years = values.years ? parseYears(values.years) : defaultYears();
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0))
    throw new ConfigError('--limit must be a non-negative integer');

  const db = openDb(cfg.dbPath);
  const started = Date.now();
  const report = await runSync(cfg, db, {
    years,
    limit,
    download: !values['skip-download'],
    derive: !values['skip-derive'],
    log: (line) => console.log(line),
  });
  printReport(report, Date.now() - started);
  return report.errors.length ? 1 : 0;
}

function printReport(r: SyncReport, elapsedMs: number): void {
  const pct = (n: number, d: number): string => (d ? `${((100 * n) / d).toFixed(1)}%` : '—');
  const tiers = Object.entries(r.matchTiers)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
  console.log(`
Sync run #${r.runId} — years ${r.years.join(', ')} — ${(elapsedMs / 1000).toFixed(1)} s
  records seen         ${r.recordsSeen} (${r.flightsUpserted} upserted)
  aircraft match       ${tiers}
  unmatched with trace ${r.unmatchedWithTrace.length}
  files                ${r.filesDownloaded} downloaded, ${r.filesSkipped} already valid, ${r.filesRejected} rejected
  traces derived       ${r.tracesDerived}
  datum methods        ${
    Object.entries(r.datumMethods)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || '—'
  }
  AMSL methods         ${
    Object.entries(r.amslMethods)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || '—'
  }
  GNSS datum           ${
    Object.entries(r.gnssDatums)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || '—'
  }
  field elevation      ${r.fieldElevationM ?? '—'} m AMSL configured; measured ${r.impliedFieldAmslMedianM === null ? '—' : `${r.impliedFieldAmslMedianM.toFixed(1)} m (median of ${r.impliedFieldAmslCount} GNSS-calibrated traces)`}
  datums rejected      ${r.datumsRejected} implausible for the field elevation (left uncalibrated)
  runways              ${r.runways.length ? r.runways.map((s) => `${s.designators.join('/')} at ${s.axisDeg}°T, ${s.lengthM} m rolled (${s.segments} roll segments, ${s.flights} flights)`).join('; ') : 'not measured'}
  warnings             ${r.warnings.length}
  errors               ${r.errors.length}`);
  for (const w of r.warnings) console.log(`  WARNING ${w}`);
  for (const u of r.unmatchedWithTrace)
    console.log(
      `  UNMATCHED ${u.uuid} ${u.date} registration=${JSON.stringify(u.registration)} type=${JSON.stringify(u.type)}`,
    );
  for (const e of r.errors.slice(0, 50)) console.log(`  ERROR ${e}`);
  if (r.errors.length > 50)
    console.log(`  … ${r.errors.length - 50} more errors (see sync_run.errors_json)`);
  if (r.datumMethods['none'] !== undefined) {
    const total = Object.values(r.datumMethods).reduce((a, b) => a + b, 0);
    console.log(
      `  uncalibrated traces  ${r.datumMethods['none']} of ${total} (${pct(r.datumMethods['none'], total)}) — excluded from height statistics`,
    );
  }
}

async function fleetAuditCommand(): Promise<number> {
  const cfg = loadConfig();
  const client = new GlidingAppClient({ schema: cfg.schema, key: cfg.key, baseUrl: cfg.gaBaseUrl });
  await client.club();
  const api = (await client.aircraft()).map((row, i) => {
    const parsed = ApiAircraftSchema.safeParse(row);
    if (!parsed.success)
      throw new SyncError('bad-payload', `aircraft.json[${i}] is not a valid aircraft record`);
    return parsed.data;
  });
  const rows = auditFleet(api, loadFleetTable());
  console.log(formatFleetAudit(rows));
  // Missing curated entries are drift that must be fixed; known API errors are informational.
  return rows.some((r) => r.flags.includes('NOT IN FLEET TABLE')) ? 1 : 0;
}

function probeFisCommand(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      list: { type: 'boolean', default: false },
    },
    strict: true,
  });
  for (const d of [values.from, values.to]) {
    if (d !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d))
      throw new ConfigError(`Dates must be YYYY-MM-DD, got "${d}"`);
  }
  const dataDir = process.env['DATA_DIR'] ?? './data';
  const db = openDb(`${dataDir}/sqlite/swgc.db`);
  const probe = trainingProbe(db, { from: values.from, to: values.to });
  const b = (v: number | null): string => (v === null ? '?' : v ? 'Y' : 'n');
  console.log('is_fis  api_training  seats  P2  P1_instr  P2_instr      n   (tug excluded)');
  for (const r of probe.crosstab) {
    console.log(
      `${b(r.isFis).padEnd(8)}${b(r.apiIsTraining).padEnd(14)}${String(r.seats ?? '?').padEnd(7)}${b(r.hasP2).padEnd(4)}${b(r.p1Instructor).padEnd(10)}${b(r.p2Instructor).padEnd(8)}${String(r.n).padStart(5)}`,
    );
  }
  console.log('\nrule verdicts:');
  for (const v of probe.verdicts)
    console.log(`  training=${b(v.isTraining)} confidence=${v.confidence ?? '?'}  ${v.n}`);
  if (values.list) {
    console.log('\ndate        start  registration  is_fis  rule  conf    override  P1 / P2');
    for (const f of probe.list) {
      console.log(
        `${f.date}  ${(f.startTime ?? '').padEnd(5)}  ${(f.registration ?? '').padEnd(12)}  ${b(f.isFis).padEnd(6)}  ${b(f.isTraining).padEnd(4)}  ${(f.confidence ?? '').padEnd(6)}  ${f.override === null ? '-' : b(f.override)}         ${f.p1 ?? '—'} / ${f.p2 ?? '—'}`,
      );
    }
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    // SyncError and ConfigError messages are written to be safe to print (no credentials).
    if (err instanceof SyncError || err instanceof ConfigError) console.error(err.message);
    else console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exitCode = 2;
  },
);
