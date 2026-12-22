# SWGC IGC Analysis — project brief

## 1. What this is

A self-hosted tool for South Wales Gliding Club that syncs flight records and IGC
traces from gliding.app, stores them locally, and lets a member explore them on a
map — in 2D over OpenStreetMap and in 3D over terrain — with filtering by aircraft
class, registration, pilot, and training status.

The motivating use case is approach-path analysis: understanding where club traffic
actually flies relative to the ground, particularly on the circuit and approach at
Usk. A previous ad-hoc analysis of ~1,600 traces from the 2026 season established
that this data supports real conclusions; this project turns that one-off pipeline
into something the club can keep using.

**Primary user:** a club member with an interest in the data. Not a public site.
**Scale:** ~1,000–2,000 flights per season, ~2,500 fixes per flight. Small data by
any modern standard, but large enough that naive rendering will fail.

---

## 2. Stack and constraints

| Decision | Choice | Why |
|---|---|---|
| Language | TypeScript, strict mode, Node 22 LTS | Required by the brief |
| Repo | pnpm workspaces monorepo | Shared IGC/geo code between sync, API and web |
| Database | SQLite via `better-sqlite3`, WAL mode | Single small VM, no separate DB process |
| Schema/queries | Drizzle ORM + drizzle-kit migrations | Type-safe schema, plain SQL underneath |
| API server | Fastify | Small, fast, first-class TS types |
| Frontend | React + Vite | Familiar, fast dev loop |
| Map | MapLibre GL JS | WebGL, free, OSM raster and terrain support, no API key |
| Rendering | deck.gl, interleaved with MapLibre | Required to draw thousands of paths at frame rate |
| Validation | Zod | Config, API params, and API response parsing |
| Tests | Vitest | Fast, TS-native |
| Runtime | Docker Compose on Oracle Cloud Always Free | Required by the brief |
| TLS / proxy | Caddy | Automatic Let's Encrypt, one-line config |

Do not add a heavyweight GIS stack. There is no PostGIS, no SpatiaLite. All geometry
is small-area and can be done in plain TypeScript with a local ENU projection.

### Suggested layout

```
swgc-igc-analysis/
├── packages/
│   ├── core/        # IGC parsing, geo maths, altitude calibration, shared types.
│   │                #   Pure functions, no I/O, no DB. Heavily unit-tested.
│   ├── db/          # Drizzle schema, migrations, typed query helpers
│   ├── sync/        # gliding.app client + sync CLI (one-shot process)
│   ├── api/         # Fastify server; serves JSON + binary traces + built web assets
│   └── web/         # React + Vite + MapLibre + deck.gl
├── docker/
│   ├── Dockerfile.api
│   ├── Dockerfile.sync
│   └── Caddyfile
├── docker-compose.yml
└── data/            # bind-mounted volume: sqlite db, raw igc, derived blobs
```

---

## 3. Data source: the gliding.app API

This section is hard-won. Most of it cannot be inferred from the API's own
responses, and getting any of it wrong fails **silently** rather than loudly.

### Endpoints

Base: `https://admin.gliding.app/club/{schema}/api/` where schema is `swgc`.

Auth is a single header — **`X-API-KEY`**, not `Authorization: Bearer`.
Also send `Accept: application/json`.

| Endpoint | Returns |
|---|---|
| `club.json` | Club metadata incl. `airfield_altitude` (units not stated — see §6) |
| `aircraft.json` | Full fleet |
| `accounts.json` | Active members |
| `accounts.json?inactive=1` | Inactive members — **must** be fetched too, or some P2 and PIC references resolve to nothing |
| `flights.json?year=YYYY` | Flights for a calendar year, wrapped as `{"flights": [...]}` |

Response shape is inconsistent across endpoints — some return a bare array, some a
wrapper object. Write one `unwrapRows(payload, key)` helper and use it everywhere.

### Error classification

A blocked network path and a bad API key **both return HTTP 403**. Status code alone
cannot distinguish them. If running behind an egress proxy, the proxy sets an
`x-deny-reason` header and the API does not — check that header first. `404` means
the club schema is wrong, regardless of key validity. Build this into the client as
a `classifyResponse()` function so failures are diagnosed once, in one place.

Do a cheap preflight (`club.json`) before any bulk fetch.

### Flight record fields

Field names are Dutch. The ones that matter:

