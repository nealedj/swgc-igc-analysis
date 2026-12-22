# SWGC IGC Analysis

A self-hosted tool for South Wales Gliding Club. It syncs flight records and IGC traces
from [gliding.app](https://gliding.app), stores them locally, and lets members explore
them on a map: in 2D over OpenStreetMap or satellite imagery, and in 3D over terrain.
Flights can be filtered by aircraft class, registration, pilot, training status and more.

The main use is approach-path analysis: seeing where club traffic actually flies on the
circuit and approach at Usk. The map offers density, corridor (a p5–p95 lateral
envelope along a runway axis), gate (a height and offset distribution where flights
cross a line) and individual-trace views.

Anyone can open the site, but flight tracks joined to named pilots are personal data, so
visitors who are not logged in only get anonymised data:

- pilot names become pseudonyms, and non-club aircraft lose their registrations
- flight and pilot ids are opaque, because gliding.app's own lead back to the pilot

The API enforces this. In the app, switching off **Anonymise** asks for the club login.

[`BRIEF.md`](BRIEF.md) is the full design brief. It covers the gliding.app API's
quirks, the data model, altitude calibration, the rendering modes and the milestones.

## Demo

A one-minute tour of the 2026 season with pilot names anonymised: density, corridor,
gates, flight detail and the 3D approach view.

https://github.com/user-attachments/assets/d212c506-3de0-4954-a505-df36e4cc881a

## Stack

TypeScript (strict) on Node 22, in a pnpm workspace:

| Package         | What it does                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/core` | IGC parsing, geo maths (local ENU), altitude calibration, LOD trace codec. Pure functions, no I/O.      |
| `packages/db`   | SQLite (`better-sqlite3`, WAL) schema and migrations with Drizzle; data-directory layout; backup script |
| `packages/sync` | gliding.app client and a one-shot sync CLI: records, IGC downloads, derived trace blobs                 |
| `packages/api`  | Fastify server for JSON and binary traces, which also serves the built web app                          |
| `packages/web`  | React + Vite + MapLibre GL + deck.gl front end                                                          |

Production runs on Docker Compose, with Caddy handling TLS and the login.

## Getting started

Requirements: Node 22 (see `.nvmrc`) and pnpm through corepack. No compiler toolchain
is needed. `better-sqlite3` uses its prebuilt binaries, and `pnpm-workspace.yaml`
declines native build scripts.

```sh
corepack enable
pnpm install
```

### Sync data

The sync needs a gliding.app API key. Credentials are read from the environment only.
They are never taken from arguments and never logged.

```sh
export GA_SCHEMA=swgc GA_KEY=...
pnpm sync                      # previous and current calendar year
pnpm sync -- --years 2026      # specific years
```

`sync` options:

- `--years 2025,2026`: calendar years to sync
- `--limit N`: stop after N download attempts
- `--skip-download`: index flight records only
- `--skip-derive`: don't parse traces

Exit codes: `0` ok, `1` completed with errors, `2` could not run (configuration, network,
auth).

A sync also completes with errors, and `/api/health` reports `failing`, when the newest
traces show that something changed upstream: none of the 50 newest flights with traces left
from the home field (checked once there are 20), or the 3 newest traces were all refused.

Other commands:

- `pnpm fleet:audit`: compare the curated fleet table (`packages/sync/fleet/`) with
  gliding.app's fleet
- `pnpm probe:fis`: cross-tabulate `is_fis` against seats, P2 and instructors in the
  local database

Re-running the sync is safe. Files that were already downloaded are verified by
SHA-256, and a trace is only derived again when its derivation version changes
(`DERIVE_VERSION` in `packages/sync/src/derive.ts`).

### Run the app

```sh
pnpm api:dev    # API on http://127.0.0.1:8080 (restarts on change)
pnpm web:dev    # Vite dev server; proxies /api to the API
```

To serve the built app from the API instead:

```sh
pnpm web:build
WEB_DIST=packages/web/dist NAMES_FOR=everyone pnpm api
```

There is no login without Caddy: `NAMES_FOR=everyone` shows names (`pnpm api:dev` sets it).
Leave it out to see what the public sees.

### Tests and checks

```sh
pnpm test        # Vitest, all packages
pnpm typecheck
pnpm format      # Prettier
```

After changing `packages/db/src/schema.ts`, run `pnpm db:generate` to create a
migration. Migrations are applied automatically when the database is opened.

## Data directory

The sync writes to the data directory and the API reads from it. It defaults to the
repository's `data/` (git-ignored). Set `DATA_DIR` to use a different one.

```
data/
├── sqlite/swgc.db   flight, aircraft and pilot metadata
├── igc/             raw IGC files as downloaded
├── derived/         gzipped level-of-detail trace blobs (<uuid>.l<lod>.bin.gz)
└── backups/         daily database snapshots
```

To snapshot the database, run `node packages/db/scripts/backup.ts`. It keeps the newest
`KEEP` copies (default 7).

## Configuration

### Sync

| Variable                 | Default                                    | Notes                                                                     |
| ------------------------ | ------------------------------------------ | ------------------------------------------------------------------------- |
| `GA_SCHEMA`              | (required)                                 | Club schema, e.g. `swgc`                                                  |
| `GA_KEY`                 | (required)                                 | gliding.app API key                                                       |
| `DATA_DIR`               | repo `data/`                               | Relative paths resolve from where the command was run                     |
| `GA_BASE_URL`            | gliding.app                                | API base URL override                                                     |
| `IGC_BASE_URL`           | `https://zweefapp.s3.amazonaws.com/media/` | Where IGC files are downloaded from                                       |
| `DOWNLOAD_DELAY_MS`      | `250`                                      | Pause between downloads                                                   |
| `FIELD_LAT`, `FIELD_LON` | from `club.json`                           | Airfield reference point (set both or neither)                            |
| `FIELD_ELEVATION_M`      | `club.json` `airfield_altitude`            | Airfield elevation AMSL, metres                                           |
| `GNSS_ALTITUDE_DATUM`    | `auto`                                     | `auto`, `geoid` or `ellipsoid`                                            |
| `HOME_SITES`             | (none)                                     | Extra departure-site names that count as the home field (comma-separated) |
| `INSTRUCTOR_GROUPS`      | built-in                                   | Account groups that mark instructors (comma-separated)                    |
| `RUNWAYS`                | `10,28,06`                                 | Runway designators. Each strip's geometry is measured from ground rolls.  |

### API

| Variable                                      | Default              | Notes                                                                                                                    |
| --------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `DATA_DIR`                                    | repo `data/`         | Must match the sync's                                                                                                    |
| `HOST` / `PORT`                               | `127.0.0.1` / `8080` |                                                                                                                          |
| `LOG_LEVEL`                                   | `info`               |                                                                                                                          |
| `TRUST_PROXY`                                 | `false`              | Trust `X-Forwarded-*` from a reverse proxy                                                                               |
| `NAMES_FOR`                                   | `members`            | `members`: only requests Caddy marks as logged in see names (needs `TRUST_PROXY`). `everyone`: no login, local use only. |
| `WEB_DIST`                                    | (unset)              | Built web app to serve. When unset, only the API is served.                                                              |
| `SYNC_STALE_HOURS`                            | `36`                 | `/api/health` reports `stale` after this                                                                                 |
| `FIELD_LAT`, `FIELD_LON`, `FIELD_ELEVATION_M` | from sync            | Only override together with the sync's values                                                                            |

## API

| Route                    | Returns                                                        |
| ------------------------ | -------------------------------------------------------------- |
| `GET /api/meta`          | Fleet, pilots, date bounds, counts, runways                    |
| `GET /api/flights`       | Flight metadata matching the filters                           |
| `GET /api/flights/:uuid` | One flight in full                                             |
| `GET/POST /api/traces`   | Concatenated binary trace payload (use POST for long id lists) |
| `GET /api/corridor`      | Percentile ribbon along an axis                                |
| `GET /api/gate`          | Distribution at a transect                                     |
| `GET /api/health`        | Sync freshness, database size, last run status                 |

All query parameters are validated with Zod.

## Deployment

The production host runs everything from one image (built from the root `Dockerfile`)
with [`compose.yaml`](compose.yaml):

- **api**: serves the API and the built web app on `127.0.0.1:8080`
- **caddy**: the only public listener (80/443), with automatic TLS. It checks the login
  (basic auth) and tells the API with the `X-Swgc-Member` header
- **sync** and **backup**: one-shot jobs in the `manual` profile

All services use host networking. The Oracle Cloud Ubuntu image rejects forwarded
traffic, so containers on a bridge network can't reach DNS or the internet.

The host checkout (e.g. `/opt/swgc`) needs these files, none of which are committed:

| File                     | Contents                                                    |
| ------------------------ | ----------------------------------------------------------- |
| `.env`                   | `SITE_ADDRESS=<hostname>`                                   |
| `sync.env`               | `GA_SCHEMA` and `GA_KEY` (mode 600)                         |
| `deploy/basicauth.caddy` | Caddy `basic_auth` block with a bcrypt hash                 |
| `data/`                  | Data directory, owned by uid 1000 (the image's `node` user) |

```sh
docker compose up -d --build           # build the image, start Caddy and the API
docker compose run --rm sync           # sync by hand
```

Caddy lets anonymous visitors in, so the API must be the one that anonymises them. When
deploying that change for the first time, rebuild the API **before** reloading Caddy, and never
roll the API back to an older version without restoring the old Caddyfile first.

Copy `deploy/swgc-sync.service` and `deploy/swgc-sync.timer` into systemd to back up
and then sync nightly at 03:00 UTC.

To change the login, generate a new hash with `caddy hash-password`, update
`deploy/basicauth.caddy`, and run `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`. Restarting the containers doesn't
pick up the change.
