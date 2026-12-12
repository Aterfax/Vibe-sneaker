import React, { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Same-origin worker bundle (CSP: default-src 'self'; a blob worker
// would be blocked). Vite emits this as a separate asset.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { SquareDashed } from 'lucide-react';
import type { Airbase, Annotation, MapExtent, RadarTrack, ScopeSettings, WatchZone } from '../types/gci';
import { getScopePalette } from '../utils/mapLayers';
import { destinationPoint } from '../utils/geo';
import {
  buildAirbaseFeatures,
  buildAnnotationFeatures,
  buildExtentFeatures,
  buildRangeRingFeatures,
  buildThreatRingFeatures,
  buildTrackFeatures,
  buildTrailFeatures,
  buildWatchZoneFeatures,
  chevronTriangles,
  displayAltitudeM,
  GROUND_DOT_EPSILON_M,
  nearestPick,
  ringSegments,
  scaleNmToZoom,
  stalkVisible,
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
  annotations?: Annotation[];
  selectedAnnotationId?: string | null;
  tracks: RadarTrack[];
  selectedTrackId: string | null;
  selectedTrackIds: ReadonlySet<string>;
  settings: ScopeSettings;
  explorerMode?: boolean;
  selectedAirbaseId?: string | null;
  /** Fused All-theatres explorer: no single bullseye/rings to draw. */
  hideBullseye?: boolean;
  /** Theatre bounding extents; toggle button renders when
   * onToggleTheaterExtents is provided (fused All-theatres view). */
  theaterExtents?: MapExtent[];
  showTheaterExtents?: boolean;
  onToggleTheaterExtents?: () => void;
  onSelectTrack: (trackId: string | null, additive?: boolean) => void;
  onSelectAirbase?: (airbaseId: string | null) => void;
  onViewportChange: (centerLat: number, centerLon: number, scaleNm: number) => void;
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

type Rgba = [number, number, number, number];

interface SymbolData {
  tracks: RadarTrack[];
  colors: Record<'blue' | 'red' | 'neutral' | 'halo' | 'selected' | 'watched', Rgba>;
  selectedIds: ReadonlySet<string>;
  primaryId: string | null;
  showIcons: boolean;
}

interface ProjectedPoint {
  id: string;
  x: number;
  y: number;
}

/**
 * Custom WebGL layer: primary air-track symbology at true altitude.
 *
 * Per air track: a dot on the terrain beneath it (queried DEM
 * elevation), a stalk from dot to altitude, and a chevron symbol AT
 * altitude. The chevron is built in screen space in the vertex shader:
 * each vertex carries the aircraft position, a point 2 NM ahead at the
 * same altitude, and local chevron coordinates; the shader projects
 * both points, derives the true screen-space heading, and offsets the
 * vertex by a constant pixel size. Direction therefore stays
 * geographically correct under pitch/bearing without CPU rebuilds on
 * camera move, and symbol size is screen-constant like the 2D scope.
 *
 * Depth testing is enabled so terrain occludes stalks and symbols —
 * an aircraft in a canyon disappears behind the ridge, which is the
 * point. One interleaved buffer, rewritten only when track data or
 * terrain elevations change; a handful of draw calls total.
 */
class AltitudeSymbolLayer implements maplibregl.CustomLayerInterface {
  id = 'altitude-symbols';
  type = 'custom' as const;
  renderingMode = '3d' as const;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private map: maplibregl.Map | null = null;
  private dirty = true;
  private data: SymbolData | null = null;
  // Terrain elevation cache keyed by rounded position (~100 m grid):
  // queryTerrainElevation is only valid once DEM tiles load, so early
  // rebuilds may use 0 and settle via refreshTerrain() on idle.
  private elevCache = new Map<string, number>();
  private sections: Array<{ mode: 'lines' | 'points' | 'triangles'; start: number; count: number }> = [];
  // Projected CSS-pixel positions from the last render, for picking the
  // symbol where it is actually drawn (at altitude), not at its
  // ground position — at pitch those can be far apart on screen.
  private projected: ProjectedPoint[] = [];
  private airCentres: Array<{ id: string; x: number; y: number; z: number }> = [];

  setData(data: SymbolData) {
    this.data = data;
    this.dirty = true;
  }

  /** Re-query terrain elevations; mark dirty if any changed materially. */
  refreshTerrain() {
    if (!this.map || !this.data || this.dirty) return;
    for (const t of this.data.tracks) {
      if (t.domain !== 'AIR') continue;
      const key = elevKey(t.lat, t.lon);
      const elev = this.map.queryTerrainElevation([t.lon, t.lat]);
      if (elev === null || elev === undefined) continue;
      const prev = this.elevCache.get(key);
      if (prev === undefined || Math.abs(prev - elev) > 10) {
        this.elevCache.set(key, elev);
        this.dirty = true;
      }
    }
    if (this.dirty) this.map.triggerRepaint();
  }

  /** Nearest air track whose symbol (or ground dot) is within radiusPx. */
  pick(x: number, y: number, radiusPx = 20): string | null {
    return nearestPick(this.projected, { x, y }, radiusPx)?.id ?? null;
  }

  onAdd(map: maplibregl.Map, gl: WebGL2RenderingContext) {
    this.map = map;
    const vs = `#version 300 es
      layout(location=0) in vec3 a_pos;
      layout(location=1) in vec3 a_ahead;
      layout(location=2) in vec2 a_local;
      layout(location=3) in vec4 a_color;
      layout(location=4) in float a_size;
      uniform mat4 u_matrix;
      uniform vec2 u_viewport;
      uniform float u_pixel_ratio;
      out vec4 v_color;
      void main() {
        vec4 clip = u_matrix * vec4(a_pos, 1.0);
        if (a_size > 0.0 && (a_local.x != 0.0 || a_local.y != 0.0)) {
          vec4 aheadClip = u_matrix * vec4(a_ahead, 1.0);
          vec2 centrePx = (clip.xy / clip.w * 0.5 + 0.5) * u_viewport;
          vec2 aheadPx = (aheadClip.xy / aheadClip.w * 0.5 + 0.5) * u_viewport;
          vec2 fwd = aheadPx - centrePx;
          float len = length(fwd);
          // Heading toward/away from camera: fall back to screen-up.
          fwd = len < 0.5 ? vec2(0.0, 1.0) : fwd / len;
          // Pixel space y is up in NDC; right of forward (north fwd
          // (0,1) -> right east (1,0)).
          vec2 right = vec2(fwd.y, -fwd.x);
          vec2 offsetPx = (right * a_local.x + fwd * a_local.y) * a_size * u_pixel_ratio;
          clip.xy += offsetPx * 2.0 / u_viewport * clip.w;
        }
        gl_Position = clip;
        gl_PointSize = max(a_size * u_pixel_ratio, 1.0);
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

  private terrainM(lat: number, lon: number): number | null {
    const key = elevKey(lat, lon);
    const cached = this.elevCache.get(key);
    if (cached !== undefined) return cached;
    const elev = this.map?.queryTerrainElevation([lon, lat]);
    if (elev === null || elev === undefined) return null;
    this.elevCache.set(key, elev);
    return elev;
  }

  private rebuild(gl: WebGL2RenderingContext) {
    const verts: number[] = [];
    this.sections = [];
    this.airCentres = [];
    const push = (
      pos: maplibregl.MercatorCoordinate,
      ahead: maplibregl.MercatorCoordinate,
      local: readonly [number, number],
      color: Rgba,
      size: number
    ) => {
      verts.push(pos.x, pos.y, pos.z, ahead.x, ahead.y, ahead.z, local[0], local[1], ...color, size);
    };
    const section = (mode: 'lines' | 'points' | 'triangles', build: () => void) => {
      const start = verts.length / 13;
      build();
      const count = verts.length / 13 - start;
      if (count > 0) this.sections.push({ mode, start, count });
    };

    const data = this.data;
    if (data) {
      const air = data.tracks.filter((t) => t.domain === 'AIR');
      interface Prepared {
        t: RadarTrack;
        ground: maplibregl.MercatorCoordinate;
        top: maplibregl.MercatorCoordinate;
        ahead: maplibregl.MercatorCoordinate;
        color: Rgba;
        stalk: boolean;
        emphasis: 'primary' | 'selected' | 'watched' | null;
      }
      const prepared: Prepared[] = air.map((t) => {
        const terrain = this.terrainM(t.lat, t.lon);
        const altM = displayAltitudeM(t.altitudeFt, terrain);
        const groundM = (terrain ?? 0) + GROUND_DOT_EPSILON_M;
        const aheadPt = destinationPoint(t.lat, t.lon, t.headingDeg, 2);
        const top = maplibregl.MercatorCoordinate.fromLngLat([t.lon, t.lat], altM);
        this.airCentres.push({ id: t.id, x: top.x, y: top.y, z: top.z });
        const ground = maplibregl.MercatorCoordinate.fromLngLat([t.lon, t.lat], groundM);
        this.airCentres.push({ id: t.id, x: ground.x, y: ground.y, z: ground.z });
        return {
          t,
          ground,
          top,
          ahead: maplibregl.MercatorCoordinate.fromLngLat([aheadPt.lon, aheadPt.lat], altM),
          color:
            data.colors[t.coalition === 'BLUE' ? 'blue' : t.coalition === 'RED' ? 'red' : 'neutral'],
          stalk: stalkVisible(altM, terrain),
          emphasis:
            t.id === data.primaryId
              ? 'primary'
              : data.selectedIds.has(t.id)
                ? 'selected'
                : t.watched
                  ? 'watched'
                  : null,
        };
      });
      const ZERO: readonly [number, number] = [0, 0];

      // Stalks first (under dots/symbols), then ground dots with a dark
      // halo pass, then chevron halo + fill, then emphasis rings.
      section('lines', () => {
        for (const p of prepared) {
          if (!p.stalk) continue;
          push(p.ground, p.ahead, ZERO, p.color, 0);
          push(p.top, p.ahead, ZERO, p.color, 0);
        }
      });
      section('points', () => {
        for (const p of prepared) push(p.ground, p.ahead, ZERO, data.colors.halo, 11);
      });
      section('points', () => {
        for (const p of prepared) push(p.ground, p.ahead, ZERO, p.color, 7);
      });
      if (data.showIcons) {
        section('triangles', () => {
          for (const p of prepared) {
            const size = p.emphasis === 'primary' ? 17 : 15;
            for (const local of chevronTriangles(1.35)) {
              push(p.top, p.ahead, local, data.colors.halo, size);
            }
          }
        });
        section('triangles', () => {
          for (const p of prepared) {
            const size = p.emphasis === 'primary' ? 17 : 15;
            for (const local of chevronTriangles(1)) {
              push(p.top, p.ahead, local, p.color, size);
            }
          }
        });
      }
      section('lines', () => {
        for (const p of prepared) {
          if (!p.emphasis) continue;
          const color = p.emphasis === 'watched' ? data.colors.watched : data.colors.selected;
          for (const local of ringSegments(1)) {
            push(p.top, p.ahead, local, color, 20);
          }
        }
      });
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
    this.dirty = false;
  }

  render(gl: WebGL2RenderingContext, options: maplibregl.CustomRenderMethodInput) {
    if (!this.program || !this.buffer) return;
    if (this.dirty) this.rebuild(gl);
    const matrix = options.defaultProjectionData.mainMatrix;
    // Refresh projected positions for picking (air symbols + ground dots).
    const canvas = this.map?.getCanvas();
    const w = canvas?.clientWidth ?? gl.drawingBufferWidth;
    const h = canvas?.clientHeight ?? gl.drawingBufferHeight;
    this.projected = [];
    for (const c of this.airCentres) {
      const clip = multiplyMatrixVec4(matrix, c.x, c.y, c.z);
      if (clip.w <= 0) continue;
      this.projected.push({
        id: c.id,
        x: (clip.x / clip.w * 0.5 + 0.5) * w,
        y: (1 - (clip.y / clip.w * 0.5 + 0.5)) * h,
      });
    }
    if (this.sections.length === 0) return;
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.program, 'u_matrix'), false, matrix);
    gl.uniform2f(
      gl.getUniformLocation(this.program, 'u_viewport'),
      gl.drawingBufferWidth,
      gl.drawingBufferHeight
    );
    gl.uniform1f(
      gl.getUniformLocation(this.program, 'u_pixel_ratio'),
      this.map?.getPixelRatio() ?? 1
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const stride = 13 * 4;
    const attribs: Array<[number, number, number]> = [
      [0, 3, 0],
      [1, 3, 12],
      [2, 2, 24],
      [3, 4, 32],
      [4, 1, 48],
    ];
    for (const [loc, size, offset] of attribs) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // Terrain must occlude symbols/stalks: that is what makes
    // nap-of-the-earth and canyon flying readable. LEQUAL so the
    // halo pass (same depth) still draws under the fill pass.
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    const modes = { lines: gl.LINES, points: gl.POINTS, triangles: gl.TRIANGLES } as const;
    for (const s of this.sections) {
      gl.drawArrays(modes[s.mode], s.start, s.count);
    }
    gl.depthMask(true);
    for (const [loc] of attribs) gl.disableVertexAttribArray(loc);
  }

  onRemove(_map: maplibregl.Map, gl: WebGL2RenderingContext) {
    if (this.buffer) gl.deleteBuffer(this.buffer);
    if (this.program) gl.deleteProgram(this.program);
    this.map = null;
  }
}

function elevKey(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

function multiplyMatrixVec4(
  m: ArrayLike<number>,
  x: number,
  y: number,
  z: number
): { x: number; y: number; z: number; w: number } {
  // Column-major, as MapLibre supplies it.
  return {
    x: m[0] * x + m[4] * y + m[8] * z + m[12],
    y: m[1] * x + m[5] * y + m[9] * z + m[13],
    z: m[2] * x + m[6] * y + m[10] * z + m[14],
    w: m[3] * x + m[7] * y + m[11] * z + m[15],
  };
}

function hexToRgba(hex: string, alpha: number): [number, number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha];
}

export const MapLibreScope: React.FC<MapLibreScopeProps> = (props) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const symbolRef = useRef<AltitudeSymbolLayer | null>(null);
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
        // 0 so the fused All-theatres view can zoom right back to
        // near whole-world (scaleNmToZoom floors at 0 to match).
        minZoom: 0,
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
      // True scale (exaggeration 1.0): this is a GCI scope, not a
      // diorama. Exaggerated terrain would misstate aircraft height
      // above ground and break nap-of-the-earth readability.
      map.setTerrain({ source: 'dem', exaggeration: 1.0 });

      const addIcon = (name: string, img: ImageData) => {
        if (!map.hasImage(name)) map.addImage(name, img, { pixelRatio: 2 });
      };
      addIcon('sq-blue', squareImage(pal.blue, pal.halo));
      addIcon('sq-red', squareImage(pal.red, pal.halo));
      addIcon('sq-neutral', squareImage(pal.neutral, pal.halo));
      addIcon('ring-selected', ringImage('#FBBF24'));
      addIcon('ring-watched', ringImage('#22D3EE'));

      const empty = { type: 'FeatureCollection' as const, features: [] };
      for (const id of ['extents', 'watchzones', 'annotations', 'rings', 'threats', 'trails', 'airbases', 'tracks']) {
        map.addSource(id, { type: 'geojson', data: empty });
      }

      map.addLayer({
        id: 'extents-fill',
        type: 'fill',
        source: 'extents',
        filter: ['==', ['get', 'kind'], 'extent'],
        paint: { 'fill-color': '#F59E0B', 'fill-opacity': 0.05 },
      });
      map.addLayer({
        id: 'extents-line',
        type: 'line',
        source: 'extents',
        filter: ['==', ['get', 'kind'], 'extent'],
        paint: { 'line-color': '#F59E0B', 'line-width': 1.5, 'line-opacity': 0.85 },
      });
      map.addLayer({
        id: 'extents-label',
        type: 'symbol',
        source: 'extents',
        filter: ['==', ['get', 'kind'], 'extent-label'],
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 11,
          'text-offset': [0.4, 0.6],
          'text-anchor': 'top-left',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#F59E0B',
          'text-halo-color': pal.halo,
          'text-halo-width': 1.4,
        },
      });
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
        id: 'annotations-fill',
        type: 'fill',
        source: 'annotations',
        filter: ['==', ['get', 'kind'], 'zone'],
        paint: { 'fill-color': '#A855F7', 'fill-opacity': 0.1 },
      });
      map.addLayer({
        id: 'annotations-zone-line',
        type: 'line',
        source: 'annotations',
        filter: ['==', ['get', 'kind'], 'zone'],
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], 1], '#FBBF24', '#C084FC'],
          'line-width': 1.8,
          'line-dasharray': [3, 2],
        },
      });
      map.addLayer({
        id: 'annotations-route-line',
        type: 'line',
        source: 'annotations',
        filter: ['==', ['get', 'kind'], 'route'],
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], 1], '#FBBF24', '#2DD4BF'],
          'line-width': 2.2,
        },
      });
      map.addLayer({
        id: 'annotations-points',
        type: 'circle',
        source: 'annotations',
        filter: ['in', ['get', 'kind'], ['literal', ['markpoint', 'waypoint']]],
        paint: {
          'circle-radius': ['case', ['==', ['get', 'selected'], 1], 6, 4.5],
          'circle-color': ['case', ['==', ['get', 'kind'], 'waypoint'], '#2DD4BF', '#C084FC'],
          'circle-stroke-color': pal.halo,
          'circle-stroke-width': 1.5,
        },
      });
      map.addLayer({
        id: 'annotations-label',
        type: 'symbol',
        source: 'annotations',
        filter: ['in', ['get', 'kind'], ['literal', ['markpoint', 'zone-label', 'waypoint']]],
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 11,
          'text-offset': [0.7, -0.4],
          'text-anchor': 'left',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#E9D5FF',
          'text-halo-color': pal.halo,
          'text-halo-width': 1.4,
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

      const symbols = new AltitudeSymbolLayer();
      symbolRef.current = symbols;
      map.addLayer(symbols);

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

      // Selected/watched rings for ground/sea tracks; air-track
      // emphasis rings are drawn at altitude by the custom layer.
      map.addLayer({
        id: 'tracks-ring',
        type: 'symbol',
        source: 'tracks',
        filter: [
          'all',
          ['!=', ['get', 'domain'], 'AIR'],
          ['any', ['==', ['get', 'selected'], 1], ['==', ['get', 'watched'], 1]],
        ],
        layout: {
          'icon-image': ['case', ['==', ['get', 'primary'], 1], 'ring-selected', 'ring-watched'],
          'icon-size': 1,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      // Ground/sea icons draped on terrain (they live there).
      map.addLayer({
        id: 'tracks-symbol',
        type: 'symbol',
        source: 'tracks',
        filter: ['!=', ['get', 'domain'], 'AIR'],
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
          'icon-size': ['case', ['==', ['get', 'primary'], 1], 1.15, 0.9],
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
      // Air-track labels anchor at the ground dot (the "shadow"
      // position): MapLibre text cannot anchor at altitude, and the
      // stalk visually connects label -> dot -> chevron. Offset
      // below-right of the dot so a low aircraft's chevron (near the
      // dot) does not sit under its own label.
      map.addLayer({
        id: 'tracks-air-label',
        type: 'symbol',
        source: 'tracks',
        filter: ['==', ['get', 'domain'], 'AIR'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 11,
          'text-offset': [0.8, 0.7],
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
      // Invisible ground hit targets for ground/sea tracks. Air
      // tracks are picked in screen space against their projected
      // altitude symbol / ground dot (see click handler).
      map.addLayer({
        id: 'tracks-hit',
        type: 'circle',
        source: 'tracks',
        filter: ['!=', ['get', 'domain'], 'AIR'],
        paint: { 'circle-radius': 14, 'circle-opacity': 0 },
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
      if (!cur.explorerMode) {
        // Air symbols are drawn at altitude, potentially far on screen
        // from their ground position at pitch; pick against the
        // projected symbol/dot positions first.
        const airId = symbolRef.current?.pick(e.point.x, e.point.y);
        if (airId) {
          const additive =
            e.originalEvent.ctrlKey || e.originalEvent.metaKey || e.originalEvent.shiftKey;
          cur.onSelectTrack(airId, additive);
          return;
        }
      }
      const layers = cur.explorerMode ? ['airbases-symbol'] : ['tracks-hit', 'airbases-symbol'];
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

    // DEM tiles arrive after first render; settle ground dots onto
    // real terrain elevation once available.
    map.on('idle', () => symbolRef.current?.refreshTerrain());

    return () => {
      map.remove();
      mapRef.current = null;
      symbolRef.current = null;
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
      const showRings = !p.hideBullseye && (s.showRangeRings || s.showBullseyeGrid);
      const staticKey = staticSourceKey({
        airbases: p.airbases,
        selectedAirbaseId: p.selectedAirbaseId ?? null,
        showAirbases: s.showAirbases,
        bullseye: p.bullseye,
        ringStepNm: step,
        showRings,
        watchZones: p.watchZones,
        annotations: p.annotations ?? [],
        selectedAnnotationId: p.selectedAnnotationId ?? null,
        extents: p.theaterExtents ?? [],
        showExtents: p.showTheaterExtents ?? false,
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
        set(
          'extents',
          p.showTheaterExtents
            ? buildExtentFeatures(p.theaterExtents ?? [])
            : { type: 'FeatureCollection', features: [] }
        );
        set('watchzones', buildWatchZoneFeatures(p.watchZones));
        set('annotations', buildAnnotationFeatures(p.annotations ?? [], p.selectedAnnotationId ?? null));
      }
      set(
        'threats',
        s.showThreatRings
          ? buildThreatRingFeatures(p.tracks, p.centerLat, p.centerLon)
          : { type: 'FeatureCollection', features: [] }
      );
      const pal = getScopePalette(s.theme, 'maplibre-3d');
      const rgba = (hex: string, fallback: string, alpha: number): Rgba =>
        hexToRgba(hex.startsWith('#') ? hex : fallback, alpha);
      symbolRef.current?.setData({
        tracks: p.tracks,
        colors: {
          blue: rgba(pal.blue, '#38BDF8', 0.9),
          red: rgba(pal.red, '#FF4D4D', 0.9),
          neutral: rgba(pal.neutral, '#34D399', 0.9),
          halo: rgba(pal.halo, '#04080E', 0.9),
          selected: hexToRgba('#FBBF24', 0.95),
          watched: hexToRgba('#22D3EE', 0.95),
        },
        selectedIds: p.selectedTrackIds,
        primaryId: p.selectedTrackId,
        showIcons: s.showTrackIcons,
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
      {props.onToggleTheaterExtents && (
        <button
          type="button"
          onClick={props.onToggleTheaterExtents}
          aria-pressed={props.showTheaterExtents ?? false}
          title="Toggle theatre bounding extents"
          className={`absolute top-3 right-14 z-10 flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded-md border shadow-sm transition-colors whitespace-nowrap ${
            props.showTheaterExtents
              ? 'bg-amber-500 text-slate-950 font-semibold border-amber-500'
              : 'bg-slate-900/92 text-slate-200 border-slate-700/80 hover:bg-slate-800'
          }`}
        >
          <SquareDashed className="w-3.5 h-3.5" />
          <span>Extents</span>
        </button>
      )}
      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs uppercase tracking-widest text-slate-300">
          Loading 3D terrain…
        </div>
      )}
    </div>
  );
};

export default MapLibreScope;