| Field | Meaning | Notes |
|---|---|---|
| `uuid` | Flight UUID | Use as the primary key |
| `id` | Integer flight id | |
| `datum` | Date | |
| `kist_id` | Aircraft id | **Null on ~57 of the 2026 records** |
| `registratie` | Registration | Sometimes `"G VENC"` with a space |
| `type` | Free-text aircraft type | Dirty — `"Discus T"` and `"Discus bT"` are the same airframe |
| `igc` | Storage key for the trace | Empty string when no trace |
| `starttijd` / `landingstijd` | Launch / land time | |
| `vluchtduur` | Duration in minutes | |
| `gezagvoerder_naam` | P1 / PIC name | Free text; ~12% unattributed in 2026 |
| `tweede_inzittende_naam` | P2 name | |
| `start_methode` | Launch method | `sleep` = aerotow, `lier` = winch |
| `is_fis` | Instructional flight flag — **verify this** | See §7 |
| `vertrek_vliegveld` | Departure site | Needed to exclude away flights |
| `is_deleted` | Soft-delete flag | Filter these out |

### Joining flights to aircraft — three tiers, all needed

1. `kist_id` against `aircraft.json` `id`.
2. Fall back to normalised registration — uppercase, spaces replaced with hyphens.
   An id-only join silently drops the ~57 null-`kist_id` records.
3. Fall back to substring rules on the free-text `type` field, for visiting and
   privately-based aircraft that are not in the club fleet at all (135 records in
   2026, 37 of them with traces). These fly the same circuit and should not be
   dropped.

Log anything that still fails to match **and has a trace**. Silent drops are the
failure mode to design against.

### Do not trust the API's own classification fields

- `configuration` is populated for 8 of 39 aircraft.
- `pilots` (seat count) is **wrong** for at least the SZD Junior (G-CKHN) and the
  K8 (G-CLUG) — both single-seaters recorded as 2 seats.

Class and seat count must come from a curated fleet table in the repo, with the API
values retained only as a cross-check. Include an `pnpm fleet:audit` command that
prints the table alongside API values and flags every disagreement, so fleet drift
surfaces when someone adds an aircraft.

### Where the IGC files actually live

The `igc` field holds a storage key like `igc/<flight-uuid>/<name>.igc`. The files
are **not** served from `admin.gliding.app`, and **not** from `storage.gliding.app`.
They are on the app's S3 media bucket:

```
https://zweefapp.s3.amazonaws.com/media/ + <igc path>
```

This URL needs no authentication — which is why the sync splits cleanly into an
authenticated index stage and an unauthenticated download stage.

**The trap:** `storage.gliding.app` answers *every* unknown path with **HTTP 200**
and a **2,652-byte single-page-app shell**. A naive downloader records these as
successes and the corruption only surfaces much later as parse failures. Validate
every payload before writing:

```ts
const SPA_SHELL_BYTES = 2652;
function isIgc(buf: Buffer): boolean {
  if (buf.byteLength === SPA_SHELL_BYTES) return false;
  const first = buf[0];
  return first === 0x41 /* 'A' manufacturer */ || first === 0x48 /* 'H' header */;
}
```

Store the SHA-256 of every accepted file so re-downloads and corruption are
detectable.

### Coverage

As of August 2026, traces existed for the 2026 season only (1,633 files). Earlier
years have flight records but empty `igc` fields. Design the sync to handle that
gracefully rather than treating it as an error.

---

## 4. Data model

Keep raw `.igc` files on disk. Keep queryable metadata in SQLite. Keep a compact
derived binary per trace on disk for fast serving. Do **not** put millions of
individual fix rows in SQLite — nothing queries them row-wise, and it makes the
database ten times larger for no benefit.

```
aircraft(id, registration, registration_raw, type, class, seats, is_club, is_visitor)
   class: 'glider' | 'tug' | 'motorglider'

pilot(id, display_name, normalised_name, is_instructor)
   -- free-text names need normalisation and an alias table; the same person
   -- appears as "Dave Neale" and "David Neale"

pilot_alias(pilot_id, alias)

flight(
  uuid PK, gliding_app_id, date, aircraft_id, registration_raw, type_raw,
  p1_pilot_id, p2_pilot_id, p1_name_raw, p2_name_raw,
  launch_method, departure_site, start_time, land_time, duration_min,
  is_fis, is_training, is_training_override, is_deleted,
  igc_key, igc_sha256, igc_bytes, igc_status,
  synced_at
)

trace(
  flight_uuid PK, fix_count, first_fix_utc, last_fix_utc,
  bbox_min_lat, bbox_min_lon, bbox_max_lat, bbox_max_lon,
  max_alt_amsl_m, min_alt_amsl_m,
  ground_datum_m, datum_method, geoid_sep_m,
  logger_interval_median_s, parse_status, parse_warnings
)

sync_run(id, started_at, finished_at, years, records_seen, flights_upserted,
         files_downloaded, files_rejected, errors_json)
```

