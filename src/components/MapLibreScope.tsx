import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Same-origin worker bundle (CSP: default-src 'self'; a blob worker
// would be blocked). Vite emits this as a separate asset.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Airbase, RadarTrack, ScopeSettings, WatchZone } from '../types/gci';
import { getScopePalette } from '../utils/mapLayers';
import {
  buildAirbaseFeatures,
  buildRangeRingFeatures,
  buildThreatRingFeatures,
  buildTrackFeatures,
  buildTrailFeatures,
  buildWatchZoneFeatures,
  scaleNmToZoom,
  staticSourceKey,
  zoomToScaleNm,
} from '../utils/maplibre3d';
import { ringStepNm } from '../utils/scopePerf';

maplibregl.setWorkerUrl(workerUrl as string);

export interface MapLibreScopeProps {
  centerLat: number;
  centerLon: number;
  scaleNmPerScreen: number;
  bullseye: { name: string; lat: number; lon: number };
  airbases: Airbase[];
  watchZones: WatchZone[];
  tracks: RadarTrack[];
  selectedTrackId: string | null;
  selectedTrackIds: ReadonlySet<string>;
  settings: ScopeSettings;
  explorerMode?: boolean;
  selectedAirbaseId?: string | null;
  onSelectTrack: (trackId: string | null, additive?: boolean) => void;
  onSelectAirbase?: (airbaseId: string | null) => void;
  onViewportChange: (centerLat: number, centerLon: number, scaleNm: number) => void;
}

const FT_TO_M = 0.3048;

function chevronImage(color: string, halo: string): ImageData {
  const size = 40;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.translate(size / 2, size / 2);
  ctx.beginPath();
  ctx.moveTo(0, -15);
  ctx.lineTo(10, 11);
  ctx.lineTo(0, 5);
  ctx.lineTo(-10, 11);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  return ctx.getImageData(0, 0, size, size);
}

function squareImage(color: string, halo: string): ImageData {
  const size = 28;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = halo;
  ctx.fillRect(4, 4, size - 8, size - 8);
  ctx.fillStyle = color;
  ctx.fillRect(7, 7, size - 14, size - 14);
  return ctx.getImageData(0, 0, size, size);
}

function ringImage(color: string): ImageData {
  const size = 56;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

/**
 * Custom WebGL layer: altitude stalks (ground -> track altitude) and a
 * point at altitude for every air track. One interleaved buffer,
 * rewritten only when track data changes; drawn with the map's own
 * projection matrix so rotation/pitch stay exact.
 */
class StalkLayer implements maplibregl.CustomLayerInterface {
  id = 'altitude-stalks';
  type = 'custom' as const;
  renderingMode = '3d' as const;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private vertexCount = 0;
  private dirty = true;
  private tracks: RadarTrack[] = [];
  private colors: Record<string, [number, number, number, number]> = {};

  setData(tracks: RadarTrack[], colors: Record<string, [number, number, number, number]>) {
    this.tracks = tracks;
    this.colors = colors;
    this.dirty = true;
  }

  onAdd(_map: maplibregl.Map, gl: WebGL2RenderingContext) {
    const vs = `#version 300 es
      layout(location=0) in vec3 a_pos;
      layout(location=1) in vec4 a_color;
      uniform mat4 u_matrix;
      out vec4 v_color;
      void main() {
        gl_Position = u_matrix * vec4(a_pos, 1.0);
        gl_PointSize = 7.0;
        v_color = a_color;
      }`;
    const fs = `#version 300 es
      precision mediump float;
      in vec4 v_color;
      out vec4 fragColor;
      void main() { fragColor = v_color; }`;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type) as WebGLShader;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const program = gl.createProgram() as WebGLProgram;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(program);
    this.program = program;
    this.buffer = gl.createBuffer();
  }

  private rebuild(gl: WebGL2RenderingContext) {
    const air = this.tracks.filter((t) => t.domain === 'AIR' && t.altitudeFt > 100);
    // 2 vertices per stalk line + 1 point at altitude, interleaved pos+rgba.
    const data = new Float32Array(air.length * 3 * 7);
    let o = 0;
    // Layout: [ground,top] line pairs for all tracks, then altitude
    // points, so two drawArrays calls cover everything.
    const tops: { top: maplibregl.MercatorCoordinate; c: [number, number, number, number] }[] = [];
    for (const t of air) {
      const ground = maplibregl.MercatorCoordinate.fromLngLat([t.lon, t.lat], 0);
      const top = maplibregl.MercatorCoordinate.fromLngLat(
        [t.lon, t.lat],
        t.altitudeFt * FT_TO_M
      );
      const c =
        this.colors[t.coalition === 'BLUE' ? 'blue' : t.coalition === 'RED' ? 'red' : 'neutral'];
      tops.push({ top, c });
      for (const p of [ground, top]) {
        data[o++] = p.x;
        data[o++] = p.y;
        data[o++] = p.z;
        data[o++] = c[0];
        data[o++] = c[1];
        data[o++] = c[2];
        data[o++] = c[3];
      }
    }
    for (const { top, c } of tops) {
      data[o++] = top.x;
      data[o++] = top.y;
      data[o++] = top.z;
      data[o++] = c[0];
      data[o++] = c[1];
      data[o++] = c[2];
      data[o++] = c[3];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    this.vertexCount = air.length * 3;
    this.dirty = false;
  }

  render(gl: WebGL2RenderingContext, options: maplibregl.CustomRenderMethodInput) {
    if (!this.program || !this.buffer) return;
    if (this.dirty) this.rebuild(gl);
    if (this.vertexCount === 0) return;
    gl.useProgram(this.program);
    const matrixLoc = gl.getUniformLocation(this.program, 'u_matrix');
    gl.uniformMatrix4fv(matrixLoc, false, options.defaultProjectionData.mainMatrix);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.LINES, 0, (this.vertexCount / 3) * 2);
    gl.drawArrays(gl.POINTS, (this.vertexCount / 3) * 2, this.vertexCount / 3);
    gl.disableVertexAttribArray(0);
    gl.disableVertexAttribArray(1);
  }

  onRemove(_map: maplibregl.Map, gl: WebGL2RenderingContext) {
    if (this.buffer) gl.deleteBuffer(this.buffer);
    if (this.program) gl.deleteProgram(this.program);
  }
}

function hexToRgba(hex: string, alpha: number): [number, number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha];
}

