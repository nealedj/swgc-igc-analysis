import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  axisFrame,
  gatePosition,
  runwayPath,
  type HistogramBin,
  type LngLat,
} from './analysis/geometry.ts';
import { Chips, EmptyStateView } from './components/Chips.tsx';
import { CorridorPanel } from './components/CorridorPanel.tsx';
import { Detail } from './components/Detail.tsx';
import { FilterPanel } from './components/FilterPanel.tsx';
import { FlightList } from './components/FlightList.tsx';
import { GatesPanel, type GateHover, type GateMeasure } from './components/GatesPanel.tsx';
import { ModeBar } from './components/ModeBar.tsx';
import { SceneControls } from './components/SceneControls.tsx';
import type { RasterView } from './density/raster.ts';
import { emptyState } from './filters/describe.ts';
import {
  BAND_HEX,
  BAND_INNER_ALPHA,
  BAND_OUTER_ALPHA,
  groupIndex,
  groupsFor,
  IMAGERY_ALPHA_CURVE,
  IMAGERY_MIN_ALPHA,
  INK,
  MAGENTA,
  MEDIAN_HEX,
  rampLut,
  rampStops,
  type Group,
} from './map/colours.ts';
import { MapView, type GateDot } from './map/MapView.tsx';
import { chooseMode, modeExplanation, type AutoMode, type ShownMode } from './map/modes.ts';
import type { TracePoint } from './map/tracePoint.ts';
import { useDensity, type DensityImage } from './map/useDensity.ts';
import { representatives, representativeWidth } from './scene/representatives.ts';
import {
  CURTAIN_MAX_TRACKS,
  formatExaggeration,
  REPRESENTATIVE_TRACKS,
  volumeTopAmslM,
  type CameraRequest,
  type CameraShotRequest,
} from './scene/scene.ts';
import {
  getJson,
  type CorridorResponse,
  type Flight,
  type GateResponse,
  type Meta,
} from './state/api.ts';
import {
  aircraftLabel,
  formatDistance,
  formatDuration,
  formatHeight,
  formatLocalTime,
  formatShortDate,
  launchLabel,
  toDisplayDatum,
  type Units,
} from './state/format.ts';
import { useFlights, useJson, useJsonAll, useMediaQuery, useUrlState } from './state/hooks.ts';
import { packTrace, type PackedPath } from './state/packTraces.ts';
import { lodForZoom, TraceStore } from './state/traces.ts';
import {
  apiQuery,
  corridorQuery,
  defaultFilters,
  gateQuery,
  isPresetAxis,
  latestSeason,
  MAX_GATES,
  loginUrl,
  segmentParam,
  type Filters,
  type LatLon,
  type Segment,
  type Ui,
  type View,
} from './state/url.ts';

type Tab = 'filters' | 'flights' | 'detail';
const SHEET_HEIGHTS = { peek: '132px', half: '48dvh', full: '88dvh' } as const;
type Sheet = keyof typeof SHEET_HEIGHTS;
const NEXT_SHEET: Record<Sheet, Sheet> = { peek: 'half', half: 'full', full: 'peek' };