Index `flight` on `date`, `aircraft_id`, `p1_pilot_id`, `is_training`,
`launch_method`. Those five carry every filter in §8.

### Derived trace format

Per flight, precompute four levels of detail using Douglas–Peucker in metres
(suggested tolerances: 5 m, 20 m, 80 m, 300 m) and write a compact binary:

```
data/derived/<uuid>.l0.bin … .l3.bin

header:  magic | version | fixCount | firstUtc | bbox
arrays:  Int32   lat  (deg × 1e7)
         Int32   lon  (deg × 1e7)
         Int16   altAmslM
         Uint16  tDeltaS   (seconds since previous fix)
```

Gzip on disk; serve with `Content-Encoding: gzip`. Full resolution for the whole
season is roughly 25 MB; L2 is a couple of MB. The client decodes into
`Float32Array`s that go straight into deck.gl without an intermediate object graph.

**Never serve GeoJSON for bulk traces.** GeoJSON for 900 flights is tens of
megabytes of JSON parsing on the main thread and will make the UI unusable.

---

## 5. The sync job

One-shot process, not a daemon. Run it from host cron via
`docker compose run --rm sync`. A one-shot container that exits with a status code
is far easier to reason about and to alert on than an in-process scheduler.

Stages:

1. **Preflight** — `club.json`. Fails fast on network, schema or key problems.
2. **Reference data** — aircraft, active accounts, inactive accounts. Upsert.
3. **Index** — `flights.json?year=YYYY` for the target years. Default to the current
   year *and* the previous year; do not silently default to "this year" alone, or a
   January run produces an empty result rather than an error. Upsert by `uuid`.
4. **Download** — for each flight with a non-empty `igc` key and no valid local file:
   fetch, validate (§3), write to `data/igc/<year>/<uuid>_<name>.igc`, record SHA-256.
   Skip anything already present with a matching hash. Small delay between requests.
5. **Derive** — parse any trace whose `parse_status` is unset or whose hash changed;
   compute the altitude datum, the summary row, and the four LOD blobs.
6. **Audit** — write a `sync_run` row. Exit non-zero on any unexpected failure.

Every stage must be idempotent and resumable. A run interrupted at 600 of 954 files
must pick up where it stopped.

Credentials come from the environment (`GA_SCHEMA`, `GA_KEY`) only — never from
argv, never logged, never echoed in error messages. Validate their presence at
startup with Zod and fail with a clear message naming what is missing.

---

## 6. IGC parsing and altitude — get this right first

Everything downstream is a consequence of the altitude handling, so treat
`packages/core` as the part of the project that deserves the most care.

**Parsing.** Only B records matter. Fixed-width fields: time at 1–7, latitude at
7–15, longitude at 15–24, fix validity at 24, pressure altitude at 25–30, GNSS
altitude at 30–35. Reject fixes where validity is `V` (2D fix, no usable altitude).
Handle midnight rollover by adding 86,400 s whenever time jumps backwards by more
than 12 hours. Read as latin-1; loggers emit non-UTF-8 bytes in header records.

**Neither recorded altitude is height above ground.**

- Pressure altitude is on the 1013.25 hPa ISA datum, not QNH. On a 1030 hPa day it
  reads about 460 ft low; on a 990 hPa day about 630 ft high.
- GNSS altitude is normally WGS84 ellipsoidal height. Geoid separation in South
  Wales is roughly +50 m, so raw GNSS overreads AMSL by about 165 ft.

Both errors are near-constant within a flight. Two corrections, and the project
should implement both and record which was used:

1. **Per-flight self-calibration.** Take fixes recorded within 300 m of the airfield
   reference, and use the 10th percentile of their altitude as that flight's ground
   datum. Robust to the climb-out portion still inside the radius. Gives height
   above **airfield level**, measured rather than assumed. Flights with fewer than
   about five on-field fixes cannot be calibrated this way — mark them and exclude
   them from height statistics rather than guessing.
2. **Geoid correction.** Apply an EGM96 separation lookup to convert ellipsoidal
   GNSS height to AMSL. Needed for the 3D view, where tracks must sit correctly on
   terrain.

