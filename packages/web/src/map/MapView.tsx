import { COORDINATE_SYSTEM, type Layer, type PickingInfo } from '@deck.gl/core';
import {
  BitmapLayer,
  ColumnLayer,
  PathLayer,
  ScatterplotLayer,
  SolidPolygonLayer,
} from '@deck.gl/layers';
import { MapboxOverlay, type MapboxOverlayProps } from '@deck.gl/mapbox';
import {
  LngLat as MapLngLat,
  type RasterDEMSourceSpecification,
  type RasterSourceSpecification,
  type SkySpecification,
  type StyleSpecification,
} from 'maplibre-gl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MapGL, {
  AttributionControl,
  Marker,
  NavigationControl,
  ScaleControl,
  useControl,
  type MapRef,
} from 'react-map-gl/maplibre';
import {
  binQuads,
  crossSection,
  medianPaths,
  ribbonPolygons,
  segmentPath,
  type BinQuad,
  type LngLat,
} from '../analysis/geometry.ts';
import type { RasterView } from '../density/raster.ts';
import {
  approachShot,
  curtainGeometry,
  DEFAULT_PITCH_3D,
  exaggerationMatrix,
  groundShot,
  MAX_PITCH_3D,
  TERRAIN_ATTRIBUTION,
  TERRAIN_TILES,
  type CameraRequest,
  type CameraShot,
  type CurtainGeometry,
} from '../scene/scene.ts';
import type { CorridorResponse } from '../state/api.ts';
import { prefersReducedMotion } from '../state/hooks.ts';
import type { PackedPath } from '../state/packTraces.ts';
import type { Basemap, DensityKind, Gate, LatLon, SceneDim, Segment, View } from '../state/url.ts';
import {
  BAND_HEX,
  BAND_INNER_ALPHA,
  BAND_OUTER_ALPHA,
  BLUE,
  hexToRgb,
  INK,
  MAGENTA,
  MEDIAN_HEX,
  PAPER,
} from './colours.ts';
import { additiveAlpha, type ShownMode } from './modes.ts';
import { nearestTracePoint, type TracePoint } from './tracePoint.ts';
import type { DensityImage } from './useDensity.ts';

/** A pale chart sky, fading into the paper at the horizon, for pitched and ground views. */
const SKY: SkySpecification = {
  'sky-color': '#dfe7ee',
  'horizon-color': PAPER,
  'fog-color': PAPER,
  'sky-horizon-blend': 0.6,
  'horizon-fog-blend': 0.7,
  'fog-ground-blend': 0.85,
  'atmosphere-blend': 0,
};

/**
 * The OpenStreetMap layer's paint for each map basemap. The chart washes it back so traces
 * and density read on top; the map keeps OSM's colours for finding ground features.
 */
const OSM_PAINT = {
  chart: {
    'raster-saturation': -0.85,
    'raster-contrast': -0.15,
    'raster-brightness-min': 0.12,
    'raster-opacity': 0.92,
  },
  map: {
    'raster-saturation': -0.1,
    'raster-contrast': 0,
    'raster-brightness-min': 0,
    'raster-opacity': 1,
  },
} as const;

/**
 * Esri World Imagery: sharp enough at the field to show parked gliders, hedgerows and single
 * buildings, none of which OpenStreetMap has mapped around Usk. Lightly washed so the blue
 * traces and the density ramp still read on it.
 */
const SATELLITE: RasterSourceSpecification = {
  type: 'raster',
  tiles: [
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  ],
  tileSize: 256,
  // Native resolution here ends at 18; closer in, z19 tiles are only upsampled.
  maxzoom: 18,
  attribution: 'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
};

/** Terrain heights for 3D. Terrain and hillshade each get a source, as MapLibre advises. */
const DEM: RasterDEMSourceSpecification = {
  type: 'raster-dem',
  tiles: [TERRAIN_TILES],
  encoding: 'terrarium',
  tileSize: 256,
  maxzoom: 15,
  attribution: TERRAIN_ATTRIBUTION,
};

/**
 * OpenStreetMap raster, desaturated and softened so the traces read on top; in 3D, a light
 * hillshade so relief reads. The style never changes after load: 3D turns terrain and hillshade
 * on through the map itself, because in MapLibre 5 a style diff that touches terrain fails and
 * rebuilds the whole style mid-frame. The DEM sources fetch nothing while unused.
 */
const MAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    },
    satellite: SATELLITE,
    terrain: DEM,
    hillshade: { ...DEM },
  },
  layers: [
    { id: 'paper', type: 'background', paint: { 'background-color': PAPER } },
    {
      id: 'osm',
      type: 'raster',
      source: 'osm',
      paint: { ...OSM_PAINT.chart },
    },
    {
      id: 'satellite',
      type: 'raster',
      source: 'satellite',
      layout: { visibility: 'none' },
      paint: { 'raster-saturation': -0.25, 'raster-brightness-min': 0.1, 'raster-contrast': -0.05 },
    },
    {
      id: 'hillshade',
      type: 'hillshade',
      source: 'hillshade',
      layout: { visibility: 'none' },
      paint: {
        'hillshade-exaggeration': 0.35,
        'hillshade-shadow-color': '#3d4852',
        'hillshade-accent-color': '#3d4852',
        'hillshade-highlight-color': 'rgba(255, 255, 255, 0.35)',
      },
    },
  ],
  sky: SKY,
};

/** The marker on the point of a trace under the pointer. */
const HOVER_POINT = {
  radiusUnits: 'pixels',
  getRadius: 4.5,
  getFillColor: [248, 247, 241, 255],
  stroked: true,
  getLineColor: [24, 32, 41, 255],
  lineWidthUnits: 'pixels',
  getLineWidth: 2,
} as const;

/** Without a ceiling, the proximity cylinder is drawn this far above the field (and says so). */
const OPEN_VOLUME_AAL_M = 600;

/**
 * Overlap accumulation for a light basemap: multiplicative blending (dst × src), with each line's
 * colour pre-mixed towards white by its alpha. Every overlap darkens, the way additive blending
 * brightens on a dark map; plain additive blending would saturate a light chart to white.
 */
const MULTIPLY_BLEND = {
  blend: true,
  blendColorOperation: 'add',
  blendColorSrcFactor: 'dst',
  blendColorDstFactor: 'zero',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'zero',
  blendAlphaDstFactor: 'one',
  depthWriteEnabled: false,
  depthCompare: 'always',
} as const;

type Rgba = [number, number, number, number];
const rgba = (hex: string, alpha: number): Rgba => [...hexToRgb(hex), alpha] as Rgba;

/**
 * Deck attaches to the map's own WebGL context. React StrictMode (development only) mounts the
 * control twice in a row, so two Decks attach to that context concurrently; without
 * `_reuseDevices` the second throws "WebGL context already attached to device" and nothing draws.
 */
const DEVICE_PROPS = { _reuseDevices: true } as const;

function DeckOverlay(props: MapboxOverlayProps) {
  const overlay = useControl<MapboxOverlay>(
    () => new MapboxOverlay({ ...props, deviceProps: DEVICE_PROPS }),
  );
  overlay.setProps({ ...props, deviceProps: DEVICE_PROPS });
  return null;
}

/** One gate crossing, placed on its gate. */
export interface GateDot {
  uuid: string;
  gate: number;
  position: LngLat;
}

export interface MapViewProps {
  field: LatLon | null;
  /** Each measured runway strip's rolled length, drawn for reference. */
  runways: readonly LngLat[][];
  paths: readonly PackedPath[];
  groups: Uint8Array;
  groupHex: readonly string[];
  shown: ShownMode;
  density: DensityKind;
  densityImage: DensityImage | null;
  hovered: string | null;
  pinned: string | null;
  near: LatLon | null;
  radiusM: number;
  picking: boolean;
  corridor: CorridorResponse | null;
  corridorHover: number | null;
  onCorridorHover: (index: number | null) => void;
  gates: readonly Gate[];
  gateDots: readonly GateDot[];
  gateHighlight: { gate: number; uuids: ReadonlySet<string> } | null;
  /** Two clicks draw a segment A→B. */
  drawing: 'axis' | 'gate' | null;
  onDrawSegment: (s: Segment) => void;
  initialView: View | null;
  fitTo: { key: number; bbox: [number, number, number, number] } | null;
  /** The flight under the pointer, and the point of its trace nearest it (traces only). */
  onHover: (uuid: string | null, x: number, y: number, point: TracePoint | null) => void;
  onPin: (uuid: string | null) => void;
  onPickPoint: (p: LatLon) => void;
  onViewChange: (view: View, raster: RasterView) => void;
  /** 2D map, or the pitched 3D scene with terrain. */
  scene: SceneDim;
  exaggeration: number;
  /** Field elevation, metres amsl: the runway's height in 3D. */
  fieldElevationM: number;
  /** 3D: the tracks that get a curtain. */
  curtained: readonly PackedPath[];
  /** 3D: stroke width per path, by index into `paths`; null for the standard width. */
  widths: Float32Array | null;
  /** 3D: top of the proximity volume, metres amsl; null when no ceiling is set. */
  volumeTopM: number | null;
  camera: CameraRequest | null;
  basemap: Basemap;
}

