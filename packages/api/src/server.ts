import { openDb } from '@swgc/db';
import { buildApp } from './app.ts';
import { ConfigError, loadApiConfig, type ApiConfig } from './config.ts';

let config: ApiConfig;
try {
  config = loadApiConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(2);
  }
  throw err;
}

// Migrations are idempotent; applying them here lets the API start before the first sync.
const db = openDb(config.dbPath);
const app = buildApp({ db, config, logger: { level: config.logLevel } });

// Say which database is being served: an empty one looks exactly like filters that match nothing.
const { flights } = db.$client.prepare('select count(*) as flights from flight').get() as {
  flights: number;
};
if (flights === 0) {
  app.log.warn(
    { dataDir: config.dataDir },
    `No flights in ${config.dbPath}: run the sync, or set DATA_DIR to the synced data directory.`,
  );
} else {
  app.log.info({ dataDir: config.dataDir, flights }, 'serving synced data');
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    void app.close().then(() => {
      db.$client.close();
      process.exit(0);
    });
  });
}

await app.listen({ host: config.host, port: config.port });