Store both `alt_amsl_m` and `alt_agl_field_m` in the derived blob, and expose the
choice in the UI. Label every height in the interface with its datum. A height with
an unstated datum is a number that will eventually be quoted at a committee meeting
and be wrong by 150 ft.

**Interpolate along segments, never between fix points.** A glider on approach at
55 kt covers about 28 m between 1 Hz fixes, and many club loggers record at 4 s
intervals — about 110 m. Any closest-approach or gate-crossing calculation must
solve for the closest point on each segment, not test the fixes.

**Resample by distance before any density aggregation.** Fixes are time-sampled, so
a thermalling glider contributes an order of magnitude more points per metre of
track than one cruising. Feeding raw fixes into a heatmap produces a map of where
aircraft flew *slowly*, not where they flew. Resample to fixed along-track spacing
(say 10 m) first. This is the single easiest way to produce a confidently wrong
picture.

---

## 7. Training vs non-training

The brief needs this filter, and the data does not cleanly provide it.

Candidate signals, in rough order of reliability:

- `is_fis` on the flight record. **Verify what this actually means** before relying
  on it — write a probe that cross-tabulates `is_fis` against aircraft seat count,
  P2 presence and known instructor names, and check the result against a period
  David can verify by hand.
- Two-seat aircraft with a named P2 where P1 is on the instructor roster.
- Launch method and duration as weak supporting signals.

Implement it as: a documented rule function in `core`, a derived `flight.is_training`
column written at sync time, and a `flight.is_training_override` column that a human
can set and that the sync never clobbers. Surface the rule's confidence in the UI
rather than presenting a guess as fact.

---

## 8. The rendering problem

This is the hardest part of the project and the place where a default approach will
produce something that looks impressive in a screenshot and tells you nothing.

The core difficulty: 900 circuit traces at a single airfield are almost the same
line. Drawing them as 900 coloured polylines produces an opaque mat. Drawing them
with transparency produces a grey smear. Neither shows the thing that matters —
where the *middle* of the distribution is, and how wide the spread is.

Build **four display modes** with automatic selection by result-set size and a
manual override.

### Mode A — Density (default above ~50 traces)

All traces resampled by distance, rendered as thin lines with additive blending, or
via an accumulation buffer with a colour ramp. Overlapping paths accumulate; the
modal path emerges as a bright core with the spread visible as a halo.

- Per-line alpha scaled to the count: roughly `clamp(3 / n, 0.02, 0.5)`.
- Offer a true accumulation render (draw to an offscreen target, apply a perceptually
  uniform ramp) as well as naive additive blending — additive saturates and hides
  the difference between 50 and 500 overlaps.
- Colour-by-attribute still works here: split into a small number of sub-layers by
  height band or launch method with distinguishable ramps.

### Mode B — Corridor (the analytical view)

The mode that actually answers approach-path questions.

Given a reference axis — runway centreline by default, or a line the user draws —
project every trace into along-track / cross-track coordinates, bin by along-track
distance, and compute percentiles of cross-track offset and of height within each
bin. Render as:

- A filled ribbon on the map showing the p5–p95 lateral envelope, with the median
  as a centreline and p25–p75 as a darker band.
- A linked vertical profile chart showing the same percentiles of height against
  along-track distance.

This scales to any number of traces, is legible at a glance, and is the form a
safety discussion can actually use. It is also the view that most directly
generalises the earlier cottage work.

### Mode C — Gates

The user places transects across the track. At each gate, show the distribution of
lateral offset and of height as a histogram or violin, with counts. Clicking a bin
selects the flights in it and switches to Mode D. Gates are the natural tool for
"how close does traffic pass this point, and how low".

### Mode D — Individual traces (auto below ~30)

Distinct colours from a categorical palette, hover tooltip with flight identity,
click to pin, per-trace vertical profile in a side panel, and a keyboard-navigable
list synced with the map.

### Supporting mechanisms

**Clustering by shape.** A useful middle ground between density and spaghetti.
Resample each trace to 64 equally-spaced points in local ENU, flatten, reduce with
PCA to around 10 dimensions, and cluster with k-means. Draw one representative per
cluster with stroke width proportional to membership, and let the user expand a
cluster into Mode D. This is fast enough for thousands of traces in the browser and
separates, for example, left-hand from right-hand circuits without being told about
them.

**Level of detail.** Request the LOD appropriate to the current zoom. Never ship
full-resolution geometry for a whole season to render at airfield-overview zoom.

**Temporal.** A date-range brush over the whole result set, and a play control that
animates a single day using deck.gl's `TripsLayer`. Animation is worth building for
one day of operations; it is not a substitute for the aggregate views.