export function App() {
  const { state, update, explicit } = useUrlState();
  const { filters, ui } = state;
  const isPhone = useMediaQuery('(max-width: 899px)');
  const store = useMemo(() => new TraceStore(), []);

  // ---- Reference data, then the landing defaults when the URL carries no filters.
  const [meta, setMeta] = useState<Meta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  useEffect(() => {
    getJson<Meta>('/api/meta')
      .then((m) => {
        if (!explicit) {
          update((s) => ({ ...s, filters: defaultFilters(latestSeason(m.dateBounds)) }));
        }
        setMeta(m);
      })
      .catch((e: unknown) => setMetaError((e as Error).message));
  }, [explicit, update]);

  // The server anonymises whatever we ask for unless the visitor is logged in.
  const canIdentify = meta?.access.names ?? false;
  const anonymise = !canIdentify || ui.anon;
  const toggleAnonymise = (): void => {
    if (canIdentify) patchUi({ anon: !ui.anon });
    // Leaves the app for the browser's login prompt, and comes back to this same view.
    else window.location.assign(loginUrl(state));
  };

  const patchFilters = useCallback(
    (patch: Partial<Filters>) => update((s) => ({ ...s, filters: { ...s.filters, ...patch } })),
    [update],
  );
  const patchUi = useCallback(
    (patch: Partial<Ui>) => update((s) => ({ ...s, ui: { ...s.ui, ...patch } })),
    [update],
  );

  // ---- Flights for the filters, and the display mode they call for.
  const flightsResult = useFlights(meta ? apiQuery(filters, anonymise) : null);
  const list = flightsResult.data;
  const flights = useMemo(() => list?.flights ?? [], [list]);
  const count = list?.total ?? 0;
  const lastAuto = useRef<AutoMode>('density');
  const auto = chooseMode(count, lastAuto.current);
  useEffect(() => {
    lastAuto.current = auto;
  }, [auto]);
  const shown: ShownMode = ui.mode === 'auto' ? auto : ui.mode;
  const analysis = shown === 'corridor' || shown === 'gates';
  // Corridor and gates are 2D analyses; traces and density can be shown in 3D.
  const is3d = ui.scene === '3d' && !analysis;

  // ---- Geometry at the level of detail the zoom needs. The corridor needs none: it is server-side.
  const [raster, setRaster] = useState<RasterView | null>(null);
  const onViewChange = useCallback(
    (view: View, r: RasterView) => {
      setRaster(r);
      update((s) => ({ ...s, ui: { ...s.ui, view } }));
    },
    [update],
  );
  const zoom = raster?.zoom ?? ui.view?.zoom ?? 11.5;
  const traced = useMemo(() => flights.filter((f) => f.trace), [flights]);
  const lod = lodForZoom(zoom, traced.length);
  const needTraces = shown !== 'corridor';
  const [paths, setPaths] = useState<PackedPath[]>([]);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [tracesLoading, setTracesLoading] = useState(false);
  useEffect(() => {
    const field = meta?.field;
    if (!meta || !field || !needTraces) return;
    const controller = new AbortController();
    setTracesLoading(true);
    store
      .load(
        traced.map((f) => ({ uuid: f.uuid, derivedAt: f.trace!.derivedAt })),
        lod,
        meta.definitions.maxTracesPerRequest,
        controller.signal,
      )
      .then((loaded) => {
        setTraceError(null);
        setPaths(
          traced.flatMap((f) => {
            const t = loaded.get(f.uuid);
            return t ? [packTrace(f.uuid, t, field)] : [];
          }),
        );
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setTraceError((e as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setTracesLoading(false);
      });
    return () => controller.abort();
  }, [meta, traced, lod, store, needTraces]);

  // ---- Colour groups and density (also the backdrop for placing gates).
  const byUuid = useMemo(() => new Map(flights.map((f) => [f.uuid, f])), [flights]);
  const groupDefs = useMemo(() => groupsFor(ui.colour), [ui.colour]);
  const groups = useMemo(
    () =>
      Uint8Array.from(paths, (p) => {
        const f = byUuid.get(p.uuid);
        return f ? groupIndex(f, ui.colour) : 0;
      }),
    [paths, byUuid, ui.colour],
  );
  const luts = useMemo(
    () =>
      groupDefs.map((_, i) =>
        ui.basemap === 'satellite'
          ? rampLut(rampStops(i), IMAGERY_MIN_ALPHA, IMAGERY_ALPHA_CURVE)
          : rampLut(rampStops(i)),
      ),
    [groupDefs, ui.basemap],
  );
  const densityImage = useDensity({
    enabled: !is3d && ((shown === 'density' && ui.density === 'accumulate') || shown === 'gates'),
    paths,
    groups,
    groupCount: groupDefs.length,
    origin: meta?.field ?? null,
    view: raster,
    luts,
  });

  // ---- 3D: density degrades to representative tracks; curtains only where they stay readable.
  const sample = useMemo(
    () =>
      is3d && shown === 'density' && meta?.field
        ? representatives(paths, groups, REPRESENTATIVE_TRACKS, meta.field.lat)
        : null,
    [is3d, shown, paths, groups, meta],
  );
  const reps = sample?.representatives ?? null;
  const scenePaths = useMemo(
    () => (reps ? reps.map((r) => paths[r.index]!) : paths),
    [reps, paths],
  );
  const sceneGroups = useMemo(
    () => (reps ? Uint8Array.from(reps, (r) => groups[r.index] ?? 0) : groups),
    [reps, groups],
  );
  const sceneWidths = useMemo(() => {
    if (!reps) return null;
    const most = reps[0]?.members.length ?? 1;
    return Float32Array.from(reps, (r) => representativeWidth(r.members.length, most));
  }, [reps]);
  const represents = useMemo(
    () => new Map<string, number>(reps?.map((r) => [paths[r.index]!.uuid, r.members.length]) ?? []),
    [reps, paths],
  );
  const pinnedPath = useMemo(() => paths.find((x) => x.uuid === ui.pin), [paths, ui.pin]);
  const curtainsFit = scenePaths.length <= CURTAIN_MAX_TRACKS;
  const curtained = useMemo(
    () => (!is3d || !ui.curtains ? [] : curtainsFit ? scenePaths : pinnedPath ? [pinnedPath] : []),
    [is3d, ui.curtains, curtainsFit, scenePaths, pinnedPath],
  );
  const curtainNote =
    is3d && ui.curtains && !curtainsFit
      ? `Curtains are drawn for up to ${CURTAIN_MAX_TRACKS} tracks and ${scenePaths.length} are shown: ${pinnedPath ? 'only the pinned flight has one.' : 'pin a flight to see its curtain.'}`
      : null;
  const sceneInfo = is3d
    ? { sampled: reps?.length ? reps.length : null, unusual: sample?.unusual.length ?? 0 }
    : null;

  // ---- Hover, pin, point picking, line drawing, phone sheet.
  const [tab, setTab] = useState<Tab>('flights');
  const [sheet, setSheet] = useState<Sheet>(() =>
    typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 899px)').matches
      ? 'peek'
      : 'half',
  );
  const [hover, setHover] = useState<{
    uuid: string;
    x: number;
    y: number;
    fromMap: boolean;
    /** The point of the trace under the pointer. */
    point: TracePoint | null;
  } | null>(null);
  const [fitTo, setFitTo] = useState<{
    key: number;
    bbox: [number, number, number, number];
  } | null>(null);
  const [picking, setPicking] = useState(false);
  const [drawing, setDrawing] = useState<'axis' | 'gate' | null>(null);
  const [pickingViewpoint, setPickingViewpoint] = useState(false);
  const [camera, setCamera] = useState<CameraRequest | null>(null);
  const shoot = useCallback(
    (req: CameraShotRequest) => setCamera((prev) => ({ ...req, key: (prev?.key ?? 0) + 1 })),
    [],
  );
  useEffect(() => {
    if (!is3d) setPickingViewpoint(false);
  }, [is3d]);

  const onMapHover = useCallback(
    (uuid: string | null, x: number, y: number, point: TracePoint | null) =>
      setHover(uuid ? { uuid, x, y, fromMap: true, point } : null),
    [],
  );
  const onListHover = useCallback(
    (uuid: string | null) =>
      setHover(uuid ? { uuid, x: 0, y: 0, fromMap: false, point: null } : null),
    [],
  );
  const pin = useCallback(
    (uuid: string | null, fit: boolean) => {
      update((s) => ({ ...s, ui: { ...s.ui, pin: uuid } }), { push: true });
      if (uuid && isPhone) setTab('detail');
      if (uuid && fit) {
        const p = paths.find((x) => x.uuid === uuid);
        if (p) setFitTo((prev) => ({ key: (prev?.key ?? 0) + 1, bbox: p.bbox }));
      }
    },
    [update, isPhone, paths],
  );
  const onPickPoint = useCallback(
    (p: LatLon) => {
      if (pickingViewpoint) {
        shoot({ shot: 'ground', at: p, preset: meta?.runways?.presets[0] ?? null });
        setPickingViewpoint(false);
        return;
      }
      patchFilters({ near: p });
      setPicking(false);
      if (isPhone) setSheet('half');
    },
    [patchFilters, isPhone, pickingViewpoint, shoot, meta],
  );

  // ---- Corridor (Mode B) and gates (Mode C), computed server-side.
  const presets = meta?.runways?.presets ?? [];
  // A saved link can name a runway the club does not use (the ends were once labelled 29/11).
  const knownAxis = ui.axis && (!isPresetAxis(ui.axis) || presets.some((r) => r.id === ui.axis));
  const axis = knownAxis ? ui.axis : (presets[0]?.id ?? null);
  const corridor = useJson<CorridorResponse>(
    meta && shown === 'corridor' && axis
      ? `/api/corridor?${corridorQuery(filters, ui, axis)}`
      : null,
  );
  const gateResults = useJsonAll<GateResponse>(
    meta && shown === 'gates'
      ? ui.gates.map((g) => `/api/gate?${gateQuery(filters, g, ui.pass)}`)
      : [],
  );
  const [corridorHover, setCorridorHover] = useState<number | null>(null);
  const [gateHover, setGateHover] = useState<GateHover | null>(null);
  useEffect(() => {
    if (analysis) return;
    setDrawing(null);
    setCorridorHover(null);
    setGateHover(null);
  }, [analysis]);

  const gateDots = useMemo<GateDot[]>(
    () =>
      shown !== 'gates'
        ? []
        : gateResults.flatMap((r, gate) => {
            const g = ui.gates[gate];
            if (!g || !r.data) return [];
            const frame = axisFrame(g);
            return r.data.crossings.map((c) => ({
              uuid: c.uuid,
              gate,
              position: gatePosition(frame, c.offsetM),
            }));
          }),
    [shown, gateResults, ui.gates],
  );
  // Each strip's measured centreline (curved where the strip curves), else its straight fit.
  const runwayLines = useMemo(
    () =>
      meta?.runways?.strips.map((s): LngLat[] =>
        s.path?.length ? s.path.map((q) => [q.lon, q.lat]) : runwayPath(s),
      ) ?? [],
    [meta],
  );

  const toggleDraw = useCallback(
    (kind: 'axis' | 'gate') => {
      setPicking(false);
      setDrawing((d) => (d === kind ? null : kind));
      if (isPhone) setSheet('peek');
    },
    [isPhone],
  );
  const onDrawSegment = useCallback(
    (s: Segment) => {
      if (drawing === 'axis') patchUi({ axis: segmentParam(s) });
      if (drawing === 'gate') {
        update((st) => ({
          ...st,
          ui: {
            ...st.ui,
            gates: [...st.ui.gates, { ...s, direction: 'any' as const }].slice(0, MAX_GATES),
          },
        }));
      }
      setDrawing(null);
      if (isPhone) setSheet('half');
    },
    [drawing, patchUi, update, isPhone],
  );
  /** A histogram bar: those flights, as individual traces, with Back returning to the gates. */
  const selectGateBin = useCallback(
    (gate: number, kind: GateMeasure, bin: HistogramBin) => {
      const g = ui.gates[gate];
      if (!g) return;
      const offset = kind === 'offset';
      update(
        (s) => ({
          filters: {
            ...s.filters,
            through: {
              ...g,
              pass: s.ui.pass,
              offsetMin: offset ? bin.minM : null,
              offsetMax: offset ? bin.maxM : null,
              heightMin: offset ? null : bin.minM,
              heightMax: offset ? null : bin.maxM,
            },
          },
          ui: { ...s.ui, mode: 'traces' },
        }),
        { push: true },
      );
      setGateHover(null);
      if (isPhone) setTab('flights');
    },
    [ui.gates, update, isPhone],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (drawing) setDrawing(null);
      else if (picking) setPicking(false);
      else if (pickingViewpoint) setPickingViewpoint(false);
      else if (ui.pin) pin(null, false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawing, picking, pickingViewpoint, ui.pin, pin]);

  const resetFilters = useCallback(
    () => patchFilters(defaultFilters(latestSeason(meta?.dateBounds ?? null))),
    [patchFilters, meta],
  );

  const empty =
    meta && list && !flightsResult.loading && count === 0
      ? emptyState(filters, meta, ui.units, ui.gates)
      : null;
  const hoverFlight = hover?.fromMap ? byUuid.get(hover.uuid) : undefined;
  const status =
    flightsResult.loading && !list
      ? 'Loading flights…'
      : modeExplanation(shown, count, ui.mode === 'auto' || analysis, sceneInfo);
  const fieldElevationM = meta?.field?.elevationM ?? 0;
  const sceneLegend: SceneLegend | null = is3d
    ? {
        exaggeration: ui.exaggeration,
        sampled: sample !== null,
        curtains: curtained.length > 0,
        volume: !filters.near
          ? null
          : filters.ceilingM === null
            ? 'Proximity radius (no ceiling set)'
            : `Proximity radius, up to ${formatHeight(filters.ceilingM, toDisplayDatum(filters.datum), ui.units)}`,
      }
    : null;
  const busy = flightsResult.loading
    ? 'Loading flights…'
    : shown === 'corridor' && corridor.loading
      ? 'Computing the corridor…'
      : shown === 'gates' && gateResults.some((r) => r.loading)
        ? 'Finding gate crossings…'
        : tracesLoading && needTraces
          ? 'Loading traces…'
          : null;

  const detail = ui.pin && meta && (
    <Detail
      uuid={ui.pin}
      anonymise={anonymise}
      units={ui.units}
      store={store}
      maxPerRequest={meta.definitions.maxTracesPerRequest}
      onClose={() => pin(null, false)}
    />
  );
  const analysisPanel =
    meta && shown === 'corridor' ? (
      <CorridorPanel
        meta={meta}
        ui={ui}
        units={ui.units}
        axis={axis}
        result={corridor}
        hover={corridorHover}
        onHover={setCorridorHover}
        onUi={patchUi}
        drawing={drawing === 'axis'}
        onToggleDraw={() => toggleDraw('axis')}
      />
    ) : meta && shown === 'gates' ? (
      <GatesPanel
        ui={ui}
        units={ui.units}
        results={gateResults}
        drawing={drawing === 'gate'}
        onToggleDraw={() => toggleDraw('gate')}
        onUi={patchUi}
        hover={gateHover}
        onHover={setGateHover}
        onSelect={selectGateBin}
      />
    ) : null;

  if (metaError) {
    return (
      <main className="empty" role="alert">
        <h1 style={{ margin: 0, fontSize: 20 }}>Cannot reach the flight data</h1>
        <p className="error">{metaError}</p>
        <p>Check that the API is running (pnpm api) and has synced data, then reload.</p>
      </main>
    );
  }

  return (
    <div
      className="app"
      data-sheet={isPhone ? sheet : undefined}
      style={isPhone ? ({ '--sheet-h': SHEET_HEIGHTS[sheet] } as CSSProperties) : undefined}
    >
      <aside className="panel" data-tab={tab} aria-label="Filters and flights">
        <button
          type="button"
          className="sheet-handle"
          aria-label={`Resize panel (currently ${sheet})`}
          onClick={() => setSheet(NEXT_SHEET[sheet])}
        />
        <header className="panel-head">
          <h1>SWGC traces</h1>
          <span className="spacer" />
          <div className="seg" role="group" aria-label="Height units">
            {(['ft', 'm'] as const).map((u) => (
              <button
                key={u}
                type="button"
                aria-pressed={ui.units === u}
                onClick={() => patchUi({ units: u })}
              >
                {u}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn"
            aria-pressed={anonymise}
            disabled={!meta}
            onClick={toggleAnonymise}
            title={
              canIdentify || !meta
                ? 'Replace pilot names with pseudonyms and hide private registrations'
                : 'Pilot names and private registrations are hidden. Log in to show them.'
            }
          >
            Anonymise
          </button>
        </header>
        <div className="panel-tabs" role="tablist" aria-label="Panel">
          {(['filters', 'flights', 'detail'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              disabled={t === 'detail' && !ui.pin && !analysis}
              onClick={() => {
                setTab(t);
                if (sheet === 'peek') setSheet('half');
              }}
            >
              {t === 'filters'
                ? 'Filters'
                : t === 'flights'
                  ? `Flights (${count.toLocaleString('en-GB')})`
                  : analysis
                    ? 'Analysis'
                    : 'Detail'}
            </button>
          ))}
        </div>

        <div className="filters">
          <ModeBar
            count={count}
            shown={shown}
            mode={ui.mode}
            density={ui.density}
            colour={ui.colour}
            loading={flightsResult.loading && !list}
            onMode={(mode) => {
              patchUi({ mode });
              if (isPhone && (mode === 'corridor' || mode === 'gates')) setTab('detail');
            }}
            onDensity={(density) => patchUi({ density })}
            onColour={(colour) => patchUi({ colour })}
            scene={sceneInfo}
          />
          <Chips
            filters={filters}
            meta={meta}
            units={ui.units}
            gates={ui.gates}
            onChange={patchFilters}
            onReset={resetFilters}
          />
          <FilterPanel
            filters={filters}
            meta={meta}
            units={ui.units}
            onChange={patchFilters}
            picking={picking}
            onTogglePicking={() => {
              setDrawing(null);
              setPickingViewpoint(false);
              setPicking((p) => !p);
              if (isPhone) setSheet('peek');
            }}
          />
        </div>

        <section className="list-region" aria-label="Flight list">
          <div className="list-head">
            <span className="label">Flights</span>
            <span className="num muted">{count.toLocaleString('en-GB')}</span>
            {list?.proximity && list.proximity.excludedUncalibrated > 0 && (
              <span className="muted" style={{ fontSize: 13 }}>
                · {list.proximity.excludedUncalibrated} uncalibrated not tested
              </span>
            )}
            {list?.through && list.through.excludedUncalibrated > 0 && (
              <span className="muted" style={{ fontSize: 13 }}>
                · {list.through.excludedUncalibrated} uncalibrated not tested
              </span>
            )}
          </div>
          {flightsResult.error && (
            <p className="error" style={{ padding: '0 12px' }}>
              {flightsResult.error.message}
            </p>
          )}
          {traceError && (
            <p className="error" style={{ padding: '0 12px' }}>
              Traces: {traceError}
            </p>
          )}
          {empty ? (
            <EmptyStateView state={empty} onChange={patchFilters} />
          ) : (
            <FlightList
              flights={flights}
              units={ui.units}
              colour={ui.colour}
              hovered={hover?.uuid ?? null}
              pinned={ui.pin}
              onHover={onListHover}
              onPin={(uuid) => pin(uuid, true)}
              rowHeight={isCoarse() ? 60 : 52}
            />
          )}
        </section>

        <div className="detail-region">{isPhone && (analysisPanel ?? detail)}</div>
      </aside>

      <main className="map" aria-label="Map">
        <MapView
          field={meta?.field ?? null}
          runways={runwayLines}
          paths={shown === 'corridor' ? [] : is3d ? scenePaths : paths}
          groups={is3d ? sceneGroups : groups}
          groupHex={groupDefs.map((g) => g.hex)}
          shown={shown}
          density={ui.density}
          densityImage={densityImage}
          hovered={hover?.uuid ?? null}
          pinned={ui.pin}
          near={filters.near}
          radiusM={filters.radiusM}
          picking={picking || pickingViewpoint}
          corridor={shown === 'corridor' ? corridor.data : null}
          corridorHover={corridorHover}
          onCorridorHover={setCorridorHover}
          gates={shown === 'gates' ? ui.gates : []}
          gateDots={gateDots}
          gateHighlight={gateHover}
          drawing={drawing}
          onDrawSegment={onDrawSegment}
          initialView={ui.view}
          fitTo={fitTo}
          onHover={onMapHover}
          onPin={(uuid) => pin(uuid, false)}
          onPickPoint={onPickPoint}
          onViewChange={onViewChange}
          scene={is3d ? '3d' : '2d'}
          exaggeration={ui.exaggeration}
          fieldElevationM={fieldElevationM}
          curtained={curtained}
          widths={is3d ? sceneWidths : null}
          volumeTopM={volumeTopAmslM(filters.ceilingM, filters.datum, fieldElevationM)}
          camera={camera}
          basemap={ui.basemap}
        />
        {isPhone && (
          <div className="map-status" role="status">
            {status}
          </div>
        )}
        {picking && (
          <div className="map-hint">Click the map to place the point · Esc to cancel</div>
        )}
        {drawing && (
          <div className="map-hint">
            Click the start (A), then the end (B) of the {drawing === 'gate' ? 'gate' : 'line'} ·
            Esc to cancel
          </div>
        )}
        {pickingViewpoint && (
          <div className="map-hint">
            Click where you are standing · Esc to cancel
            {filters.near && (
              <>
                {' · '}
                <button
                  type="button"
                  className="btn link"
                  onClick={() => filters.near && onPickPoint(filters.near)}
                >
                  stand at the proximity point
                </button>
              </>
            )}
          </div>
        )}
        <SceneControls
          scene={is3d ? '3d' : '2d'}
          wants3d={ui.scene === '3d'}
          available={!analysis}
          exaggeration={ui.exaggeration}
          curtains={ui.curtains}
          curtainNote={curtainNote}
          presets={presets}
          pickingViewpoint={pickingViewpoint}
          basemap={ui.basemap}
          onBasemap={(basemap) => patchUi({ basemap })}
          onScene={(scene) => patchUi({ scene })}
          onExaggeration={(exaggeration) => patchUi({ exaggeration })}
          onCurtains={(curtains) => patchUi({ curtains })}
          onOverhead={() => shoot({ shot: 'overhead' })}
          onApproach={(preset) => shoot({ shot: 'approach', preset })}
          onToggleGroundView={() => {
            setPicking(false);
            setPickingViewpoint((v) => !v);
            if (isPhone) setSheet('peek');
          }}
        />
        {busy && !isPhone && (
          <div className="map-status" role="status">
            {busy}
          </div>
        )}
        <Legend
          shown={shown}
          density={ui.density}
          groups={groupDefs}
          image={densityImage}
          scene={sceneLegend}
        />
        {hoverFlight && hover && (
          <Tooltip
            flight={hoverFlight}
            x={hover.x}
            y={hover.y}
            units={ui.units}
            represents={represents.get(hover.uuid) ?? 1}
            point={hover.point}
          />
        )}
      </main>

      {!isPhone && (analysisPanel || ui.pin) && (
        <aside className="drawer" aria-label={analysisPanel ? 'Analysis' : 'Flight detail'}>
          {analysisPanel ?? detail}
        </aside>
      )}
    </div>
  );
}

function isCoarse(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

interface SceneLegend {
  exaggeration: number;
  /** Density drawn as representative tracks. */
  sampled: boolean;
  curtains: boolean;
  /** The proximity volume's label, when a point is set. */
  volume: string | null;
}

function Legend(props: {
  shown: ShownMode;
  density: string;
  groups: Group[];
  image: DensityImage | null;
  scene: SceneLegend | null;
}) {
  const s = props.scene;
  if (s) {
    return (
      <div className="map-legend" aria-label="Map key">
        {props.groups.map((g) => (
          <div key={g.label}>
            <span className="swatch" style={{ background: g.hex, height: 3 }} aria-hidden="true" />
            {g.label}
          </div>
        ))}
        {s.sampled && <div className="muted">Wider track: stands for more flights</div>}
        {s.curtains && (
          <div>
            <span className="fill" style={{ background: BAND_HEX, opacity: 0.3 }} />
            Curtain down to the ground
          </div>
        )}
        <div>
          <span className="swatch" style={{ background: MAGENTA, height: 3 }} aria-hidden="true" />
          Pinned flight
        </div>
        {s.volume && (
          <div>
            <span className="fill" style={{ background: MAGENTA, opacity: 0.25 }} />
            {s.volume}
          </div>
        )}
        <div className={s.exaggeration === 1 ? 'muted' : 'exaggerated'}>
          {s.exaggeration === 1
            ? 'Heights true to scale'
            : `Heights exaggerated ${formatExaggeration(s.exaggeration)}`}
        </div>
      </div>
    );
  }
  if (props.shown === 'corridor') {
    return (
      <div className="map-legend" aria-label="Map key">
        <div>
          <span className="fill" style={{ background: BAND_HEX, opacity: BAND_OUTER_ALPHA }} />
          Middle 90% of flights
        </div>
        <div>
          <span className="fill" style={{ background: BAND_HEX, opacity: BAND_INNER_ALPHA }} />
          Middle 50%
        </div>
        <div>
          <span className="swatch" style={{ background: MEDIAN_HEX, height: 2 }} />
          Median path
        </div>
        <div>
          <span className="swatch" style={{ background: INK, height: 1 }} />
          Axis
        </div>
      </div>
    );
  }
  const accumulated =
    (props.shown === 'density' && props.density === 'accumulate') || props.shown === 'gates';
  return (
    <div className="map-legend" aria-label="Map key">
      {props.groups.map((g, i) =>
        accumulated ? (
          <div key={g.label} className="ramp">
            <span style={{ minWidth: 76 }}>{g.label}</span>
            <span className="num">1</span>
            <span
              className="bar"
              style={{ background: `linear-gradient(to right, ${rampStops(i).join(', ')})` }}
              aria-hidden="true"
            />
            <span className="num">
              {props.image ? `${props.image.caps[i] ?? 2}+` : '…'} flights
            </span>
          </div>
        ) : (
          <div key={g.label}>
            <span className="swatch" style={{ background: g.hex, height: 3 }} aria-hidden="true" />
            {g.label}
          </div>
        ),
      )}
      {props.shown === 'gates' ? (
        <>
          <div>
            <span className="dot" style={{ background: INK }} aria-hidden="true" />
            Gate crossing
          </div>
          <div>
            <span className="dot" style={{ background: MAGENTA }} aria-hidden="true" />
            In the chosen bar
          </div>
        </>
      ) : (
        <div>
          <span className="swatch" style={{ background: MAGENTA, height: 3 }} aria-hidden="true" />
          Pinned flight
        </div>
      )}
    </div>
  );
}

function Tooltip({
  flight: f,
  x,
  y,
  units,
  represents,
  point,
}: {
  flight: Flight;
  x: number;
  y: number;
  units: Units;
  /** Flights this track stands for, when it represents a cluster in 3D. */
  represents: number;
  /** The point of the trace under the pointer. */
  point: TracePoint | null;
}) {
  const t = f.trace;
  return (
    <div className="tooltip" style={{ left: x + 14, top: y + 14 }} role="tooltip">
      <strong>{aircraftLabel(f)}</strong>{' '}
      <span className="muted">{f.aircraft?.type ?? f.typeRaw ?? ''}</span>
      <dl>
        {point && (
          <>
            <dt>Here</dt>
            <dd className="here">
              {point.altAglFieldM !== null
                ? `${formatHeight(point.altAglFieldM, 'aal', units)} · `
                : ''}
              {formatHeight(point.altAmslM, 'amsl', units)}
            </dd>
            <dt>At</dt>
            <dd>{formatLocalTime(point.tEpochS)}</dd>
          </>
        )}
        <dt>Date</dt>
        <dd>
          {formatShortDate(f.date)} {f.startTime ?? ''}–{f.landTime ?? ''} (
          {formatDuration(f.durationMin)})
        </dd>
        <dt>P1</dt>
        <dd>{f.p1?.name ?? '—'}</dd>
        <dt>Launch</dt>
        <dd>{launchLabel(f.launchMethod)}</dd>
        {represents > 1 && (
          <>
            <dt>Stands for</dt>
            <dd>{represents} flights with a similar track</dd>
          </>
        )}
        {t && (
          <>
            <dt>Max</dt>
            <dd>
              {t.calibrated ? `${formatHeight(t.maxAltAglFieldM, 'aal', units)} · ` : ''}
              {formatHeight(t.maxAltAmslM, 'amsl', units)}
            </dd>
          </>
        )}
        {f.approach && (
          <>
            <dt>Closest</dt>
            <dd>{formatDistance(f.approach.distM)}</dd>
          </>
        )}
        {f.crossing && (
          <>
            <dt>Gate</dt>
            <dd>
              {f.crossing.offsetM >= 0 ? '+' : '−'}
              {formatDistance(Math.abs(f.crossing.offsetM))} from centre ·{' '}
              {formatHeight(f.crossing.altAglFieldM, 'aal', units)}
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}