export function MapView(p: MapViewProps) {
  const mapRef = useRef<MapRef>(null);
  const { onViewChange } = p;
  const [draft, setDraft] = useState<{ a: LatLon; cursor: LatLon } | null>(null);
  const [hoverPoint, setHoverPoint] = useState<TracePoint | null>(null);
  useEffect(() => {
    if (!p.drawing) setDraft(null);
  }, [p.drawing]);

  const emitView = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const c = map.getCenter();
    const zoom = map.getZoom();
    const el = map.getContainer();
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    onViewChange(
      { lat: c.lat, lon: c.lng, zoom, pitch: map.getPitch(), bearing: map.getBearing() },
      {
        width: Math.round(el.clientWidth * pixelRatio),
        height: Math.round(el.clientHeight * pixelRatio),
        pixelRatio,
        lon: c.lng,
        lat: c.lat,
        zoom,
      },
    );
  }, [onViewChange]);

  useEffect(() => {
    if (!p.fitTo || !mapRef.current) return;
    const [w, s, e, n] = p.fitTo.bbox;
    mapRef.current.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: 60, maxZoom: 14, duration: prefersReducedMotion() ? 0 : 500 },
    );
  }, [p.fitTo]);

  // Entering 3D tilts the map; leaving it lays the map flat and north up again.
  const is3d = p.scene === '3d';
  const lastScene = useRef(p.scene);
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map || lastScene.current === p.scene) return;
    lastScene.current = p.scene;
    map.setCenterClampedToGround(true);
    if (p.scene === '3d') {
      map.easeTo({ pitch: DEFAULT_PITCH_3D, duration: prefersReducedMotion() ? 0 : 600 });
    } else {
      // At once: an animation would be cut short by the 2D pitch limit, leaving the map turned.
      map.jumpTo({ pitch: 0, bearing: 0 });
    }
  }, [p.scene]);

  // Terrain and hillshade, switched on the map itself (see MAP_STYLE) once the style has loaded.
  const [styleReady, setStyleReady] = useState(false);
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map || !styleReady) return;
    map.setTerrain(is3d ? { source: 'terrain', exaggeration: p.exaggeration } : null);
  }, [styleReady, is3d, p.exaggeration]);

  // The basemap, likewise. Imagery carries its own shading, so the hillshade is for the maps.
  const { basemap } = p;
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map || !styleReady) return;
    const satellite = basemap === 'satellite';
    map.setLayoutProperty('satellite', 'visibility', satellite ? 'visible' : 'none');
    map.setLayoutProperty('osm', 'visibility', satellite ? 'none' : 'visible');
    if (!satellite) {
      for (const [name, value] of Object.entries(OSM_PAINT[basemap])) {
        map.setPaintProperty('osm', name, value);
      }
    }
    map.setLayoutProperty('hillshade', 'visibility', is3d && !satellite ? 'visible' : 'none');
  }, [styleReady, is3d, basemap]);

  // Camera presets. Heights are scaled by the exaggeration, as the terrain and tracks are.
  const { camera, exaggeration, fieldElevationM, field } = p;
  const cameraKey = useRef(0);
  cameraKey.current = camera?.key ?? 0;
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map || !camera || !field) return;
    const duration = prefersReducedMotion() ? 0 : 1200;
    if (camera.shot === 'overhead') {
      map.setCenterClampedToGround(true);
      map.easeTo({ pitch: 0, bearing: 0, duration });
      return;
    }
    const k = exaggeration;
    const aim = (shot: CameraShot) =>
      map.calculateCameraOptionsFromTo(
        new MapLngLat(shot.from.lon, shot.from.lat),
        shot.fromAltM * k,
        new MapLngLat(shot.to.lon, shot.to.lat),
        shot.toAltM * k,
      );
    if (camera.shot === 'approach') {
      map.setCenterClampedToGround(true);
      const shot = approachShot(camera.preset, fieldElevationM);
      map.easeTo({ ...aim(shot), duration });
      return;
    }

    // Ground view: a cut, not an animation. While easing, MapLibre pulls the view centre down
    // to the terrain, which buries a standing eye; unclamped, the centre stays where it is put.
    const { at, preset, key } = camera;
    const stand = (groundM: number): void => {
      map.setCenterClampedToGround(false);
      map.jumpTo(aim(groundShot(at, groundM, field, fieldElevationM, preset)));
    };
    // The terrain under the viewpoint, from whatever tiles are loaded (often coarse: 16 m out
    // on the live data), or the field elevation; set again once finer tiles have loaded.
    const groundAt = (): number | null => {
      const g = map.queryTerrainElevation(new MapLngLat(at.lon, at.lat));
      return g === null ? null : g / k;
    };
    const first = groundAt() ?? fieldElevationM;
    stand(first);
    map.once('idle', () => {
      const refined = groundAt();
      if (cameraKey.current !== key || map.isMoving() || refined === null) return;
      if (Math.abs(refined - first) > 0.5) stand(refined);
    });
    // A request runs once, when it is made, not again when the exaggeration changes.
  }, [camera]); // eslint-disable-line react-hooks/exhaustive-deps

  const rgb = useMemo(() => p.groupHex.map(hexToRgb), [p.groupHex]);
  const byId = useMemo(() => new Map(p.paths.map((x) => [x.uuid, x])), [p.paths]);
  const groupByPath = useMemo(
    () => new Map(p.paths.map((x, i) => [x, p.groups[i] ?? 0])),
    [p.paths, p.groups],
  );
  const corridorGeometry = useMemo(
    () =>
      p.corridor && {
        axis: segmentPath(p.corridor.axis),
        outer: ribbonPolygons(p.corridor, 'outer'),
        inner: ribbonPolygons(p.corridor, 'inner'),
        median: medianPaths(p.corridor),
        quads: binQuads(p.corridor),
      },
    [p.corridor],
  );

  const curtains = useMemo(
    () =>
      is3d && p.curtained.length
        ? curtainGeometry(p.curtained, (path) =>
            path.uuid === p.pinned
              ? rgba(MAGENTA, 60)
              : ([...(rgb[groupByPath.get(path) ?? 0] ?? rgb[0] ?? [0, 0, 0]), 46] as Rgba),
          )
        : null,
    [is3d, p.curtained, p.pinned, rgb, groupByPath],
  );

  const layers = useMemo(() => {
    if (!p.field) return [];
    const origin: [number, number, number] = [p.field.lon, p.field.lat, 0];
    if (is3d) {
      const hovered = p.hovered && p.hovered !== p.pinned ? byId.get(p.hovered) : undefined;
      return sceneLayers({
        origin,
        exaggeration: p.exaggeration,
        fieldElevationM: p.fieldElevationM,
        runways: p.runways,
        paths: p.paths,
        widths: p.widths,
        rgb,
        groupByPath,
        curtains,
        hovered,
        pinned: p.pinned ? byId.get(p.pinned) : undefined,
        near: p.near,
        radiusM: p.radiusM,
        volumeTopM: p.volumeTopM,
        halo: p.basemap === 'satellite',
        hoverPoint,
      });
    }
    const common = {
      coordinateSystem: COORDINATE_SYSTEM.LNGLAT_OFFSETS,
      coordinateOrigin: origin,
      positionFormat: 'XY' as const,
      _pathType: 'open' as const,
      getPath: (d: PackedPath) => d.path,
      widthUnits: 'pixels' as const,
    };
    const line = { getPath: (d: LngLat[]) => d, widthUnits: 'pixels' as const };
    const out: Layer[] = [];

    const accumulated =
      (p.shown === 'density' && p.density === 'accumulate') || p.shown === 'gates';
    if (accumulated && p.densityImage) {
      out.push(
        new BitmapLayer({
          id: 'density-accumulated',
          image: p.densityImage.image,
          bounds: p.densityImage.bounds,
          opacity: p.shown === 'gates' ? 0.7 : 1,
        }),
      );
    }
    if (p.runways.length) {
      out.push(
        new PathLayer<LngLat[]>({
          ...line,
          id: 'runway',
          data: p.runways as LngLat[][],
          getColor: rgba(INK, 90),
          getWidth: 6,
        }),
      );
    }
    if (p.shown === 'density' && p.density === 'additive') {
      const a = additiveAlpha(p.paths.length);
      // Multiplying darkens towards black, which vanishes into imagery: there, plain alpha.
      const imagery = p.basemap === 'satellite';
      const tint = rgb.map((c) => c.map((v) => Math.round(255 - (255 - v) * a)));
      out.push(
        new PathLayer<PackedPath>({
          ...common,
          id: 'density-additive',
          data: p.paths as PackedPath[],
          getColor: (d) => {
            const g = groupByPath.get(d) ?? 0;
            return (imagery ? [...rgb[g]!, Math.round(255 * a)] : [...tint[g]!, 255]) as Rgba;
          },
          getWidth: 1,
          parameters: imagery ? { depthWriteEnabled: false } : MULTIPLY_BLEND,
          updateTriggers: { getColor: [tint, groupByPath, imagery] },
        }),
      );
    }
    if (p.shown === 'traces' && p.basemap === 'satellite') {
      // A pale edge keeps thin traces legible over dark, busy imagery.
      out.push(
        new PathLayer<PackedPath>({
          ...common,
          id: 'traces-halo',
          data: p.paths as PackedPath[],
          getColor: rgba(PAPER, 150),
          getWidth: 3.75,
        }),
      );
    }
    if (p.shown === 'traces') {
      out.push(
        new PathLayer<PackedPath>({
          ...common,
          id: 'traces',
          data: p.paths as PackedPath[],
          getColor: (d) => [...rgb[groupByPath.get(d) ?? 0]!, 235] as Rgba,
          getWidth: 1.75,
          pickable: true,
          updateTriggers: { getColor: [rgb, groupByPath] },
        }),
      );
    }
    const hovered = p.hovered && p.hovered !== p.pinned ? byId.get(p.hovered) : undefined;
    if (hovered && p.shown === 'traces') {
      out.push(
        new PathLayer<PackedPath>({
          ...common,
          id: 'hovered',
          data: [hovered],
          getColor: rgba(INK, 255),
          getWidth: 3,
        }),
      );
    }
    const pinned = p.pinned && p.shown !== 'corridor' ? byId.get(p.pinned) : undefined;
    if (pinned) {
      out.push(
        new PathLayer<PackedPath>({
          ...common,
          id: 'pinned-halo',
          data: [pinned],
          getColor: rgba(PAPER, 230),
          getWidth: 6,
        }),
        new PathLayer<PackedPath>({
          ...common,
          id: 'pinned',
          data: [pinned],
          getColor: rgba(MAGENTA, 255),
          getWidth: 3,
        }),
      );
    }
    if (hoverPoint && p.shown === 'traces') {
      out.push(
        new ScatterplotLayer<TracePoint>({
          ...HOVER_POINT,
          id: 'hover-point',
          data: [hoverPoint],
          getPosition: (d) => [d.lon, d.lat],
        }),
      );
    }

    if (corridorGeometry) {
      out.push(
        new PathLayer<LngLat[]>({
          ...line,
          id: 'corridor-axis',
          data: [corridorGeometry.axis],
          getColor: rgba(INK, 150),
          getWidth: 1,
        }),
        new SolidPolygonLayer<LngLat[]>({
          id: 'corridor-outer',
          data: corridorGeometry.outer,
          getPolygon: (d) => d,
          getFillColor: rgba(BAND_HEX, Math.round(255 * BAND_OUTER_ALPHA)),
        }),
        new SolidPolygonLayer<LngLat[]>({
          id: 'corridor-inner',
          data: corridorGeometry.inner,
          getPolygon: (d) => d,
          getFillColor: rgba(BAND_HEX, Math.round(255 * BAND_INNER_ALPHA)),
        }),
        new PathLayer<LngLat[]>({
          ...line,
          id: 'corridor-median',
          data: corridorGeometry.median,
          getColor: rgba(MEDIAN_HEX, 255),
          getWidth: 2,
        }),
        // Invisible hover targets, one per bin across the full corridor width.
        new SolidPolygonLayer<BinQuad>({
          id: 'corridor-bins',
          data: corridorGeometry.quads,
          getPolygon: (d) => d.polygon,
          getFillColor: [0, 0, 0, 1],
          pickable: true,
        }),
      );
      const section =
        p.corridor && p.corridorHover !== null ? crossSection(p.corridor, p.corridorHover) : null;
      if (section) {
        out.push(
          new PathLayer<LngLat[]>({
            ...line,
            id: 'corridor-section',
            data: [section],
            getColor: rgba(INK, 255),
            getWidth: 2.5,
          }),
        );
      }
    }

    if (p.gates.length) {
      out.push(
        new PathLayer<Gate>({
          id: 'gates-halo',
          data: p.gates as Gate[],
          getPath: (g) => segmentPath(g),
          getColor: rgba(PAPER, 230),
          getWidth: 6,
          widthUnits: 'pixels',
        }),
        new PathLayer<Gate>({
          id: 'gates',
          data: p.gates as Gate[],
          getPath: (g) => segmentPath(g),
          getColor: rgba(INK, 255),
          getWidth: 2.5,
          widthUnits: 'pixels',
        }),
      );
    }
    if (p.gateDots.length) {
      out.push(
        new ScatterplotLayer<GateDot>({
          id: 'gate-dots',
          data: p.gateDots as GateDot[],
          getPosition: (d) => d.position,
          radiusUnits: 'pixels',
          getRadius: 2.5,
          getFillColor: rgba(INK, 150),
        }),
      );
      const h = p.gateHighlight;
      if (h) {
        out.push(
          new ScatterplotLayer<GateDot>({
            id: 'gate-dots-highlight',
            data: p.gateDots.filter((d) => d.gate === h.gate && h.uuids.has(d.uuid)),
            getPosition: (d) => d.position,
            radiusUnits: 'pixels',
            getRadius: 4,
            getFillColor: rgba(MAGENTA, 255),
            stroked: true,
            getLineColor: rgba(PAPER, 255),
            lineWidthUnits: 'pixels',
            getLineWidth: 1,
          }),
        );
      }
    }

    if (p.near) {
      const m = hexToRgb(MAGENTA);
      out.push(
        new ScatterplotLayer<LatLon>({
          id: 'near-radius',
          data: [p.near],
          getPosition: (d) => [d.lon, d.lat],
          radiusUnits: 'meters',
          getRadius: p.radiusM,
          stroked: true,
          filled: true,
          getFillColor: [...m, 20] as Rgba,
          getLineColor: [...m, 255] as Rgba,
          lineWidthUnits: 'pixels',
          getLineWidth: 1.5,
          updateTriggers: { getRadius: p.radiusM },
        }),
        new ScatterplotLayer<LatLon>({
          id: 'near-point',
          data: [p.near],
          getPosition: (d) => [d.lon, d.lat],
          radiusUnits: 'pixels',
          getRadius: 4,
          getFillColor: [...m, 255] as Rgba,
          stroked: true,
          getLineColor: rgba(PAPER, 255),
          lineWidthUnits: 'pixels',
          getLineWidth: 1.5,
        }),
      );
    }

    if (draft) {
      out.push(
        new PathLayer<LngLat[]>({
          ...line,
          id: 'draft-line',
          data: [
            [
              [draft.a.lon, draft.a.lat],
              [draft.cursor.lon, draft.cursor.lat],
            ],
          ],
          getColor: rgba(BLUE, 255),
          getWidth: 2,
        }),
        new ScatterplotLayer<LatLon>({
          id: 'draft-start',
          data: [draft.a],
          getPosition: (d) => [d.lon, d.lat],
          radiusUnits: 'pixels',
          getRadius: 4,
          getFillColor: rgba(BLUE, 255),
        }),
      );
    }
    return out;
  }, [
    p.field,
    p.runways,
    p.shown,
    p.density,
    p.densityImage,
    p.paths,
    p.hovered,
    p.pinned,
    p.near,
    p.radiusM,
    p.corridor,
    p.corridorHover,
    p.gates,
    p.gateDots,
    p.gateHighlight,
    corridorGeometry,
    draft,
    rgb,
    byId,
    groupByPath,
    is3d,
    curtains,
    p.exaggeration,
    p.fieldElevationM,
    p.widths,
    p.volumeTopM,
    p.basemap,
    hoverPoint,
  ]);

  const { onHover, onPin, onCorridorHover, picking, drawing } = p;
  const deckHover = useCallback(
    (info: PickingInfo) => {
      if (info.layer?.id === 'corridor-bins') {
        onCorridorHover((info.object as BinQuad | undefined)?.index ?? null);
        return;
      }
      onCorridorHover(null);
      const path = info.object as PackedPath | undefined;
      const id = info.layer?.id;
      const viewport = info.viewport;
      // The point of the trace under the pointer, found on screen so a 3D view picks the track
      // itself rather than the ground beneath it.
      const point =
        path && field && viewport && (id === 'traces' || id === 'traces-3d')
          ? nearestTracePoint(
              path,
              field,
              [info.x, info.y],
              (q) => viewport.project(q),
              is3d ? exaggeration : null,
            )
          : null;
      setHoverPoint(point);
      onHover(path?.uuid ?? null, info.x, info.y, point);
    },
    [onHover, onCorridorHover, field, is3d, exaggeration],
  );
  const deckClick = useCallback(
    (info: PickingInfo) => {
      const id = info.layer?.id;
      if (picking || drawing || (id !== 'traces' && id !== 'traces-3d')) return;
      const uuid = (info.object as PackedPath | undefined)?.uuid;
      if (uuid) onPin(uuid);
    },
    [onPin, picking, drawing],
  );

  const initial = p.initialView ?? {
    ...(p.field
      ? { lat: p.field.lat, lon: p.field.lon, zoom: 11.5 }
      : { lat: 51.72, lon: -2.85, zoom: 10 }),
    pitch: is3d ? DEFAULT_PITCH_3D : 0,
    bearing: 0,
  };
  const labelled: Array<{ key: string; text: string; at: LatLon }> = [
    ...(p.corridor && !p.corridor.axis.id
      ? [
          { key: 'axis-a', text: 'A', at: p.corridor.axis.a },
          { key: 'axis-b', text: 'B', at: p.corridor.axis.b },
        ]
      : []),
    ...p.gates.flatMap((g, i) => [
      { key: `g${i}-a`, text: `A${i + 1}`, at: g.a },
      { key: `g${i}-b`, text: `B${i + 1}`, at: g.b },
    ]),
  ];

  return (
    <MapGL
      ref={mapRef}
      initialViewState={{
        latitude: initial.lat,
        longitude: initial.lon,
        zoom: initial.zoom,
        pitch: is3d ? initial.pitch : 0,
        bearing: is3d ? initial.bearing : 0,
      }}
      mapStyle={MAP_STYLE}
      style={{ position: 'absolute', inset: 0 }}
      dragRotate={is3d}
      pitchWithRotate={is3d}
      touchPitch={is3d}
      maxPitch={is3d ? MAX_PITCH_3D : 0}
      attributionControl={false}
      cursor={
        picking || drawing ? 'crosshair' : p.hovered && p.shown === 'traces' ? 'pointer' : 'grab'
      }
      onLoad={() => {
        setStyleReady(true);
        emitView();
      }}
      onMoveEnd={emitView}
      onResize={emitView}
      onMouseMove={(e) => {
        if (drawing && draft)
          setDraft({ ...draft, cursor: { lat: e.lngLat.lat, lon: e.lngLat.lng } });
      }}
      onClick={(e) => {
        const pt = { lat: e.lngLat.lat, lon: e.lngLat.lng };
        if (drawing) {
          if (!draft) setDraft({ a: pt, cursor: pt });
          else if (pt.lat !== draft.a.lat || pt.lon !== draft.a.lon) {
            p.onDrawSegment({ a: draft.a, b: pt });
            setDraft(null);
          }
          return;
        }
        if (picking) p.onPickPoint(pt);
      }}
    >
      <DeckOverlay interleaved layers={layers} onHover={deckHover} onClick={deckClick} />
      {p.field && (
        <Marker longitude={p.field.lon} latitude={p.field.lat} anchor="center">
          <svg
            className="aerodrome"
            width="22"
            height="22"
            viewBox="0 0 22 22"
            role="img"
            aria-label="Airfield reference point"
          >
            <circle cx="11" cy="11" r="6" fill="none" stroke={BLUE} strokeWidth="2" />
            <path d="M11 1v4M11 17v4M1 11h4M17 11h4" stroke={BLUE} strokeWidth="2" />
          </svg>
        </Marker>
      )}
      {labelled.map((l) => (
        <Marker
          key={l.key}
          longitude={l.at.lon}
          latitude={l.at.lat}
          anchor="bottom"
          offset={[0, -6]}
        >
          <span className="map-label">{l.text}</span>
        </Marker>
      ))}
      <NavigationControl
        key={is3d ? 'nav-3d' : 'nav-2d'}
        position="top-right"
        showCompass={is3d}
        visualizePitch={is3d}
      />
      <ScaleControl position="bottom-right" unit="metric" />
      <AttributionControl position="bottom-right" compact={false} />
    </MapGL>
  );
}