**Explicit rule:** the mode selector shows why the current mode was chosen
("showing density — 412 flights match"), and switching to individual traces above
the threshold warns rather than silently rendering an unreadable mat.

---

## 9. 3D view

Same deck.gl scene, MapLibre pitched, terrain enabled.

- **Terrain:** AWS Terrain Tiles (`terrarium` encoding) are open data and need no
  key. MapLibre supports the encoding natively via a `raster-dem` source.
- **Tracks:** `PathLayer` with true 3D positions (lon, lat, AMSL metres), depth
  testing on so tracks are correctly occluded by hills.
- **Curtains:** a translucent extruded ribbon dropped from each track to the ground
  reads far better than a floating line for judging approach profiles. Make it
  toggleable — it is excellent for one to ten tracks and unusable for a hundred.
- **Vertical exaggeration** slider, 1× to 5×, clearly labelled with its current
  value. Exaggeration off by default.
- **Camera presets:** overhead, along the approach centreline at circuit height, and
  a ground-level view from a chosen point (the "what does it look like from this
  house" view).
- Density mode in 3D should degrade to a limited sample of representative tracks
  rather than trying to blend thousands of lines in a depth-tested scene.

---

## 10. Filters

Applied server-side to produce a flight-id set, then client-side for instant
re-filtering within a loaded set.

- Aircraft class: glider / tug / motorglider (multi-select)
- Registration (multi-select, with search)
- Pilot: P1, with a toggle to include flights where the person was P2
- Training vs non-training vs all
- Date range
- Launch method: aerotow / winch
- Departure site (to exclude away flights)
- Derived ranges: duration, maximum height, and "passes within N metres of a point"

The last one is worth building as a first-class filter: pick a point on the map, set
a radius and a height ceiling, and get the flights that qualify. That single control
reproduces the whole of the earlier cottage analysis as an interactive query.

Filter state belongs in the URL so a view can be linked to someone else.

---

## 11. API surface

```
GET  /api/meta                      fleet, pilots, date bounds, counts
GET  /api/flights?<filters>         flight metadata rows (JSON)
GET  /api/flights/:uuid             one flight, full detail
GET  /api/traces?ids=…&lod=2        concatenated binary trace payload
GET  /api/corridor?<filters>&axis=… precomputed percentile ribbon (JSON)
GET  /api/gate?<filters>&gate=…     distribution at one transect (JSON)
GET  /api/health                    sync freshness, db size, last run status
```

Validate all query params with Zod. Cap the trace endpoint's id count and return a
clear error rather than attempting a 2,000-trace response. Corridor and gate
computation happens server-side — it is cheap, and it keeps the client from needing
full-resolution geometry.

---

## 12. Frontend character

The subject is a gliding club's operational data, and the visual language should
come from that world rather than from a generic analytics template. Aeronautical
charting has a strong, specific vocabulary — restrained ground tones so the data
reads on top, magenta and blue as the traditional aeronautical information colours,
thin precise linework, and legible data at small sizes. That is a better starting
point than a dashboard kit, and it is specific to this brief.

A few things worth holding to:

- The map is the interface. Chrome around it should be quiet and get out of the way.
  Resist chopping the controls into a grid of identical rounded cards.
- Every height and distance carries its datum and units where it is displayed. This
  is a safety tool; an unlabelled number is a defect.
- Empty and filtered-to-nothing states say what to change, not "no results found".
- One family or two for type, chosen deliberately. Tabular figures for any column of
  numbers.
- Build to the quality floor without announcing it: keyboard focus visible, reduced
  motion respected, usable on a phone in the clubhouse.

Read `/mnt/skills/public/frontend-design/SKILL.md` (or the equivalent guidance) before
committing to a palette and type scale, and write the design plan down before
building it.

---

## 13. Deployment — Oracle Cloud Always Free

**Instance:** `VM.Standard.A1.Flex`, Ampere ARM, Ubuntu 24.04 LTS. The free
allotment is up to 4 OCPU and 24 GB RAM, which is far more than this needs. Take all
of it; it costs nothing.

**Gotchas that will otherwise consume an afternoon each:**

1. **ARM64 images.** Everything must build for `linux/arm64`. `better-sqlite3` is a
   native module and needs `python3`, `make` and `g++` in a builder stage. Build on
   the instance itself, or use `docker buildx` with the correct platform — an x86
   image will simply not start.
2. **Two firewalls.** Opening 80/443 in the OCI security list is only half the job.
   Oracle's Ubuntu images ship with restrictive local `iptables` rules that also need
   the ports opened and persisted with `netfilter-persistent`.
3. **A1 capacity.** "Out of host capacity" on instance creation is common. Retry, or
   try a different availability domain.

**Compose services:**

- `caddy` — TLS termination and reverse proxy, ports 80/443.
- `api` — Fastify, serves the built web assets and the API. Internal port only.
- `sync` — one-shot, `profiles: ["manual"]`, invoked by host cron:
  `0 3 * * * cd /opt/swgc && docker compose run --rm sync --years 2026`

**Storage:** a single bind-mounted `./data` directory holding `sqlite/swgc.db`,
`igc/` and `derived/`. SQLite must live on local block storage — never a network
mount, where WAL locking misbehaves. A season is on the order of a few hundred
megabytes; the free tier gives 200 GB.

**Backups:** nightly `sqlite3 .backup` with a short retention, plus a copy of the
fleet table and any manual overrides, which are the only things not reconstructible
from the API.

---

## 14. Access and privacy

Flight tracks joined to named pilots are personal data, and the club is the
controller. Two things follow:

- **Names are not public.** Without a login (Caddy basic auth) the API only serves
  anonymised data: no pilot names, private registrations or gliding.app ids.
  Better: a small session login with per-member accounts, so access can be revoked.
- **Aggregate by default.** Per-pilot breakdowns should be a deliberate selection,
  not the landing view, and there should be an anonymisation toggle that replaces
  names with stable pseudonyms for anything shown to a wider audience.

This matters practically as well as legally. A tool that reads as approach-path
design will be used; a tool that reads as individual monitoring will not be
tolerated, and the club will lose the data.

---

## 15. Testing

The earlier ad-hoc analysis was caught out by two bugs that unit tests on synthetic
fixtures would have found immediately. Build the fixtures first.

- **Synthetic IGC generator** in `core`, producing traces with known geometry: a
  straight line at a known lateral offset and height; an overflight whose closest
  approach deliberately falls *between* two fixes; a trace with a known constant
  altitude bias; a trace that never comes near the point at all.
- **Assertions:** the offset trace returns its known offset; the interpolated one
  returns ~0 m at the right time; the biased one is corrected by calibration; the
  distant one returns nothing.
- **The ground-proximity trap:** at Usk the airfield itself sits within a few hundred
  metres of points of interest, so an aircraft parked on the grid satisfies a naive
  proximity test at 0 ft. Every proximity query needs a position-plus-height
  definition of "airborne", and there must be a test for it.
- **The SPA shell:** a golden fixture of the 2,652-byte payload, asserting the
  validator rejects it.
- **Parser:** midnight rollover, `V` fixes, malformed B records, non-UTF-8 headers.

---

## 16. Milestones

1. **Core.** IGC parser, geo maths, altitude calibration, synthetic fixtures, full
   test suite. No I/O. Nothing else starts until this is green.
2. **Sync.** API client with error classification, fleet table and audit command,
   three-tier join, download with validation, derived blobs, SQLite schema. Verify
   against a full 2026 season and confirm nothing with a trace is unmatched.
3. **API.** Fastify, filters, binary trace endpoint, health endpoint.
4. **2D map.** MapLibre + deck.gl, Mode D and Mode A, filter panel, URL state.
5. **Analysis modes.** Corridor and gates, server-side, with linked charts.
6. **3D.** Terrain, 3D paths, curtains, camera presets.
7. **Deploy.** ARM64 images, Compose, Caddy, cron, backups, auth.

Ship 1–4 as a usable tool before starting 5. A working map with correct altitudes
is worth more than a half-finished corridor view.

---

## 17. Open questions

Answer these before or during milestone 2 — several change the schema.

1. Does `is_fis` actually mean instructional flight? Needs validation against a
   period that can be checked by hand.
2. What is the airfield's elevation AMSL, in metres, confirmed? `club.json` reports
   `airfield_altitude` as 26.0 with no stated units.
3. Include the tug, or gliders and motorgliders only? The brief says all three
   classes, which is right, but the tug flies 3–4× the movements of any glider and
   will dominate any unfiltered density view. Default the filter accordingly.
4. How many seasons should be retained once gliding.app has more than 2026?
5. Who gets accounts, and should pilot names be visible to all of them?
6. Is there a domain name for it, or does Caddy get an IP and a self-signed cert?
7. Should the club's own instructor roster be maintained in the repo, or imported
   from somewhere?