export const MapLibreScope: React.FC<MapLibreScopeProps> = (props) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stalkRef = useRef<StalkLayer | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [failed, setFailed] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const updateTimer = useRef<number | null>(null);
  const lastStaticKey = useRef<string | null>(null);

  // ---- map creation (once) ----
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const p = propsRef.current;
    let map: maplibregl.Map;
    try {
      const testCanvas = document.createElement('canvas');
      if (!testCanvas.getContext('webgl2')) throw new Error('WebGL2 unavailable');
      map = new maplibregl.Map({
        container,
        style: {
          version: 8,
          glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
          sources: {
            basemap: {
              type: 'raster',
              tiles: [
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
              ],
              tileSize: 256,
              maxzoom: 16,
              attribution: 'Esri, Maxar, Earthstar Geographics | Terrain: AWS Terrain Tiles',
            },
            dem: {
              type: 'raster-dem',
              tiles: [
                'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
              ],
              encoding: 'terrarium',
              tileSize: 256,
              maxzoom: 15,
            },
          },
          layers: [
            { id: 'bg', type: 'background', paint: { 'background-color': '#0b1220' } },
            { id: 'basemap', type: 'raster', source: 'basemap' },
          ],
          sky: {
            'sky-color': '#0b1220',
            'horizon-color': '#1e3a5f',
            'fog-color': '#0b1220',
            'sky-horizon-blend': 0.4,
            'horizon-fog-blend': 0.6,
            'fog-ground-blend': 0.4,
          },
        } as maplibregl.StyleSpecification,
        center: [p.centerLon, p.centerLat],
        zoom: scaleNmToZoom(p.scaleNmPerScreen, p.centerLat, container.clientWidth),
        pitch: 55,
        bearing: 0,
        minZoom: 3,
        maxZoom: 15.5,
        maxPitch: 75,
        attributionControl: { compact: true },
      });
    } catch (err) {
      setFailed(
        `3D view unavailable (${err instanceof Error ? err.message : 'WebGL error'}). ` +
          'Switch back to a 2D map layer in the Layers panel.'
      );
      return;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(
      new maplibregl.ScaleControl({
        maxWidth: 120,
        unit: p.settings.units === 'METRIC' ? 'metric' : 'nautical',
      }),
      'bottom-left'
    );
    map.keyboard.enable();

    map.on('error', (e) => {
      // Tile/DEM failures must not blank the picture; log only.
      console.warn('MapLibre tile error', e.error?.message ?? e);
    });

    map.on('load', () => {
      const pal = getScopePalette(propsRef.current.settings.theme, 'maplibre-3d');
      map.setTerrain({ source: 'dem', exaggeration: 1.2 });

      const addIcon = (name: string, img: ImageData) => {
        if (!map.hasImage(name)) map.addImage(name, img, { pixelRatio: 2 });
      };
      addIcon('chev-blue', chevronImage(pal.blue, pal.halo));
      addIcon('chev-red', chevronImage(pal.red, pal.halo));
      addIcon('chev-neutral', chevronImage(pal.neutral, pal.halo));
      addIcon('sq-blue', squareImage(pal.blue, pal.halo));
      addIcon('sq-red', squareImage(pal.red, pal.halo));
      addIcon('sq-neutral', squareImage(pal.neutral, pal.halo));
      addIcon('ring-selected', ringImage('#FBBF24'));
      addIcon('ring-watched', ringImage('#22D3EE'));

      const empty = { type: 'FeatureCollection' as const, features: [] };
      for (const id of ['watchzones', 'rings', 'threats', 'trails', 'airbases', 'tracks']) {
        map.addSource(id, { type: 'geojson', data: empty });
      }

      map.addLayer({
        id: 'watchzones-fill',
        type: 'fill',
        source: 'watchzones',
        paint: {
          'fill-color': ['case', ['==', ['get', 'alert'], 1], pal.watchAlert, pal.watchOk],
          'fill-opacity': 0.12,
        },
      });
      map.addLayer({
        id: 'watchzones-line',
        type: 'line',
        source: 'watchzones',
        paint: {
          'line-color': ['case', ['==', ['get', 'alert'], 1], pal.watchAlert, pal.watchOk],
          'line-width': 1.5,
          'line-dasharray': [3, 2],
        },
      });
      map.addLayer({
        id: 'rings-line',
        type: 'line',
        source: 'rings',
        filter: ['==', ['get', 'kind'], 'ring'],
        paint: { 'line-color': pal.bullseye, 'line-width': 1, 'line-opacity': 0.55 },
      });
      map.addLayer({
        id: 'threats-line',
        type: 'line',
        source: 'threats',
        paint: { 'line-color': pal.redRingStroke, 'line-width': 1.2, 'line-opacity': 0.8 },
      });
      map.addLayer({
        id: 'trails-line',
        type: 'line',
        source: 'trails',
        paint: {
          'line-color': [
            'match',
            ['get', 'coalition'],
            'blue',
            pal.blue,
            'red',
            pal.red,
            pal.neutral,
          ],
          'line-width': 1.4,
          'line-opacity': 0.75,
        },
      });

      const stalks = new StalkLayer();
      stalkRef.current = stalks;
      map.addLayer(stalks);

      map.addLayer({
        id: 'airbases-symbol',
        type: 'symbol',
        source: 'airbases',
        layout: {
          'icon-image': [
            'match',
            ['get', 'coalition'],
            'blue',
            'sq-blue',
            'red',
            'sq-red',
            'sq-neutral',
          ],
          'icon-size': ['case', ['==', ['get', 'selected'], 1], 1.1, 0.75],
          'icon-rotate': ['get', 'heading'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 11,
          'text-offset': [0.7, 0],
          'text-anchor': 'left',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': pal.text,
          'text-halo-color': pal.halo,
          'text-halo-width': 1.4,
        },
      });

      map.addLayer({
        id: 'tracks-ring',
        type: 'symbol',
        source: 'tracks',
        filter: ['any', ['==', ['get', 'selected'], 1], ['==', ['get', 'watched'], 1]],
        layout: {
          'icon-image': ['case', ['==', ['get', 'primary'], 1], 'ring-selected', 'ring-watched'],
          'icon-size': 1,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      map.addLayer({
        id: 'tracks-symbol',
        type: 'symbol',
        source: 'tracks',
        layout: {
          'icon-image': [
            'case',
            ['==', ['get', 'showIcon'], 0],
            'sq-neutral',
            [
              'match',
              ['get', 'coalition'],
              'blue',
              ['case', ['==', ['get', 'domain'], 'AIR'], 'chev-blue', 'sq-blue'],
              'red',
              ['case', ['==', ['get', 'domain'], 'AIR'], 'chev-red', 'sq-red'],
              ['case', ['==', ['get', 'domain'], 'AIR'], 'chev-neutral', 'sq-neutral'],
            ],
          ],
          'icon-size': ['case', ['==', ['get', 'primary'], 1], 1.15, 0.9],
          'icon-rotate': ['case', ['==', ['get', 'domain'], 'AIR'], ['get', 'heading'], 0],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 11,
          'text-offset': [0.9, -0.4],
          'text-anchor': 'left',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': pal.text,
          'text-halo-color': pal.halo,
          'text-halo-width': 1.4,
          'icon-opacity': ['case', ['==', ['get', 'showIcon'], 0], 0, 1],
        },
      });
      map.addLayer({
        id: 'bullseye-label',
        type: 'symbol',
        source: 'rings',
        filter: ['==', ['get', 'kind'], 'bullseye'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Bold'],
          'text-size': 13,
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': pal.bullseye,
          'text-halo-color': pal.halo,
          'text-halo-width': 1.6,
        },
      });

      setReady(true);
    });

    map.on('moveend', () => {
      const c = map.getCenter();
      const scale = zoomToScaleNm(map.getZoom(), c.lat, container.clientWidth);
      propsRef.current.onViewportChange(c.lat, c.lng, scale);
    });

    map.on('click', (e) => {
      const cur = propsRef.current;
      const layers = cur.explorerMode
        ? ['airbases-symbol']
        : ['tracks-symbol', 'airbases-symbol'];
      const hits = map.queryRenderedFeatures(e.point, { layers });
      const hit = hits[0];
      if (!hit) {
        if (cur.explorerMode) cur.onSelectAirbase?.(null);
        else cur.onSelectTrack(null);
        return;
      }
      const id = String(hit.properties?.id ?? '');
      if (hit.layer.id === 'airbases-symbol') {
        if (cur.explorerMode) cur.onSelectAirbase?.(id || null);
      } else {
        const additive = e.originalEvent.ctrlKey || e.originalEvent.metaKey || e.originalEvent.shiftKey;
        cur.onSelectTrack(id || null, additive);
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
      stalkRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- external viewport changes (theatre switch, explorer jump) ----
  const lastReported = useRef<{ lat: number; lon: number; scale: number } | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const c = map.getCenter();
    const curScale = zoomToScaleNm(map.getZoom(), c.lat, containerRef.current?.clientWidth ?? 1200);
    const moved =
      Math.abs(c.lat - props.centerLat) > 0.02 ||
      Math.abs(c.lng - props.centerLon) > 0.02 ||
      Math.abs(curScale - props.scaleNmPerScreen) / props.scaleNmPerScreen > 0.25;
    if (moved) {
      map.jumpTo({
        center: [props.centerLon, props.centerLat],
        zoom: scaleNmToZoom(
          props.scaleNmPerScreen,
          props.centerLat,
          containerRef.current?.clientWidth ?? 1200
        ),
      });
    }
    lastReported.current = { lat: props.centerLat, lon: props.centerLon, scale: props.scaleNmPerScreen };
  }, [props.centerLat, props.centerLon, props.scaleNmPerScreen, ready]);

  // ---- data updates, coalesced to ~10 Hz ----
  useEffect(() => {
    if (!ready) return;
    if (updateTimer.current !== null) return;
    updateTimer.current = window.setTimeout(() => {
      updateTimer.current = null;
      const map = mapRef.current;
      if (!map) return;
      const p = propsRef.current;
      const s = p.settings;
      const set = (id: string, data: unknown) => {
        const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
        if (src) src.setData(data as never);
      };
      set(
        'tracks',
        buildTrackFeatures(p.tracks, {
          selectedIds: p.selectedTrackIds,
          primaryId: p.selectedTrackId,
          showIcons: s.showTrackIcons,
          showLabels: s.showTrackLabels,
        })
      );
      set('trails', s.showTrails ? buildTrailFeatures(p.tracks, s.trailLength) : { type: 'FeatureCollection', features: [] });
      // Static sources only re-send when their inputs actually change;
      // at 10 Hz they otherwise cost ~1 ms/update of cloning plus
      // worker re-indexing for data that has not moved.
      const step = ringStepNm(p.scaleNmPerScreen);
      const showRings = s.showRangeRings || s.showBullseyeGrid;
      const staticKey = staticSourceKey({
        airbases: p.airbases,
        selectedAirbaseId: p.selectedAirbaseId ?? null,
        showAirbases: s.showAirbases,
        bullseye: p.bullseye,
        ringStepNm: step,
        showRings,
        watchZones: p.watchZones,
      });
      if (staticKey !== lastStaticKey.current) {
        lastStaticKey.current = staticKey;
        set('airbases', s.showAirbases ? buildAirbaseFeatures(p.airbases, p.selectedAirbaseId ?? null) : { type: 'FeatureCollection', features: [] });
        set(
          'rings',
          showRings
            ? buildRangeRingFeatures(p.bullseye, step)
            : { type: 'FeatureCollection', features: [] }
        );
        set('watchzones', buildWatchZoneFeatures(p.watchZones));
      }
      set(
        'threats',
        s.showThreatRings
          ? buildThreatRingFeatures(p.tracks, p.centerLat, p.centerLon)
          : { type: 'FeatureCollection', features: [] }
      );
      const pal = getScopePalette(s.theme, 'maplibre-3d');
      stalkRef.current?.setData(p.tracks, {
        blue: hexToRgba(pal.blue.startsWith('#') ? pal.blue : '#38BDF8', 0.75),
        red: hexToRgba(pal.red.startsWith('#') ? pal.red : '#FF4D4D', 0.75),
        neutral: hexToRgba(pal.neutral.startsWith('#') ? pal.neutral : '#34D399', 0.75),
      });
      map.triggerRepaint();
    }, 100);
  }, [props, ready]);

  if (failed) {
    return (
      <div
        data-testid="maplibre-3d-fallback"
        className="flex flex-1 items-center justify-center bg-slate-950 p-8 text-center text-sm text-amber-200"
        role="alert"
      >
        {failed}
      </div>
    );
  }

  return (
    <div className="relative min-h-0 flex-1" data-testid="maplibre-3d">
      {/* Explicit size: MapLibre's stylesheet sets position:relative on
          its container, which would defeat absolute inset-0 sizing. */}
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs uppercase tracking-widest text-slate-300">
          Loading 3D terrain…
        </div>
      )}
    </div>
  );
};

export default MapLibreScope;