/**
 * The 3D scene's layers. Positions are `[Δlon, Δlat, metres amsl]` from the airfield, heights
 * scaled by the exaggeration through the model matrix (as MapLibre scales the terrain), and
 * everything is depth-tested against the terrain, so hills hide what is behind them.
 */
function sceneLayers(o: {
  origin: [number, number, number];
  exaggeration: number;
  fieldElevationM: number;
  runways: readonly LngLat[][];
  paths: readonly PackedPath[];
  widths: Float32Array | null;
  rgb: ReadonlyArray<readonly [number, number, number]>;
  groupByPath: ReadonlyMap<PackedPath, number>;
  curtains: CurtainGeometry | null;
  hovered: PackedPath | undefined;
  pinned: PackedPath | undefined;
  near: LatLon | null;
  radiusM: number;
  volumeTopM: number | null;
  /** A pale edge under the tracks, for imagery. */
  halo: boolean;
  hoverPoint: TracePoint | null;
}): Layer[] {
  const k = o.exaggeration;
  const offsets = {
    coordinateSystem: COORDINATE_SYSTEM.LNGLAT_OFFSETS,
    coordinateOrigin: o.origin,
    modelMatrix: exaggerationMatrix(k),
  };
  const track = {
    ...offsets,
    positionFormat: 'XYZ' as const,
    _pathType: 'open' as const,
    getPath: (d: PackedPath) => d.xyz!,
    widthUnits: 'pixels' as const,
    billboard: true,
  };
  const index = new Map(o.paths.map((path, i) => [path, i]));
  const out: Layer[] = [];

  if (o.runways.length) {
    const z = (o.fieldElevationM + 0.5) * k;
    out.push(
      new PathLayer<Array<[number, number, number]>>({
        id: 'runway-3d',
        data: o.runways.map((r) => r.map(([lon, lat]): [number, number, number] => [lon, lat, z])),
        getPath: (d) => d,
        positionFormat: 'XYZ',
        getColor: rgba(INK, 110),
        getWidth: 6,
        widthUnits: 'pixels',
        billboard: true,
      }),
    );
  }
  if (o.curtains?.length) {
    const c = o.curtains;
    out.push(
      new SolidPolygonLayer({
        ...offsets,
        id: 'curtains',
        data: {
          length: c.length,
          startIndices: c.startIndices,
          attributes: {
            getPolygon: { value: c.positions, size: 3 },
            getFillColor: { value: c.colors, size: 4, normalized: true },
          },
        } as never,
        positionFormat: 'XYZ',
        _full3d: true,
        _normalize: false,
        // Translucent: never hide the tracks or each other.
        parameters: { depthWriteEnabled: false },
      }),
    );
  }
  const widthOf = (d: PackedPath): number => o.widths?.[index.get(d) ?? -1] ?? 1.75;
  const drawn = o.paths.filter((path) => path.xyz);
  if (o.halo) {
    out.push(
      new PathLayer<PackedPath>({
        ...track,
        id: 'traces-3d-halo',
        data: drawn,
        getColor: rgba(PAPER, 120),
        getWidth: (d) => widthOf(d) + 1.5,
        // Hidden by hills like the track, but never in front of it: without this the edge and
        // the track fight in the depth buffer and the track looks dashed.
        parameters: { depthWriteEnabled: false },
        updateTriggers: { getWidth: [o.widths, index] },
      }),
    );
  }
  out.push(
    new PathLayer<PackedPath>({
      ...track,
      id: 'traces-3d',
      data: drawn,
      getColor: (d) => [...(o.rgb[o.groupByPath.get(d) ?? 0] ?? o.rgb[0]!), 235] as Rgba,
      getWidth: widthOf,
      pickable: true,
      updateTriggers: { getColor: [o.rgb, o.groupByPath], getWidth: [o.widths, index] },
    }),
  );
  if (o.hovered?.xyz) {
    out.push(
      new PathLayer<PackedPath>({
        ...track,
        id: 'hovered-3d',
        data: [o.hovered],
        getColor: rgba(INK, 255),
        getWidth: 3,
      }),
    );
  }
  if (o.pinned?.xyz) {
    out.push(
      new PathLayer<PackedPath>({
        ...track,
        id: 'pinned-halo-3d',
        data: [o.pinned],
        getColor: rgba(PAPER, 230),
        getWidth: 6,
      }),
      new PathLayer<PackedPath>({
        ...track,
        id: 'pinned-3d',
        data: [o.pinned],
        getColor: rgba(MAGENTA, 255),
        getWidth: 3,
      }),
    );
  }
  if (o.near) {
    // The proximity test as a volume: the radius, up to the ceiling when there is one.
    const top = o.volumeTopM ?? o.fieldElevationM + OPEN_VOLUME_AAL_M;
    out.push(
      new ColumnLayer<LatLon>({
        id: 'near-volume',
        data: [o.near],
        getPosition: (d) => [d.lon, d.lat],
        radius: o.radiusM,
        diskResolution: 48,
        extruded: true,
        getElevation: top * k,
        getFillColor: rgba(MAGENTA, o.volumeTopM === null ? 26 : 46),
        parameters: { depthWriteEnabled: false },
        updateTriggers: { getElevation: [top, k] },
      }),
    );
  }
  if (o.hoverPoint) {
    out.push(
      new ScatterplotLayer<TracePoint>({
        ...HOVER_POINT,
        id: 'hover-point-3d',
        data: [o.hoverPoint],
        getPosition: (d) => [d.lon, d.lat, (d.altAmslM ?? 0) * k],
        billboard: true,
        // On the track, so never hidden by it.
        parameters: { depthCompare: 'always' },
        updateTriggers: { getPosition: [k] },
      }),
    );
  }
  return out;
}
