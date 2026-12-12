import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Circle,
  Crosshair,
  Hexagon,
  LocateFixed,
  MapPin,
  Minus,
  MousePointer,
  Plus,
  Radar,
  Route as RouteIcon,
  ShieldAlert,
  Square,
  SquareDashed,
} from 'lucide-react';
import {
  Airbase,
  Annotation,
  AnnotationKind,
  BraaPin,
  GeoPoint,
  MapExtent,
  RadarTrack,
  ScopeSettings,
  WatchZone,
  WatchZoneShape,
} from '../types/gci';
import {
  bearingDeg,
  computeBraa,
  computeBullseye,
  destinationPoint,
  distanceNm,
  formatAltitudeShort,
  formatBearing,
  formatDistance,
  getWatchZoneRectCorners,
  normalizeAngle,
} from '../utils/geo';
import {
  getMapLayerDef,
  getScopePalette,
  isLightMapSurface,
  latToMercY,
  lonToMercX,
  mercXToLon,
  mercYToLat,
} from '../utils/mapLayers';
import { formatCoordinates } from '../utils/coords';
import { nearestAirbase } from '../utils/airbase';
import { routeLegs } from '../utils/annotations';
import {
  MIN_SCALE_NM,
  chooseScaleBar,
  circleIntersectsScreen,
  clampScaleNm,
  declutterLabels,
  geodesicRingPoints,
  gridStepDeg,
  isPointOnScreen,
  ringStepNm,
  shouldRetryTile,
  spokeScreenAngleRad,
  tileRetryDelayMs,
  trackLabelPriority,
} from '../utils/scopePerf';

export type ScopeToolMode =
  | 'PAN'
  | 'BRAA'
  | 'WATCH_ZONE'
  | 'MARKPOINT'
  | 'ANNOTATION_CIRCLE'
  | 'ANNOTATION_POLYGON'
  | 'ROUTE';

export interface NewWatchZoneSpec {
  lat: number;
  lon: number;
  shape: WatchZoneShape;
  radiusNm: number;
  widthNm: number;
  heightNm: number;
  angleDeg: number;
}

interface RadarCanvasProps {
  centerLat: number;
  centerLon: number;
  scaleNmPerScreen: number;
  magneticVarDeg: number;
  bullseye: { name: string; lat: number; lon: number };
  coastlines: GeoPoint[][];
  ridges: GeoPoint[][];
  airways: { label: string; points: GeoPoint[] }[];
  airbases: Airbase[];
  watchZones: WatchZone[];
  tracks: RadarTrack[];
  selectedTrackId: string | null;
  selectedTrackIds: ReadonlySet<string>;
  selectedWatchZoneId: string | null;
  watchBubbleShape: WatchZoneShape;
  braaPins: BraaPin[];
  settings: ScopeSettings;
  toolMode: ScopeToolMode;
  onToolModeChange: (mode: ScopeToolMode) => void;
  onWatchBubbleShapeChange: (shape: WatchZoneShape) => void;
  onSelectTrack: (trackId: string | null, additive?: boolean) => void;
  onSelectWatchZone: (watchZoneId: string | null) => void;
  onAddBraaPin: (pin: Omit<BraaPin, 'id'>) => void;
  onAddWatchZone: (zone: NewWatchZoneSpec) => void;
  onUpdateWatchZone: (id: string, patch: Partial<WatchZone>) => void;
  onViewportChange: (centerLat: number, centerLon: number, scaleNm: number) => void;
  onResetView: () => void;
  /**
   * Map Explorer mode: static theatre browsing. No BRAA/watch-zone tools
   * or editing; clicks select airbases instead of tracks.
   */
  explorerMode?: boolean;
  selectedAirbaseId?: string | null;
  onSelectAirbase?: (airbaseId: string | null) => void;
  /** Fused All-theatres explorer: no single bullseye exists, so the
   * bullseye marker, range rings and radials are not drawn. */
  hideBullseye?: boolean;
  /** Fused All-theatres explorer: annotations from every theatre are
   * shown, but drawing new ones is disabled because ownership (which
   * theatre they save under) would be ambiguous. */
  hideAnnotationTools?: boolean;
  /** Theatre bounding-extent rectangles to outline when shown. The
   * toggle button (left of Recenter) renders only when
   * onToggleTheaterExtents is provided: the fused All-theatres view. */
  theaterExtents?: MapExtent[];
  showTheaterExtents?: boolean;
  onToggleTheaterExtents?: () => void;
  /** Operator-drawn annotations for this theatre (scope + explorer). */
  annotations?: Annotation[];
  selectedAnnotationId?: string | null;
  onSelectAnnotation?: (annotationId: string | null) => void;
  onAddAnnotation?: (kind: AnnotationKind, points: GeoPoint[], radiusNm?: number) => void;
  onUpdateAnnotation?: (id: string, patch: Partial<Annotation>) => void;
}

const DEG_TO_RAD = Math.PI / 180;

interface DragBraaState {
  fromLat: number;
  fromLon: number;
  fromTrack?: RadarTrack;
  toLat: number;
  toLon: number;
  toTrack?: RadarTrack;
}

interface DragWatchCreateState {
  shape: WatchZoneShape;
  startLat: number;
  startLon: number;
  curLat: number;
  curLon: number;
  moved: boolean;
}

interface DragWatchEditState {
  zoneId: string;
  mode: 'MOVE' | 'PRIMARY' | 'WIDTH';
}

interface AnnotationDraft {
  kind: 'POLYGON_ZONE' | 'ROUTE';
  points: GeoPoint[];
  cursor: GeoPoint | null;
}

interface AnnotationEditDrag {
  id: string;
  mode: 'POINT' | 'RADIUS';
  index: number;
}

export const RadarCanvas: React.FC<RadarCanvasProps> = ({
  centerLat,
  centerLon,
  scaleNmPerScreen,
  magneticVarDeg,
  bullseye,
  coastlines,
  ridges,
  airways,
  airbases,
  watchZones,
  tracks,
  selectedTrackId,
  selectedTrackIds,
  selectedWatchZoneId,
  watchBubbleShape,
  braaPins,
  settings,
  toolMode,
  onToolModeChange,
  onWatchBubbleShapeChange,
  onSelectTrack,
  onSelectWatchZone,
  onAddBraaPin,
  onAddWatchZone,
  onUpdateWatchZone,
  onViewportChange,
  onResetView,
  explorerMode = false,
  selectedAirbaseId = null,
  onSelectAirbase,
  hideBullseye = false,
  hideAnnotationTools = false,
  theaterExtents = [],
  showTheaterExtents = false,
  onToggleTheaterExtents,
  annotations = [],
  selectedAnnotationId = null,
  onSelectAnnotation,
  onAddAnnotation,
  onUpdateAnnotation,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 960, height: 640 });
  const [cursorGeo, setCursorGeo] = useState<{ lat: number; lon: number }>({
    lat: bullseye.lat,
    lon: bullseye.lon,
  });
  const [hoveredTrackId, setHoveredTrackId] = useState<string | null>(null);
  const [hoveredAirbaseId, setHoveredAirbaseId] = useState<string | null>(null);

  const viewportRef = useRef({ centerLat, centerLon, scaleNmPerScreen });
  viewportRef.current = { centerLat, centerLon, scaleNmPerScreen };

  const tileCacheRef = useRef<
    Map<
      string,
      {
        img: HTMLImageElement;
        status: 'loading' | 'loaded' | 'error';
        errorAtMs?: number;
        retries: number;
      }
    >
  >(new Map());
  // Draw-on-demand: the canvas redraws when props/state change, and tile
  // load/error events request a coalesced redraw via this nonce instead of
  // a permanent requestAnimationFrame loop.
  const [tileRedrawNonce, setTileRedrawNonce] = useState(0);
  const tileRedrawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestTileRedraw = useCallback((delayMs = 50) => {
    if (tileRedrawTimerRef.current) return;
    tileRedrawTimerRef.current = setTimeout(() => {
      tileRedrawTimerRef.current = null;
      setTileRedrawNonce((n) => n + 1);
    }, delayMs);
  }, []);
  useEffect(
    () => () => {
      if (tileRedrawTimerRef.current) clearTimeout(tileRedrawTimerRef.current);
    },
    []
  );
  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    startLat: number;
    startLon: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, startLat: centerLat, startLon: centerLon, moved: false });

  const [dragBraa, setDragBraa] = useState<DragBraaState | null>(null);
  const dragBraaRef = useRef<DragBraaState | null>(null);
  const [dragWatchCreate, setDragWatchCreate] = useState<DragWatchCreateState | null>(null);
  const dragWatchCreateRef = useRef<DragWatchCreateState | null>(null);
  const dragWatchEditRef = useRef<DragWatchEditState | null>(null);
  const [annotationDraft, setAnnotationDraft] = useState<AnnotationDraft | null>(null);
  const annotationDraftRef = useRef<AnnotationDraft | null>(null);
  const [annotationCircleDrag, setAnnotationCircleDrag] = useState<{
    start: GeoPoint;
    cur: GeoPoint;
    moved: boolean;
  } | null>(null);
  const annotationCircleDragRef = useRef<typeof annotationCircleDrag>(null);
  const annotationEditRef = useRef<AnnotationEditDrag | null>(null);
  const activePointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ lastDist: number } | null>(null);

  // Resize observer
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setSize({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const cosLat = Math.max(0.2, Math.cos(centerLat * DEG_TO_RAD));
  const pixelsPerNm = size.width / Math.max(MIN_SCALE_NM, scaleNmPerScreen);
  const worldPx =
    size.width * ((21600 * cosLat) / Math.max(MIN_SCALE_NM, scaleNmPerScreen));
  const centerMercX = lonToMercX(centerLon);
  const centerMercY = latToMercY(centerLat);

  const latLonToScreen = useCallback(
    (lat: number, lon: number): { x: number; y: number } => {
      const mx = lonToMercX(lon);
      const my = latToMercY(lat);
      let dxMerc = mx - centerMercX;
      if (dxMerc > 0.5) dxMerc -= 1;
      if (dxMerc < -0.5) dxMerc += 1;
      return {
        x: size.width / 2 + dxMerc * worldPx,
        y: size.height / 2 + (my - centerMercY) * worldPx,
      };
    },
    [centerMercX, centerMercY, worldPx, size.width, size.height]
  );

  const screenToLatLon = useCallback(
    (x: number, y: number): { lat: number; lon: number } => {
      const mx = centerMercX + (x - size.width / 2) / worldPx;
      const my = centerMercY + (y - size.height / 2) / worldPx;
      return {
        lat: mercYToLat(my),
        lon: mercXToLon(mx),
      };
    },
    [centerMercX, centerMercY, worldPx, size.width, size.height]
  );

  const findNearestTrack = useCallback(
    (sx: number, sy: number, maxPx = 20): RadarTrack | undefined => {
      let best: RadarTrack | undefined;
      let bestDist = maxPx;
      for (const trk of tracks) {
        const pos = latLonToScreen(trk.lat, trk.lon);
        const dist = Math.hypot(pos.x - sx, pos.y - sy);
        if (dist < bestDist) {
          bestDist = dist;
          best = trk;
        }
      }
      return best;
    },
    [tracks, latLonToScreen]
  );

  // Main render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawHaloText = (text: string, x: number, y: number, fillStyle: string, haloStyle: string) => {
      ctx.save();
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = haloStyle;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = fillStyle;
      ctx.fillText(text, x, y);
      ctx.restore();
    };

    // True ground-distance ring: sample destination points and project them,
    // instead of a screen-space circle (wrong under Mercator scale change).
    const traceGeodesicRing = (lat: number, lon: number, radiusNm: number) => {
      const points = geodesicRingPoints(lat, lon, radiusNm);
      ctx.beginPath();
      points.forEach((pt, idx) => {
        const sp = latLonToScreen(pt.lat, pt.lon);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.closePath();
    };

    const getOrLoadTile = (urlTemplate: string, z: number, tx: number, ty: number) => {
      const numTiles = 2 ** z;
      const wrappedX = ((tx % numTiles) + numTiles) % numTiles;
      const key = `${settings.mapLayer}:${z}:${wrappedX}:${ty}`;
      const cache = tileCacheRef.current;
      let entry = cache.get(key);
      const startLoad = (target: NonNullable<typeof entry>) => {
        target.status = 'loading';
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        target.img = img;
        img.onload = () => {
          target.status = 'loaded';
          requestTileRedraw();
        };
        img.onerror = () => {
          target.status = 'error';
          target.errorAtMs = Date.now();
          // Schedule a redraw after the backoff so a static scope retries
          // failed tiles instead of caching the error forever.
          requestTileRedraw(tileRetryDelayMs(target.retries) + 50);
        };
        img.src = urlTemplate
          .replace('{z}', String(z))
          .replace('{x}', String(wrappedX))
          .replace('{y}', String(ty));
      };
      if (!entry) {
        if (cache.size > 320) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey) cache.delete(oldestKey);
        }
        entry = { img: new Image(), status: 'loading', retries: 0 };
        cache.set(key, entry);
        startLoad(entry);
      } else if (shouldRetryTile(entry.status, entry.errorAtMs, entry.retries, Date.now())) {
        entry.retries += 1;
        startLoad(entry);
      }
      return entry;
    };

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.floor(size.width * dpr);
      const targetH = Math.floor(size.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const pal = getScopePalette(settings.theme, settings.mapLayer);
      const layerDef = getMapLayerDef(settings.mapLayer);

      // 1. Background
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, size.width, size.height);

      // 1b. ESRI Basemap Tile Layer (Web Mercator aligned)
      if (layerDef.urlTemplate) {
        // Cap at z16: at airfield zoom (4 NM/screen) the ideal level is
        // ~z14 on a typical canvas, inside every Esri layer's range;
        // beyond the cap tiles simply overzoom (scaled up) rather than
        // requesting levels some layers don't publish.
        const z = Math.max(2, Math.min(16, Math.round(Math.log2(worldPx / 256))));
        const numTiles = 2 ** z;
        const tilePx = worldPx / numTiles;
        const minTx = Math.floor((centerMercX - size.width / (2 * worldPx)) * numTiles);
        const maxTx = Math.floor((centerMercX + size.width / (2 * worldPx)) * numTiles);
        const minTy = Math.max(0, Math.floor((centerMercY - size.height / (2 * worldPx)) * numTiles));
        const maxTy = Math.min(numTiles - 1, Math.floor((centerMercY + size.height / (2 * worldPx)) * numTiles));

        ctx.save();
        ctx.globalAlpha = Math.max(0.25, Math.min(1, settings.mapOpacity));
        for (let ty = minTy; ty <= maxTy; ty++) {
          for (let tx = minTx; tx <= maxTx; tx++) {
            const dx = size.width / 2 + (tx / numTiles - centerMercX) * worldPx;
            const dy = size.height / 2 + (ty / numTiles - centerMercY) * worldPx;
            const entry = getOrLoadTile(layerDef.urlTemplate, z, tx, ty);

            if (entry.status === 'loaded' && entry.img.complete && entry.img.naturalWidth > 0) {
              ctx.drawImage(entry.img, dx, dy, tilePx + 0.6, tilePx + 0.6);
            } else if (z > 2) {
              // Parent-zoom fallback tile while target zoom loads
              const pz = z - 1;
              const pTx = Math.floor((((tx % numTiles) + numTiles) % numTiles) / 2);
              const pTy = Math.floor(ty / 2);
              const pKey = `${settings.mapLayer}:${pz}:${pTx}:${pTy}`;
              const parent = tileCacheRef.current.get(pKey);
              if (parent?.status === 'loaded' && parent.img.complete && parent.img.naturalWidth > 0) {
                const subX = ((((tx % numTiles) + numTiles) % numTiles) % 2) * 128;
                const subY = (ty % 2) * 128;
                ctx.drawImage(parent.img, subX, subY, 128, 128, dx, dy, tilePx + 0.6, tilePx + 0.6);
              }
            }
          }
        }
        ctx.restore();

        // Subtle contrast harmonization veil over imagery/topo/streets
        ctx.fillStyle = pal.tileVeil;
        ctx.fillRect(0, 0, size.width, size.height);
      }

      // 2. Subtle Lat/Lon Grid
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      const bl = screenToLatLon(0, size.height);
      const tr = screenToLatLon(size.width, 0);
      const gridStep = gridStepDeg(scaleNmPerScreen);
      const minLon = Math.floor(Math.min(bl.lon, tr.lon) / gridStep) * gridStep;
      const maxLon = Math.ceil(Math.max(bl.lon, tr.lon) / gridStep) * gridStep;
      const minLat = Math.floor(Math.min(bl.lat, tr.lat) / gridStep) * gridStep;
      const maxLat = Math.ceil(Math.max(bl.lat, tr.lat) / gridStep) * gridStep;

      for (let lon = minLon; lon <= maxLon; lon += gridStep) {
        const p1 = latLonToScreen(minLat, lon);
        const p2 = latLonToScreen(maxLat, lon);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
      for (let lat = minLat; lat <= maxLat; lat += gridStep) {
        const p1 = latLonToScreen(lat, minLon);
        const p2 = latLonToScreen(lat, maxLon);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      // 3. Terrain Coastlines, Ridges & Airways
      if (settings.showTerrain) {
        for (const poly of coastlines) {
          if (poly.length < 2) continue;
          ctx.beginPath();
          poly.forEach((pt, idx) => {
            const p = latLonToScreen(pt.lat, pt.lon);
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          ctx.strokeStyle = pal.coastStroke;
          ctx.lineWidth = layerDef.urlTemplate ? 1.2 : 1.6;
          ctx.stroke();
        }

        // Ridges
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = pal.ridgeStroke;
        ctx.lineWidth = 1.25;
        for (const ridge of ridges) {
          if (ridge.length < 2) continue;
          ctx.beginPath();
          ridge.forEach((pt, idx) => {
            const p = latLonToScreen(pt.lat, pt.lon);
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          ctx.stroke();
        }
        ctx.restore();

        // Airways
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = pal.airwayStroke;
        ctx.lineWidth = 1.1;
        ctx.font = '600 10px "JetBrains Mono", monospace';
        for (const awy of airways) {
          if (awy.points.length < 2) continue;
          ctx.beginPath();
          awy.points.forEach((pt, idx) => {
            const p = latLonToScreen(pt.lat, pt.lon);
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          ctx.stroke();
          if (scaleNmPerScreen <= 900) {
            const mid = awy.points[Math.floor(awy.points.length / 2)];
            const mp = latLonToScreen(mid.lat, mid.lon);
            drawHaloText(awy.label, mp.x + 6, mp.y - 4, pal.textMuted, pal.halo);
          }
        }
        ctx.restore();
      }

      // 3b. Theatre bounding extents (fused All-theatres view, toggled
      // from the Extents button left of Recenter). Amber outline with a
      // faint fill, drawn under airbases/tracks; the theatre name sits
      // inside the top-left corner when the rectangle is wide enough on
      // screen for the label not to pile onto its neighbours.
      if (showTheaterExtents && theaterExtents.length > 0) {
        ctx.save();
        ctx.font = '600 10px "JetBrains Mono", monospace';
        for (const ext of theaterExtents) {
          const nw = latLonToScreen(ext.maxLat, ext.minLon);
          const se = latLonToScreen(ext.minLat, ext.maxLon);
          const x = Math.min(nw.x, se.x);
          const y = Math.min(nw.y, se.y);
          const w = Math.abs(se.x - nw.x);
          const h = Math.abs(se.y - nw.y);
          if (x + w < 0 || y + h < 0 || x > size.width || y > size.height) {
            continue;
          }
          ctx.fillStyle = 'rgba(245, 158, 11, 0.05)';
          ctx.fillRect(x, y, w, h);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x, y, w, h);
          if (ext.name && w >= 76 && h >= 24) {
            drawHaloText(ext.name, x + 5, y + 14, '#F59E0B', pal.halo);
          }
        }
        ctx.restore();
      }

      // 4. Bullseye Range Rings & Radials
      const bePos = latLonToScreen(bullseye.lat, bullseye.lon);
      if (!hideBullseye && (settings.showRangeRings || settings.showBullseyeGrid)) {
        const ringStep = ringStepNm(scaleNmPerScreen);
        const maxRings = 6;
        ctx.font = '600 10px "JetBrains Mono", monospace';

        if (settings.showRangeRings) {
          for (let i = 1; i <= maxRings; i++) {
            const rNm = i * ringStep;
            const rPx = rNm * pixelsPerNm;
            if (!circleIntersectsScreen(bePos.x, bePos.y, rPx * 1.3, size.width, size.height)) {
              continue;
            }
            traceGeodesicRing(bullseye.lat, bullseye.lon, rNm);
            ctx.strokeStyle = i % 2 === 0 ? pal.gridStrong : pal.grid;
            ctx.lineWidth = 1.1;
            ctx.stroke();

            const northGeo = destinationPoint(bullseye.lat, bullseye.lon, 0, rNm);
            const northPt = latLonToScreen(northGeo.lat, northGeo.lon);
            if (isPointOnScreen(northPt.x, northPt.y, size.width, size.height, 20)) {
              const label =
                settings.units === 'METRIC'
                  ? `${rNm < 5 ? (rNm * 1.852).toFixed(1) : Math.round(rNm * 1.852)}km`
                  : `${rNm}NM`;
              drawHaloText(label, northPt.x + 4, northPt.y + 12, pal.textMuted, pal.halo);
            }
          }
        }

        if (settings.showBullseyeGrid) {
          const spokeLenNm = maxRings * ringStep;
          ctx.strokeStyle = pal.grid;
          ctx.lineWidth = 1;
          for (let deg = 0; deg < 360; deg += 30) {
            // Spoke labels are bearings in the selected reference: with MAG
            // selected the spoke rotates by magnetic variation.
            const rad = spokeScreenAngleRad(deg, settings.useMagnetic, magneticVarDeg);
            const trueBearing = deg + (settings.useMagnetic ? magneticVarDeg : 0);
            const endGeo = destinationPoint(bullseye.lat, bullseye.lon, trueBearing, spokeLenNm);
            const endPt = latLonToScreen(endGeo.lat, endGeo.lon);
            ctx.beginPath();
            ctx.moveTo(bePos.x + Math.cos(rad) * 14, bePos.y + Math.sin(rad) * 14);
            ctx.lineTo(endPt.x, endPt.y);
            ctx.stroke();

            const labelGeo = destinationPoint(
              bullseye.lat,
              bullseye.lon,
              trueBearing,
              Math.max(0, spokeLenNm - 16 / Math.max(1, pixelsPerNm))
            );
            const labelPt = latLonToScreen(labelGeo.lat, labelGeo.lon);
            if (isPointOnScreen(labelPt.x, labelPt.y, size.width, size.height, 16)) {
              drawHaloText(formatBearing(deg), labelPt.x - 10, labelPt.y + 3, pal.textMuted, pal.halo);
            }
          }
        }
      }

      // 5. Track Warning Radius (WR) & Threat Radius (TR) Rings (Sneaker-aligned)
      if (settings.showThreatRings) {
        ctx.font = '600 10px "JetBrains Mono", monospace';
        for (const trk of tracks) {
          const wr = trk.warningRadiusNm ?? 0;
          const tr = trk.threatRadiusNm ?? 0;
          if (wr <= 0 && tr <= 0) continue;

          const pos = latLonToScreen(trk.lat, trk.lon);
          const isSelected = selectedTrackIds.has(trk.id) || trk.id === hoveredTrackId;
          if (
            !circleIntersectsScreen(
              pos.x,
              pos.y,
              Math.max(wr, tr) * pixelsPerNm * 1.3,
              size.width,
              size.height
            )
          ) {
            continue;
          }

          if (wr > 0) {
            ctx.save();
            ctx.globalAlpha = isSelected ? 0.9 : 0.55;
            ctx.setLineDash([6, 4]);
            traceGeodesicRing(trk.lat, trk.lon, wr);
            ctx.fillStyle = pal.isLightSurface
              ? 'rgba(180, 83, 9, 0.045)'
              : 'rgba(245, 158, 11, 0.045)';
            ctx.fill();
            ctx.strokeStyle = pal.watchOk;
            ctx.lineWidth = isSelected ? 1.8 : 1.25;
            ctx.stroke();
            ctx.restore();
            if (isSelected) {
              const northGeo = destinationPoint(trk.lat, trk.lon, 0, wr);
              const northPt = latLonToScreen(northGeo.lat, northGeo.lon);
              drawHaloText(`WR ${wr}NM`, northPt.x + 6, northPt.y - 4, pal.watchOk, pal.halo);
            }
          }

          if (tr > 0) {
            ctx.save();
            ctx.globalAlpha = isSelected ? 0.95 : 0.6;
            traceGeodesicRing(trk.lat, trk.lon, tr);
            ctx.fillStyle = pal.isLightSurface
              ? 'rgba(200, 16, 46, 0.06)'
              : 'rgba(255, 77, 77, 0.06)';
            ctx.fill();
            ctx.strokeStyle = pal.watchAlert;
            ctx.lineWidth = isSelected ? 2 : 1.4;
            ctx.stroke();
            ctx.restore();
            if (isSelected) {
              const northGeo = destinationPoint(trk.lat, trk.lon, 0, tr);
              const northPt = latLonToScreen(northGeo.lat, northGeo.lon);
              drawHaloText(`TR ${tr}NM`, northPt.x + 6, northPt.y - 4, pal.watchAlert, pal.halo);
            }
          }
        }
      }

      // 6. Watch Zones (Circle & Rotated Rectangle) + Edit Handles & Creation Preview
      ctx.font = '600 10px "JetBrains Mono", monospace';
      for (const wz of watchZones) {
        if (!wz.enabled) continue;
        const wp = latLonToScreen(wz.lat, wz.lon);
        const zoneExtentPx =
          (wz.shape === 'RECTANGLE'
            ? Math.hypot(wz.widthNm, wz.heightNm) / 2
            : wz.radiusNm) *
          pixelsPerNm *
          1.3;
        if (!circleIntersectsScreen(wp.x, wp.y, zoneExtentPx, size.width, size.height)) {
          continue;
        }
        const isSelectedZone = wz.id === selectedWatchZoneId;
        const breached = wz.breachedIds.length > 0;
        const strokeColor = breached ? pal.watchAlert : pal.watchOk;
        const fillColor = breached
          ? pal.isLightSurface
            ? 'rgba(200, 16, 46, 0.12)'
            : 'rgba(255, 77, 77, 0.10)'
          : pal.isLightSurface
          ? 'rgba(180, 83, 9, 0.08)'
          : 'rgba(245, 158, 11, 0.05)';

        ctx.save();
        if (!breached && !isSelectedZone) ctx.setLineDash([6, 4]);

        if (wz.shape === 'RECTANGLE') {
          const corners = getWatchZoneRectCorners(wz).map((c) => latLonToScreen(c.lat, c.lon));
          ctx.beginPath();
          corners.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          });
          ctx.closePath();
          ctx.fillStyle = fillColor;
          ctx.fill();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = breached || isSelectedZone ? 2 : 1.4;
          ctx.stroke();

          // Orientation tick from center to front edge
          const frontGeo = destinationPoint(wz.lat, wz.lon, wz.angleDeg, wz.heightNm / 2);
          const fp = latLonToScreen(frontGeo.lat, frontGeo.lon);
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(wp.x, wp.y);
          ctx.lineTo(fp.x, fp.y);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();

          const topPt = corners.reduce((best, pt) => (pt.y < best.y ? pt : best), corners[0]);
          // Zone labels are suppressed zoomed right back (fused view),
          // where they would sit on top of the airbase clusters.
          if (scaleNmPerScreen <= 900 || breached || isSelectedZone) {
          const lbl = breached
            ? `ALERT: ${wz.label}`
            : `${wz.label} (${Math.round(wz.widthNm)}×${Math.round(wz.heightNm)}NM · ${formatBearing(
                wz.angleDeg
              )}°)`;
          drawHaloText(lbl, topPt.x - 24, topPt.y - 7, strokeColor, pal.halo);
          }
        } else {
          traceGeodesicRing(wz.lat, wz.lon, wz.radiusNm);
          ctx.fillStyle = fillColor;
          ctx.fill();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = breached || isSelectedZone ? 2 : 1.4;
          ctx.stroke();
          ctx.restore();

          if (scaleNmPerScreen <= 900 || breached || isSelectedZone) {
          const labelGeo = destinationPoint(wz.lat, wz.lon, 315, wz.radiusNm);
          const labelPt = latLonToScreen(labelGeo.lat, labelGeo.lon);
          drawHaloText(
            breached ? `ALERT: ${wz.label}` : wz.label,
            Math.min(Math.max(4, labelPt.x), Math.max(4, size.width - 140)),
            Math.min(Math.max(12, labelPt.y - 6), Math.max(12, size.height - 6)),
            strokeColor,
            pal.halo
          );
          }
        }

        // Draw center dot; when selected, draw Move + Size/Angle Handles
        ctx.save();
        ctx.beginPath();
        ctx.arc(wp.x, wp.y, isSelectedZone ? 5 : 3, 0, Math.PI * 2);
        ctx.fillStyle = isSelectedZone ? pal.braa : strokeColor;
        ctx.fill();
        ctx.strokeStyle = pal.halo;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (isSelectedZone) {
          if (wz.shape === 'RECTANGLE') {
            const primGeo = destinationPoint(wz.lat, wz.lon, wz.angleDeg, wz.heightNm / 2);
            const primPt = latLonToScreen(primGeo.lat, primGeo.lon);
            const widthGeo = destinationPoint(
              wz.lat,
              wz.lon,
              normalizeAngle(wz.angleDeg + 90),
              wz.widthNm / 2
            );
            const widthPt = latLonToScreen(widthGeo.lat, widthGeo.lon);

            for (const hPt of [primPt, widthPt]) {
              ctx.beginPath();
              ctx.arc(hPt.x, hPt.y, 5.5, 0, Math.PI * 2);
              ctx.fillStyle = '#22D3EE';
              ctx.fill();
              ctx.strokeStyle = pal.halo;
              ctx.lineWidth = 1.8;
              ctx.stroke();
            }
          } else {
            const rimGeo = destinationPoint(wz.lat, wz.lon, 0, wz.radiusNm);
            const rimPt = latLonToScreen(rimGeo.lat, rimGeo.lon);
            ctx.beginPath();
            ctx.arc(rimPt.x, rimPt.y, 5.5, 0, Math.PI * 2);
            ctx.fillStyle = '#22D3EE';
            ctx.fill();
            ctx.strokeStyle = pal.halo;
            ctx.lineWidth = 1.8;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Live drag preview while placing a new Circle / Rectangle Watch Bubble
      const activeWatchDrag = dragWatchCreateRef.current;
      if (activeWatchDrag) {
        const dragDistNm = distanceNm(
          activeWatchDrag.startLat,
          activeWatchDrag.startLon,
          activeWatchDrag.curLat,
          activeWatchDrag.curLon
        );
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = '#22D3EE';
        ctx.fillStyle = 'rgba(34, 211, 238, 0.08)';
        ctx.lineWidth = 1.8;

        if (activeWatchDrag.shape === 'CIRCLE') {
          const rNm = activeWatchDrag.moved ? Math.max(3, Math.min(250, dragDistNm)) : 25;
          const cp = latLonToScreen(activeWatchDrag.startLat, activeWatchDrag.startLon);
          traceGeodesicRing(activeWatchDrag.startLat, activeWatchDrag.startLon, rNm);
          ctx.fill();
          ctx.stroke();
          const northGeo = destinationPoint(activeWatchDrag.startLat, activeWatchDrag.startLon, 0, rNm);
          const northPt = latLonToScreen(northGeo.lat, northGeo.lon);
          drawHaloText(
            `CIRCLE R ${Math.round(rNm)} NM`,
            cp.x + 8,
            northPt.y - 6,
            '#22D3EE',
            pal.halo
          );
        } else {
          const hNm = activeWatchDrag.moved ? Math.max(6, Math.min(300, dragDistNm)) : 20;
          const wNm = activeWatchDrag.moved ? Math.max(6, Math.round(hNm * 0.55)) : 40;
          const ang = activeWatchDrag.moved
            ? normalizeAngle(
                bearingDeg(
                  activeWatchDrag.startLat,
                  activeWatchDrag.startLon,
                  activeWatchDrag.curLat,
                  activeWatchDrag.curLon
                )
              )
            : 0;
          const midLat = activeWatchDrag.moved
            ? (activeWatchDrag.startLat + activeWatchDrag.curLat) / 2
            : activeWatchDrag.startLat;
          const midLon = activeWatchDrag.moved
            ? (activeWatchDrag.startLon + activeWatchDrag.curLon) / 2
            : activeWatchDrag.startLon;
          const corners = getWatchZoneRectCorners({
            lat: midLat,
            lon: midLon,
            widthNm: wNm,
            heightNm: hNm,
            angleDeg: ang,
          }).map((c) => latLonToScreen(c.lat, c.lon));

          ctx.beginPath();
          corners.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          });
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          const cp = latLonToScreen(midLat, midLon);
          drawHaloText(
            `RECT ${Math.round(wNm)}×${Math.round(hNm)} NM · ${formatBearing(ang)}°`,
            cp.x - 40,
            cp.y - 8,
            '#22D3EE',
            pal.halo
          );
        }
        ctx.restore();
      }


      // 7b. Operator annotations: markpoints, inert annotation zones
      // (dashed violet, distinct from alerting watch zones) and routes.
      {
        const annColor = pal.isLightSurface ? '#7C3AED' : '#C084FC';
        const annFill = pal.isLightSurface ? 'rgba(124,58,237,0.08)' : 'rgba(192,132,252,0.07)';
        const routeColor = pal.isLightSurface ? '#0F766E' : '#2DD4BF';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        const drawLegLabels = (points: GeoPoint[], color: string) => {
          const legs = routeLegs(points, settings.useMagnetic ? magneticVarDeg : 0);
          legs.forEach((leg, i) => {
            const a = latLonToScreen(points[i].lat, points[i].lon);
            const b = latLonToScreen(points[i + 1].lat, points[i + 1].lon);
            if (!isPointOnScreen((a.x + b.x) / 2, (a.y + b.y) / 2, size.width, size.height, 60)) return;
            const brg = settings.useMagnetic ? leg.bearingMagDeg : leg.bearingTrueDeg;
            drawHaloText(
              `${formatBearing(brg)}° ${formatDistance(leg.distanceNm, settings.units)}`,
              (a.x + b.x) / 2 + 6,
              (a.y + b.y) / 2 - 6,
              color,
              pal.halo
            );
          });
          return legs;
        };
        const drawRoute = (points: GeoPoint[], name: string | null, selected: boolean) => {
          if (points.length === 0) return;
          ctx.save();
          ctx.beginPath();
          points.forEach((pt, i) => {
            const sp = latLonToScreen(pt.lat, pt.lon);
            if (i === 0) ctx.moveTo(sp.x, sp.y);
            else ctx.lineTo(sp.x, sp.y);
          });
          ctx.strokeStyle = pal.halo;
          ctx.lineWidth = selected ? 4.5 : 3.5;
          ctx.stroke();
          ctx.strokeStyle = routeColor;
          ctx.lineWidth = selected ? 2.4 : 1.8;
          ctx.stroke();
          points.forEach((pt, i) => {
            const sp = latLonToScreen(pt.lat, pt.lon);
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, selected ? 5 : 4, 0, Math.PI * 2);
            ctx.fillStyle = routeColor;
            ctx.fill();
            ctx.strokeStyle = pal.halo;
            ctx.lineWidth = 1.5;
            ctx.stroke();
            drawHaloText(String(i + 1), sp.x + 7, sp.y - 7, routeColor, pal.halo);
          });
          const legs = drawLegLabels(points, routeColor);
          if (name && points.length > 0) {
            const sp = latLonToScreen(points[0].lat, points[0].lon);
            const total = legs.length ? legs[legs.length - 1].cumulativeNm : 0;
            drawHaloText(
              `${name} · ${formatDistance(total, settings.units)}`,
              sp.x + 10,
              sp.y + 14,
              routeColor,
              pal.halo
            );
          }
          ctx.restore();
        };
        for (const ann of annotations) {
          const selected = ann.id === selectedAnnotationId;
          if (ann.kind === 'MARKPOINT' && ann.points[0]) {
            const sp = latLonToScreen(ann.points[0].lat, ann.points[0].lon);
            if (!isPointOnScreen(sp.x, sp.y, size.width, size.height, 90)) continue;
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(sp.x, sp.y - 8);
            ctx.lineTo(sp.x + 6, sp.y);
            ctx.lineTo(sp.x, sp.y + 8);
            ctx.lineTo(sp.x - 6, sp.y);
            ctx.closePath();
            ctx.fillStyle = annColor;
            ctx.fill();
            ctx.strokeStyle = selected ? '#FBBF24' : pal.halo;
            ctx.lineWidth = selected ? 2.2 : 1.5;
            ctx.stroke();
            drawHaloText(ann.name, sp.x + 10, sp.y + 3, annColor, pal.halo);
            ctx.restore();
          } else if (ann.kind === 'CIRCLE_ZONE' && ann.points[0]) {
            const c = ann.points[0];
            const r = ann.radiusNm ?? 10;
            const cp = latLonToScreen(c.lat, c.lon);
            if (!circleIntersectsScreen(cp.x, cp.y, r * pixelsPerNm * 1.3, size.width, size.height)) continue;
            ctx.save();
            ctx.setLineDash([7, 5]);
            traceGeodesicRing(c.lat, c.lon, r);
            ctx.fillStyle = annFill;
            ctx.fill();
            ctx.strokeStyle = selected ? '#FBBF24' : annColor;
            ctx.lineWidth = selected ? 2.2 : 1.6;
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(cp.x, cp.y, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = annColor;
            ctx.fill();
            if (selected) {
              const rimGeo = destinationPoint(c.lat, c.lon, 0, r);
              const rim = latLonToScreen(rimGeo.lat, rimGeo.lon);
              ctx.beginPath();
              ctx.arc(rim.x, rim.y, 5.5, 0, Math.PI * 2);
              ctx.fillStyle = '#FBBF24';
              ctx.fill();
              ctx.strokeStyle = pal.halo;
              ctx.stroke();
            }
            drawHaloText(`${ann.name} R${formatDistance(r, settings.units)}`, cp.x + 8, cp.y - 8, annColor, pal.halo);
            ctx.restore();
          } else if (ann.kind === 'POLYGON_ZONE' && ann.points.length >= 3) {
            ctx.save();
            ctx.setLineDash([7, 5]);
            ctx.beginPath();
            ann.points.forEach((pt, i) => {
              const sp = latLonToScreen(pt.lat, pt.lon);
              if (i === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            ctx.closePath();
            ctx.fillStyle = annFill;
            ctx.fill();
            ctx.strokeStyle = selected ? '#FBBF24' : annColor;
            ctx.lineWidth = selected ? 2.2 : 1.6;
            ctx.stroke();
            ctx.setLineDash([]);
            if (selected) {
              for (const pt of ann.points) {
                const sp = latLonToScreen(pt.lat, pt.lon);
                ctx.beginPath();
                ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
                ctx.fillStyle = '#FBBF24';
                ctx.fill();
                ctx.strokeStyle = pal.halo;
                ctx.stroke();
              }
            }
            const sp0 = latLonToScreen(ann.points[0].lat, ann.points[0].lon);
            drawHaloText(ann.name, sp0.x + 8, sp0.y - 8, annColor, pal.halo);
            ctx.restore();
          } else if (ann.kind === 'ROUTE') {
            drawRoute(ann.points, ann.name, selected);
          }
        }
        // In-progress polygon/route draft with live leg readout.
        const draft = annotationDraftRef.current;
        if (draft && draft.points.length > 0) {
          const preview = draft.cursor ? [...draft.points, draft.cursor] : draft.points;
          if (draft.kind === 'ROUTE') {
            drawRoute(preview, 'Route (draft)', true);
          } else {
            ctx.save();
            ctx.setLineDash([7, 5]);
            ctx.beginPath();
            preview.forEach((pt, i) => {
              const sp = latLonToScreen(pt.lat, pt.lon);
              if (i === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            if (preview.length >= 3) ctx.closePath();
            ctx.fillStyle = annFill;
            if (preview.length >= 3) ctx.fill();
            ctx.strokeStyle = annColor;
            ctx.lineWidth = 1.8;
            ctx.stroke();
            ctx.setLineDash([]);
            for (const pt of draft.points) {
              const sp = latLonToScreen(pt.lat, pt.lon);
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
              ctx.fillStyle = annColor;
              ctx.fill();
              ctx.strokeStyle = pal.halo;
              ctx.stroke();
            }
            ctx.restore();
          }
        }
        const circleDrag = annotationCircleDragRef.current;
        if (circleDrag) {
          const r = circleDrag.moved
            ? Math.max(0.5, distanceNm(circleDrag.start.lat, circleDrag.start.lon, circleDrag.cur.lat, circleDrag.cur.lon))
            : 10;
          ctx.save();
          ctx.setLineDash([7, 5]);
          traceGeodesicRing(circleDrag.start.lat, circleDrag.start.lon, r);
          ctx.fillStyle = annFill;
          ctx.fill();
          ctx.strokeStyle = annColor;
          ctx.lineWidth = 1.8;
          ctx.stroke();
          const cp = latLonToScreen(circleDrag.start.lat, circleDrag.start.lon);
          drawHaloText(`R ${formatDistance(r, settings.units)}`, cp.x + 8, cp.y - 8, annColor, pal.halo);
          ctx.restore();
        }
      }

      // 8. Bullseye Anchor Symbol
      if (!hideBullseye) {
      ctx.save();
      const drawBeShape = () => {
        ctx.beginPath();
        ctx.arc(bePos.x, bePos.y, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(bePos.x, bePos.y, 2.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(bePos.x - 11, bePos.y);
        ctx.lineTo(bePos.x + 11, bePos.y);
        ctx.moveTo(bePos.x, bePos.y - 11);
        ctx.lineTo(bePos.x, bePos.y + 11);
        ctx.stroke();
      };
      ctx.strokeStyle = pal.halo;
      ctx.lineWidth = 3.5;
      drawBeShape();
      ctx.strokeStyle = pal.bullseye;
      ctx.lineWidth = 1.6;
      drawBeShape();
      ctx.font = '700 10px "JetBrains Mono", monospace';
      drawHaloText(bullseye.name, bePos.x + 13, bePos.y + 4, pal.bullseye, pal.halo);
      ctx.restore();
      }

      // 9. Airbases
      if (settings.showAirbases) {
        ctx.font = '600 10px "JetBrains Mono", monospace';
        for (const ab of airbases) {
          const ap = latLonToScreen(ab.lat, ab.lon);
          if (!isPointOnScreen(ap.x, ap.y, size.width, size.height, 90)) continue;
          const color = ab.coalition === 'BLUE' ? pal.blue : ab.coalition === 'RED' ? pal.red : pal.neutral;
          const rwRad = (ab.runwayHdg - 90) * DEG_TO_RAD;
          // Zoomed right back (fused All-theatres) full-size markers
          // merge into blobs; shrink toward a dot as scale grows.
          const abRadius =
            scaleNmPerScreen <= 900
              ? 9
              : Math.max(2.5, (9 * 900) / scaleNmPerScreen);
          const rwHalf = 6.5 * (abRadius / 9);

          ctx.save();
          ctx.beginPath();
          ctx.arc(ap.x, ap.y, abRadius, 0, Math.PI * 2);
          ctx.lineWidth = abRadius < 9 ? 1.4 : 2.6;
          ctx.strokeStyle = pal.halo;
          ctx.stroke();
          ctx.lineWidth = abRadius < 9 ? 0.9 : 1.25;
          ctx.strokeStyle = color;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(ap.x - Math.cos(rwRad) * rwHalf, ap.y - Math.sin(rwRad) * rwHalf);
          ctx.lineTo(ap.x + Math.cos(rwRad) * rwHalf, ap.y + Math.sin(rwRad) * rwHalf);
          ctx.strokeStyle = pal.halo;
          ctx.lineWidth = abRadius < 9 ? 2 : 4;
          ctx.stroke();
          ctx.strokeStyle = color;
          ctx.lineWidth = abRadius < 9 ? 1.2 : 2.2;
          ctx.stroke();

          // Beyond whole-theatre zoom (only reachable zoomed right back,
          // e.g. the fused All-theatres view with 830 airbases) labels
          // would be an unreadable carpet; markers stay, and the
          // selected/hovered airbase keeps its label.
          if (
            scaleNmPerScreen <= 900 ||
            ab.id === selectedAirbaseId ||
            ab.id === hoveredAirbaseId
          ) {
            drawHaloText(`${ab.icao} ${ab.name}`, ap.x + 12, ap.y + 3, pal.text, pal.halo);
          }
          ctx.restore();

          if (explorerMode && ab.id === selectedAirbaseId) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(ap.x, ap.y, 15, 0, Math.PI * 2);
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#f59e0b';
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // 10. Track History Trails & BLUFOR / REDFOR Symbology
      // Data blocks are collected as label candidates and decluttered after
      // symbols are drawn, highest priority (selected/watched/hostile) first.
      interface LabelSpec {
        id: string;
        x: number;
        y: number;
        width: number;
        height: number;
        priority: number;
        render: (x: number, y: number) => void;
      }
      const labelSpecs: LabelSpec[] = [];

      for (const trk of tracks) {
        const pos = latLonToScreen(trk.lat, trk.lon);
        const trackOnScreen = isPointOnScreen(pos.x, pos.y, size.width, size.height, 70);
        const trailOnScreen =
          settings.showTrails &&
          trk.history.some((h) => {
            const hp = latLonToScreen(h.lat, h.lon);
            return isPointOnScreen(hp.x, hp.y, size.width, size.height, 20);
          });
        if (!trackOnScreen && !trailOnScreen) continue;
        const color =
          trk.coalition === 'BLUE' ? pal.blue : trk.coalition === 'RED' ? pal.red : pal.neutral;

        // Trails (most recent `trailLength` history points)
        const trail =
          settings.trailLength > 0 ? trk.history.slice(-settings.trailLength) : [];
        if (settings.showTrails && trail.length > 1) {
          for (let i = 0; i < trail.length; i++) {
            const hp = latLonToScreen(trail[i].lat, trail[i].lon);
            if (!isPointOnScreen(hp.x, hp.y, size.width, size.height, 10)) continue;
            const alpha = ((i + 1) / trail.length) * 0.7;
            ctx.fillStyle = pal.halo;
            ctx.globalAlpha = alpha;
            ctx.fillRect(hp.x - 1.8, hp.y - 1.8, 3.6, 3.6);
            ctx.fillStyle = color;
            ctx.fillRect(hp.x - 1.2, hp.y - 1.2, 2.4, 2.4);
          }
          ctx.globalAlpha = 1;
        }

        if (!trackOnScreen) continue;

        // Velocity leader + APP-6 symbol (icon toggle; watched/selected
        // rings below stay visible so selection feedback never vanishes)
        if (settings.showTrackIcons && trk.speedKt > 10) {
          const hdgRad = (trk.headingDeg - 90) * DEG_TO_RAD;
          const leaderPx = Math.min(38, Math.max(12, trk.speedKt / 16));
          const lx = pos.x + Math.cos(hdgRad) * leaderPx;
          const ly = pos.y + Math.sin(hdgRad) * leaderPx;

          ctx.beginPath();
          ctx.moveTo(pos.x, pos.y);
          ctx.lineTo(lx, ly);
          ctx.strokeStyle = pal.halo;
          ctx.lineWidth = 3.4;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(pos.x, pos.y);
          ctx.lineTo(lx, ly);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.7;
          ctx.stroke();
        }

        // APP-6 / MIL-STD-2525 BLUFOR (Blue Circle) vs REDFOR (Red Diamond) vs Neutral (Green Square)
        ctx.save();
        if (settings.showTrackIcons) {
        ctx.lineJoin = 'round';
        const traceSymbol = () => {
          if (trk.domain === 'GROUND') {
            ctx.beginPath();
            ctx.moveTo(pos.x, pos.y - 6.5);
            ctx.lineTo(pos.x + 6, pos.y + 4.5);
            ctx.lineTo(pos.x - 6, pos.y + 4.5);
            ctx.closePath();
          } else if (trk.domain === 'SEA') {
            ctx.beginPath();
            ctx.moveTo(pos.x, pos.y - 7);
            ctx.lineTo(pos.x + 7, pos.y);
            ctx.lineTo(pos.x, pos.y + 7);
            ctx.lineTo(pos.x - 7, pos.y);
            ctx.closePath();
          } else if (trk.coalition === 'BLUE') {
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, 6.2, 0, Math.PI * 2);
          } else if (trk.coalition === 'RED') {
            ctx.beginPath();
            ctx.moveTo(pos.x, pos.y - 7.5);
            ctx.lineTo(pos.x + 7.5, pos.y);
            ctx.lineTo(pos.x, pos.y + 7.5);
            ctx.lineTo(pos.x - 7.5, pos.y);
            ctx.closePath();
          } else {
            ctx.beginPath();
            ctx.rect(pos.x - 5.5, pos.y - 5.5, 11, 11);
          }
        };

        // Contrast halo casing + subtle tinted fill + crisp coalition border
        traceSymbol();
        ctx.strokeStyle = pal.halo;
        ctx.lineWidth = 4;
        ctx.stroke();

        traceSymbol();
        ctx.fillStyle = pal.labelBg;
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Role accents inside/around symbol
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.25;
        if (trk.domain === 'GROUND') {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y + 1, 1.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (trk.domain === 'SEA') {
          ctx.fillRect(pos.x - 2, pos.y - 2, 4, 4);
        } else if (trk.coalition === 'BLUE') {
          if (trk.role === 'AWACS') {
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, 10, 0, Math.PI * 2);
            ctx.stroke();
          } else if (trk.role === 'TANKER') {
            ctx.beginPath();
            ctx.moveTo(pos.x - 9, pos.y);
            ctx.lineTo(pos.x + 9, pos.y);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, 2, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (trk.coalition === 'RED') {
          if (trk.role === 'AWACS' || trk.role === 'BOMBER') {
            ctx.beginPath();
            ctx.moveTo(pos.x, pos.y - 10.5);
            ctx.lineTo(pos.x + 10.5, pos.y);
            ctx.lineTo(pos.x, pos.y + 10.5);
            ctx.lineTo(pos.x - 10.5, pos.y);
            ctx.closePath();
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(pos.x, pos.y, 2, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        }

        // Watched indicator ring
        if (trk.watched) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, 12.5, 0, Math.PI * 2);
          ctx.strokeStyle = pal.braa;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }

        // Selected / Hovered Corner Reticle. Every selected track gets
        // a reticle; the primary (inspector) track is amber and bolder,
        // other selected tracks cyan.
        const isPrimary = trk.id === selectedTrackId;
        const isSelected = selectedTrackIds.has(trk.id);
        const isHovered = trk.id === hoveredTrackId;
        if (isSelected || isHovered) {
          const r = 14.5;
          const b = 5;
          const drawReticle = () => {
            ctx.beginPath();
            ctx.moveTo(pos.x - r, pos.y - r + b);
            ctx.lineTo(pos.x - r, pos.y - r);
            ctx.lineTo(pos.x - r + b, pos.y - r);
            ctx.moveTo(pos.x + r - b, pos.y - r);
            ctx.lineTo(pos.x + r, pos.y - r);
            ctx.lineTo(pos.x + r, pos.y - r + b);
            ctx.moveTo(pos.x + r, pos.y + r - b);
            ctx.lineTo(pos.x + r, pos.y + r);
            ctx.lineTo(pos.x + r - b, pos.y + r);
            ctx.moveTo(pos.x - r + b, pos.y + r);
            ctx.lineTo(pos.x - r, pos.y + r);
            ctx.lineTo(pos.x - r, pos.y + r - b);
            ctx.stroke();
          };
          ctx.strokeStyle = pal.halo;
          ctx.lineWidth = isPrimary ? 3.8 : isSelected ? 3.2 : 2.8;
          drawReticle();
          ctx.strokeStyle = isPrimary ? pal.braa : isSelected ? '#22D3EE' : pal.text;
          ctx.lineWidth = isPrimary ? 2 : isSelected ? 1.6 : 1.3;
          drawReticle();
        }
        ctx.restore();

        // Data Block (decluttered after the loop)
        const altStr = formatAltitudeShort(trk.altitudeFt, settings.units);
        const spdStr =
          settings.units === 'METRIC'
            ? `${Math.round((trk.speedKt * 1.852) / 10)}`
            : `${Math.round(trk.speedKt / 10)}`;
        const vArrow = trk.verticalFpm > 200 ? '↑' : trk.verticalFpm < -200 ? '↓' : '';
        const line1 = `${trk.callsign}${(trk.groupSize ?? 1) > 1 ? ` x${trk.groupSize}` : ''}`;
        const line2 =
          trk.domain === 'GROUND'
            ? `${trk.role} · GND`
            : trk.domain === 'SEA'
            ? `SURF ${Math.round(trk.speedKt)}kt`
            : `${altStr}${vArrow} · ${spdStr} · ${formatBearing(
                settings.useMagnetic ? trk.headingDeg - magneticVarDeg : trk.headingDeg
              )}°`;
        const line3 = trk.type.split(' ')[0];
        const priority = trackLabelPriority(trk, isSelected, isHovered);

        ctx.save();
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        const measure = (text: string) => ctx.measureText(text).width;
        ctx.restore();

        const pushLabel = (
          width: number,
          height: number,
          render: (x: number, y: number) => void
        ) => {
          // Prefer right of the symbol; flip left near the right edge so the
          // block stays inside the viewport instead of clipping.
          let x = pos.x + 10;
          if (x + width > size.width - 2) x = pos.x - 10 - width;
          labelSpecs.push({
            id: trk.id,
            x,
            y: pos.y - height / 2,
            width,
            height,
            priority,
            render,
          });
        };

        // Label toggle hides data blocks except for the selected/hovered
        // track, so the operator never loses the track they are working.
        const showLabel = settings.showTrackLabels || isSelected || isHovered;
        if (!showLabel) {
          // no data block
        } else if (trk.domain === 'GROUND' && !isSelected && !isHovered) {
          if (settings.dataBlockDensity !== 'MINIMAL') {
            const w = measure(trk.callsign) + 4;
            pushLabel(w, 14, (x, y) => {
              ctx.save();
              ctx.font = '700 10.5px "JetBrains Mono", monospace';
              drawHaloText(trk.callsign, x + 2, y + 11, color, pal.halo);
              ctx.restore();
            });
          }
        } else if (settings.dataBlockDensity === 'FULL') {
          const w = Math.max(measure(line1), measure(line2), measure(line3)) + 10;
          pushLabel(w, 36, (x, y) => {
            ctx.save();
            ctx.fillStyle = pal.labelBg;
            ctx.fillRect(x, y, w, 36);
            ctx.strokeStyle = pal.labelBorder;
            ctx.lineWidth = 1;
            ctx.strokeRect(x, y, w, 36);
            ctx.font = '700 10.5px "JetBrains Mono", monospace';
            ctx.fillStyle = color;
            ctx.fillText(line1, x + 5, y + 11);
            ctx.fillStyle = pal.text;
            ctx.font = '500 10px "JetBrains Mono", monospace';
            ctx.fillText(line2, x + 5, y + 22);
            ctx.fillStyle = pal.textMuted;
            ctx.fillText(line3, x + 5, y + 32);
            ctx.restore();
          });
        } else if (settings.dataBlockDensity === 'COMPACT') {
          const line2Compact = `${altStr}${vArrow} ${spdStr}`;
          const w = Math.max(measure(line1), measure(line2Compact)) + 8;
          pushLabel(w, 24, (x, y) => {
            ctx.save();
            ctx.fillStyle = pal.labelBg;
            ctx.fillRect(x, y, w, 24);
            ctx.font = '700 10.5px "JetBrains Mono", monospace';
            ctx.fillStyle = color;
            ctx.fillText(line1, x + 4, y + 11);
            ctx.fillStyle = pal.textMuted;
            ctx.font = '500 9.5px "JetBrains Mono", monospace';
            ctx.fillText(line2Compact, x + 4, y + 21);
            ctx.restore();
          });
        } else {
          const w = measure(line1) + 4;
          pushLabel(w, 14, (x, y) => {
            ctx.save();
            ctx.font = '700 10.5px "JetBrains Mono", monospace';
            drawHaloText(line1, x + 2, y + 11, color, pal.halo);
            ctx.restore();
          });
        }
      }

      for (const placed of declutterLabels(labelSpecs, size.width, size.height)) {
        placed.render(placed.placedX, placed.placedY);
      }

      // 11. Pinned BRAA Vectors + Active Drag BRAA
      const drawBraaLine = (
        fromLat: number,
        fromLon: number,
        toLat: number,
        toLon: number,
        fromTrack: RadarTrack | undefined,
        toTrack: RadarTrack | undefined,
        isLiveDrag: boolean
      ) => {
        const p1 = latLonToScreen(fromLat, fromLon);
        const p2 = latLonToScreen(toLat, toLon);
        const braa = computeBraa(
          fromLat,
          fromLon,
          toLat,
          toLon,
          toTrack,
          fromTrack,
          magneticVarDeg
        );

        ctx.save();
        ctx.setLineDash(isLiveDrag ? [5, 4] : [7, 5]);
        ctx.strokeStyle = pal.halo;
        ctx.lineWidth = isLiveDrag ? 3.8 : 3.2;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();

        ctx.strokeStyle = pal.braa;
        ctx.lineWidth = isLiveDrag ? 2 : 1.6;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.restore();

        // Target endpoint ring
        ctx.beginPath();
        ctx.arc(p2.x, p2.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = pal.braa;
        ctx.fill();
        ctx.strokeStyle = pal.halo;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Midpoint BRAA readout box
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2;
        const brg = formatBearing(settings.useMagnetic ? braa.bearingMagDeg : braa.bearingTrueDeg);
        const distTxt = formatDistance(braa.rangeNm, settings.units);
        const altTxt = toTrack ? `FL${Math.round(toTrack.altitudeFt / 100).toString().padStart(3, '0')}` : 'GND';
        const aspectTxt = toTrack ? braa.aspectLabel : 'REF';
        const vcTxt = braa.closureKt !== null ? `Vc ${braa.closureKt > 0 ? '+' : ''}${braa.closureKt}` : '';
        const tgtPrefix = toTrack ? `${toTrack.callsign} · ` : '';
        const text = `${tgtPrefix}${brg}° / ${distTxt} · ${altTxt} · ${aspectTxt}${vcTxt ? ` · ${vcTxt}` : ''}`;

        ctx.save();
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(text).width + 12;
        const boxX = Math.min(Math.max(2, mx - tw / 2), Math.max(2, size.width - tw - 2));
        const boxY = Math.min(Math.max(2, my - 11), Math.max(2, size.height - 22));
        ctx.fillStyle = pal.labelBg;
        ctx.fillRect(boxX, boxY, tw, 20);
        ctx.strokeStyle = pal.braa;
        ctx.lineWidth = 1.25;
        ctx.strokeRect(boxX, boxY, tw, 20);
        ctx.fillStyle = pal.braa;
        ctx.fillText(text, boxX + 6, boxY + 13.5);
        ctx.restore();
      };

      for (const pin of braaPins) {
        const fromT = pin.fromTrackId ? tracks.find((t) => t.id === pin.fromTrackId) : undefined;
        const toT = pin.toTrackId ? tracks.find((t) => t.id === pin.toTrackId) : undefined;
        drawBraaLine(
          fromT ? fromT.lat : pin.fromLat,
          fromT ? fromT.lon : pin.fromLon,
          toT ? toT.lat : pin.toLat,
          toT ? toT.lon : pin.toLon,
          fromT,
          toT,
          false
        );
      }

      const activeDrag = dragBraaRef.current;
      if (activeDrag) {
        const liveFrom = activeDrag.fromTrack
          ? tracks.find((t) => t.id === activeDrag.fromTrack!.id) || activeDrag.fromTrack
          : undefined;
        const liveTo = activeDrag.toTrack
          ? tracks.find((t) => t.id === activeDrag.toTrack!.id) || activeDrag.toTrack
          : undefined;
        drawBraaLine(
          liveFrom ? liveFrom.lat : activeDrag.fromLat,
          liveFrom ? liveFrom.lon : activeDrag.fromLon,
          liveTo ? liveTo.lat : activeDrag.toLat,
          liveTo ? liveTo.lon : activeDrag.toLon,
          liveFrom,
          liveTo,
          true
        );
      }

      ctx.restore();
    };

    // Draw once per prop/state change; tile events bump tileRedrawNonce.
    draw();
  }, [
    tileRedrawNonce,
    requestTileRedraw,
    size,
    centerLat,
    centerLon,
    centerMercX,
    centerMercY,
    worldPx,
    scaleNmPerScreen,
    magneticVarDeg,
    bullseye,
    coastlines,
    ridges,
    airways,
    airbases,
    watchZones,
    tracks,
    selectedTrackId,
    selectedTrackIds,
    selectedWatchZoneId,
    hoveredTrackId,
    braaPins,
    settings,
    latLonToScreen,
    screenToLatLon,
    pixelsPerNm,
    dragBraa,
    dragWatchCreate,
    annotations,
    selectedAnnotationId,
    annotationDraft,
    annotationCircleDrag,
    explorerMode,
    selectedAirbaseId,
    hideBullseye,
    hoveredAirbaseId,
    theaterExtents,
    showTheaterExtents,
  ]);

  // Zoom keeping the geo point under (sx, sy) fixed on screen. factor < 1
  // zooms in (smaller scale), > 1 zooms out.
  const zoomAt = useCallback(
    (sx: number, sy: number, factor: number) => {
      const cur = viewportRef.current;
      const curCosLat = Math.max(0.2, Math.cos(cur.centerLat * DEG_TO_RAD));
      const curWorldPx =
        size.width * ((21600 * curCosLat) / Math.max(MIN_SCALE_NM, cur.scaleNmPerScreen));
      const curMercX = lonToMercX(cur.centerLon);
      const curMercY = latToMercY(cur.centerLat);

      const cursorMx = curMercX + (sx - size.width / 2) / curWorldPx;
      const cursorMy = curMercY + (sy - size.height / 2) / curWorldPx;

      const nextScale = clampScaleNm(cur.scaleNmPerScreen * factor);

      // Fixed-point refinement for exact mouse-anchor Mercator zoom
      const estWorldPx = size.width * ((21600 * curCosLat) / nextScale);
      const estCenterMy = cursorMy - (sy - size.height / 2) / estWorldPx;
      const estCenterLat = Math.max(-80, Math.min(80, mercYToLat(estCenterMy)));
      const newCosLat = Math.max(0.2, Math.cos(estCenterLat * DEG_TO_RAD));
      const newWorldPx = size.width * ((21600 * newCosLat) / nextScale);

      const nextCenterMx = cursorMx - (sx - size.width / 2) / newWorldPx;
      const nextCenterMy = cursorMy - (sy - size.height / 2) / newWorldPx;
      const nextLat = Math.max(-80, Math.min(80, mercYToLat(nextCenterMy)));
      const nextLon = mercXToLon(nextCenterMx);

      viewportRef.current = { centerLat: nextLat, centerLon: nextLon, scaleNmPerScreen: nextScale };
      setCursorGeo({ lat: mercYToLat(cursorMy), lon: mercXToLon(cursorMx) });
      onViewportChange(nextLat, nextLon, nextScale);
    },
    [size.width, size.height, onViewportChange]
  );

  // Native non-passive wheel listener for smooth mouse-centered zoom
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY > 0 ? 1.14 : 0.88);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // Pointer handlers
  const findWatchZoneHandle = (
    sx: number,
    sy: number
  ): DragWatchEditState | null => {
    if (selectedWatchZoneId) {
      const sel = watchZones.find((w) => w.id === selectedWatchZoneId && w.enabled);
      if (sel) {
        if (sel.shape === 'RECTANGLE') {
          const primGeo = destinationPoint(sel.lat, sel.lon, sel.angleDeg, sel.heightNm / 2);
          const primPt = latLonToScreen(primGeo.lat, primGeo.lon);
          if (Math.hypot(primPt.x - sx, primPt.y - sy) <= 14) {
            return { zoneId: sel.id, mode: 'PRIMARY' };
          }
          const widthGeo = destinationPoint(
            sel.lat,
            sel.lon,
            normalizeAngle(sel.angleDeg + 90),
            sel.widthNm / 2
          );
          const widthPt = latLonToScreen(widthGeo.lat, widthGeo.lon);
          if (Math.hypot(widthPt.x - sx, widthPt.y - sy) <= 14) {
            return { zoneId: sel.id, mode: 'WIDTH' };
          }
        } else {
          const rimGeo = destinationPoint(sel.lat, sel.lon, 0, sel.radiusNm);
          const rimPt = latLonToScreen(rimGeo.lat, rimGeo.lon);
          if (Math.hypot(rimPt.x - sx, rimPt.y - sy) <= 14) {
            return { zoneId: sel.id, mode: 'PRIMARY' };
          }
        }
        const cp = latLonToScreen(sel.lat, sel.lon);
        if (Math.hypot(cp.x - sx, cp.y - sy) <= 14) {
          return { zoneId: sel.id, mode: 'MOVE' };
        }
      }
    }

    for (const wz of watchZones) {
      if (!wz.enabled) continue;
      const cp = latLonToScreen(wz.lat, wz.lon);
      if (Math.hypot(cp.x - sx, cp.y - sy) <= 11) {
        return { zoneId: wz.id, mode: 'MOVE' };
      }
    }
    return null;
  };


  const finishAnnotationDraft = useCallback(() => {
    const draft = annotationDraftRef.current;
    if (!draft) return;
    const min = draft.kind === 'ROUTE' ? 2 : 3;
    if (draft.points.length >= min) {
      onAddAnnotation?.(draft.kind, draft.points);
    }
    annotationDraftRef.current = null;
    setAnnotationDraft(null);
    onToolModeChange('PAN');
  }, [onAddAnnotation, onToolModeChange]);

  const cancelAnnotationDraft = useCallback(() => {
    annotationDraftRef.current = null;
    setAnnotationDraft(null);
    annotationCircleDragRef.current = null;
    setAnnotationCircleDrag(null);
  }, []);

  // Escape cancels an in-progress drawing / returns to Select mode,
  // wherever focus is (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'Enter' && annotationDraftRef.current) {
        e.preventDefault();
        finishAnnotationDraft();
      } else if (e.key === 'Escape') {
        if (annotationDraftRef.current || annotationCircleDragRef.current) {
          cancelAnnotationDraft();
          onToolModeChange('PAN');
        } else if (
          toolMode === 'MARKPOINT' ||
          toolMode === 'ANNOTATION_CIRCLE' ||
          toolMode === 'ANNOTATION_POLYGON' ||
          toolMode === 'ROUTE'
        ) {
          onToolModeChange('PAN');
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toolMode, finishAnnotationDraft, cancelAnnotationDraft, onToolModeChange]);

  /** Hit-test annotations: returns edit drag + selection target. */
  const findAnnotationHit = (
    sx: number,
    sy: number
  ): { id: string; edit: AnnotationEditDrag | null } | null => {
    // Handles/points first (selected annotation's radius handle wins).
    const ordered = [...annotations].sort((a, b) =>
      a.id === selectedAnnotationId ? -1 : b.id === selectedAnnotationId ? 1 : 0
    );
    for (const ann of ordered) {
      if (ann.kind === 'CIRCLE_ZONE' && ann.id === selectedAnnotationId && ann.points[0]) {
        const rimGeo = destinationPoint(ann.points[0].lat, ann.points[0].lon, 0, ann.radiusNm ?? 10);
        const rim = latLonToScreen(rimGeo.lat, rimGeo.lon);
        if (Math.hypot(rim.x - sx, rim.y - sy) <= 14) {
          return { id: ann.id, edit: { id: ann.id, mode: 'RADIUS', index: 0 } };
        }
      }
      for (let i = 0; i < ann.points.length; i++) {
        const sp = latLonToScreen(ann.points[i].lat, ann.points[i].lon);
        if (Math.hypot(sp.x - sx, sp.y - sy) <= 12) {
          return { id: ann.id, edit: { id: ann.id, mode: 'POINT', index: i } };
        }
      }
    }
    // Bodies: circle interior/edge, polygon interior, route segments.
    for (const ann of ordered) {
      if (ann.kind === 'CIRCLE_ZONE' && ann.points[0]) {
        const d = distanceNm(ann.points[0].lat, ann.points[0].lon, screenToLatLon(sx, sy).lat, screenToLatLon(sx, sy).lon);
        if (d <= (ann.radiusNm ?? 10)) return { id: ann.id, edit: null };
      } else if (ann.kind === 'POLYGON_ZONE' && ann.points.length >= 3) {
        const pts = ann.points.map((pt) => latLonToScreen(pt.lat, pt.lon));
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
          if (yi > sy !== yj > sy && sx < ((xj - xi) * (sy - yi)) / (yj - yi) + xi) inside = !inside;
        }
        if (inside) return { id: ann.id, edit: null };
      } else if (ann.kind === 'ROUTE') {
        for (let i = 0; i + 1 < ann.points.length; i++) {
          const a = latLonToScreen(ann.points[i].lat, ann.points[i].lon);
          const b = latLonToScreen(ann.points[i + 1].lat, ann.points[i + 1].lon);
          const dx = b.x - a.x, dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          const tt = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((sx - a.x) * dx + (sy - a.y) * dy) / len2));
          if (Math.hypot(sx - (a.x + tt * dx), sy - (a.y + tt * dy)) <= 8) {
            return { id: ann.id, edit: null };
          }
        }
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const geo = screenToLatLon(sx, sy);

    activePointersRef.current.set(e.pointerId, { x: sx, y: sy });
    if (activePointersRef.current.size === 2) {
      // Second finger: switch to pinch zoom, cancelling any drag in flight.
      const [a, b] = [...activePointersRef.current.values()];
      pinchRef.current = { lastDist: Math.hypot(a.x - b.x, a.y - b.y) };
      panStateRef.current.active = false;
      dragBraaRef.current = null;
      setDragBraa(null);
      dragWatchCreateRef.current = null;
      setDragWatchCreate(null);
      dragWatchEditRef.current = null;
      annotationEditRef.current = null;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (activePointersRef.current.size > 2) return;

    // Right-click OR BRAA tool mode starts a BRAA line (scope only)
    if (!explorerMode && (e.button === 2 || (e.button === 0 && toolMode === 'BRAA'))) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const snapFrom = findNearestTrack(sx, sy, 24);
      const state: DragBraaState = {
        fromLat: snapFrom ? snapFrom.lat : geo.lat,
        fromLon: snapFrom ? snapFrom.lon : geo.lon,
        fromTrack: snapFrom,
        toLat: geo.lat,
        toLon: geo.lon,
      };
      dragBraaRef.current = state;
      setDragBraa(state);
      return;
    }

    if (e.button === 0 && toolMode === 'MARKPOINT') {
      onAddAnnotation?.('MARKPOINT', [geo]);
      onToolModeChange('PAN');
      return;
    }
    if (e.button === 0 && toolMode === 'ANNOTATION_CIRCLE') {
      e.currentTarget.setPointerCapture(e.pointerId);
      const state = { start: geo, cur: geo, moved: false };
      annotationCircleDragRef.current = state;
      setAnnotationCircleDrag(state);
      return;
    }
    if (e.button === 0 && (toolMode === 'ANNOTATION_POLYGON' || toolMode === 'ROUTE')) {
      const kind = toolMode === 'ROUTE' ? 'ROUTE' : 'POLYGON_ZONE';
      const draft = annotationDraftRef.current;
      if (draft && draft.kind === kind && draft.points.length > 0) {
        // Clicking near the first vertex closes a polygon.
        if (kind === 'POLYGON_ZONE' && draft.points.length >= 3) {
          const first = latLonToScreen(draft.points[0].lat, draft.points[0].lon);
          if (Math.hypot(first.x - sx, first.y - sy) <= 12) {
            finishAnnotationDraft();
            return;
          }
        }
        const next: AnnotationDraft = { ...draft, points: [...draft.points, geo], cursor: geo };
        annotationDraftRef.current = next;
        setAnnotationDraft(next);
      } else {
        const next: AnnotationDraft = { kind, points: [geo], cursor: geo };
        annotationDraftRef.current = next;
        setAnnotationDraft(next);
      }
      return;
    }

    if (!explorerMode && e.button === 0 && toolMode === 'WATCH_ZONE') {
      e.currentTarget.setPointerCapture(e.pointerId);
      const state: DragWatchCreateState = {
        shape: watchBubbleShape,
        startLat: geo.lat,
        startLon: geo.lon,
        curLat: geo.lat,
        curLon: geo.lon,
        moved: false,
      };
      dragWatchCreateRef.current = state;
      setDragWatchCreate(state);
      return;
    }

    if (e.button === 0 && toolMode === 'PAN') {
      const annHit = findAnnotationHit(sx, sy);
      if (annHit?.edit) {
        e.currentTarget.setPointerCapture(e.pointerId);
        onSelectAnnotation?.(annHit.id);
        annotationEditRef.current = annHit.edit;
        return;
      }
      if (annHit) {
        onSelectAnnotation?.(annHit.id);
        // fall through to pan; click without drag keeps selection
      }
      const nearestTrk = explorerMode ? undefined : findNearestTrack(sx, sy, 14);
      if (!nearestTrk) {
        const handleHit = findWatchZoneHandle(sx, sy);
        if (handleHit) {
          e.currentTarget.setPointerCapture(e.pointerId);
          onSelectWatchZone(handleHit.zoneId);
          dragWatchEditRef.current = handleHit;
          return;
        }
      }

      e.currentTarget.setPointerCapture(e.pointerId);
      panStateRef.current = {
        active: true,
        startX: sx,
        startY: sy,
        startLat: centerLat,
        startLon: centerLon,
        moved: false,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const geo = screenToLatLon(sx, sy);
    setCursorGeo(geo);

    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: sx, y: sy });
    }
    if (pinchRef.current && activePointersRef.current.size >= 2) {
      const [a, b] = [...activePointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 0 && pinchRef.current.lastDist > 0) {
        zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinchRef.current.lastDist / dist);
      }
      pinchRef.current.lastDist = dist;
      return;
    }

    if (explorerMode) {
      const nearAb = settings.showAirbases
        ? nearestAirbase(airbases, sx, sy, latLonToScreen, 20)
        : undefined;
      setHoveredAirbaseId(nearAb ? nearAb.id : null);
    } else {
      const nearest = findNearestTrack(sx, sy, 20);
      setHoveredTrackId(nearest ? nearest.id : null);
    }

    if (annotationDraftRef.current) {
      const next = { ...annotationDraftRef.current, cursor: geo };
      annotationDraftRef.current = next;
      setAnnotationDraft(next);
    }
    if (annotationCircleDragRef.current) {
      const cur = annotationCircleDragRef.current;
      const startPt = latLonToScreen(cur.start.lat, cur.start.lon);
      const next = {
        ...cur,
        cur: geo,
        moved: cur.moved || Math.hypot(sx - startPt.x, sy - startPt.y) > 10,
      };
      annotationCircleDragRef.current = next;
      setAnnotationCircleDrag(next);
      return;
    }
    if (annotationEditRef.current) {
      const edit = annotationEditRef.current;
      const ann = annotations.find((a) => a.id === edit.id);
      if (ann && onUpdateAnnotation) {
        if (edit.mode === 'RADIUS' && ann.points[0]) {
          const d = distanceNm(ann.points[0].lat, ann.points[0].lon, geo.lat, geo.lon);
          onUpdateAnnotation(ann.id, { radiusNm: Math.max(0.5, Math.min(500, Math.round(d * 10) / 10)) });
        } else {
          const points = ann.points.map((pt, i) => (i === edit.index ? geo : pt));
          onUpdateAnnotation(ann.id, { points });
        }
      }
      return;
    }

    if (dragBraaRef.current) {
      const snapTo = findNearestTrack(sx, sy, 24);
      const next: DragBraaState = {
        ...dragBraaRef.current,
        toLat: snapTo ? snapTo.lat : geo.lat,
        toLon: snapTo ? snapTo.lon : geo.lon,
        toTrack: snapTo && snapTo.id !== dragBraaRef.current.fromTrack?.id ? snapTo : undefined,
      };
      dragBraaRef.current = next;
      setDragBraa(next);
      return;
    }

    if (dragWatchCreateRef.current) {
      const cur = dragWatchCreateRef.current;
      const startPt = latLonToScreen(cur.startLat, cur.startLon);
      const moved = cur.moved || Math.hypot(sx - startPt.x, sy - startPt.y) > 10;
      const next: DragWatchCreateState = {
        ...cur,
        curLat: geo.lat,
        curLon: geo.lon,
        moved,
      };
      dragWatchCreateRef.current = next;
      setDragWatchCreate(next);
      return;
    }

    if (dragWatchEditRef.current) {
      const edit = dragWatchEditRef.current;
      const wz = watchZones.find((w) => w.id === edit.zoneId);
      if (wz) {
        if (edit.mode === 'MOVE') {
          onUpdateWatchZone(wz.id, { lat: geo.lat, lon: geo.lon });
        } else if (edit.mode === 'PRIMARY') {
          const dist = distanceNm(wz.lat, wz.lon, geo.lat, geo.lon);
          if (wz.shape === 'CIRCLE') {
            onUpdateWatchZone(wz.id, {
              radiusNm: Math.max(3, Math.min(250, Math.round(dist))),
            });
          } else {
            const ang = Math.round(normalizeAngle(bearingDeg(wz.lat, wz.lon, geo.lat, geo.lon)));
            onUpdateWatchZone(wz.id, {
              angleDeg: ang,
              heightNm: Math.max(6, Math.min(300, Math.round(dist * 2))),
            });
          }
        } else if (edit.mode === 'WIDTH') {
          const dist = distanceNm(wz.lat, wz.lon, geo.lat, geo.lon);
          onUpdateWatchZone(wz.id, {
            widthNm: Math.max(6, Math.min(300, Math.round(dist * 2))),
          });
        }
      }
      return;
    }

    if (panStateRef.current.active) {
      const dx = sx - panStateRef.current.startX;
      const dy = sy - panStateRef.current.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        panStateRef.current.moved = true;
      }
      const nextMx = lonToMercX(panStateRef.current.startLon) - dx / worldPx;
      const nextMy = latToMercY(panStateRef.current.startLat) - dy / worldPx;
      const nextLat = Math.max(-80, Math.min(80, mercYToLat(nextMy)));
      const nextLon = mercXToLon(nextMx);
      viewportRef.current = { centerLat: nextLat, centerLon: nextLon, scaleNmPerScreen };
      onViewportChange(nextLat, nextLon, scaleNmPerScreen);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const wasPinching = pinchRef.current !== null;
    activePointersRef.current.delete(e.pointerId);
    if (wasPinching) {
      if (activePointersRef.current.size < 2) pinchRef.current = null;
      return;
    }

    if (annotationCircleDragRef.current) {
      const d = annotationCircleDragRef.current;
      const radiusNm = d.moved
        ? Math.max(0.5, Math.min(500, Math.round(distanceNm(d.start.lat, d.start.lon, d.cur.lat, d.cur.lon) * 10) / 10))
        : 10;
      onAddAnnotation?.('CIRCLE_ZONE', [d.start], radiusNm);
      annotationCircleDragRef.current = null;
      setAnnotationCircleDrag(null);
      onToolModeChange('PAN');
      return;
    }
    if (annotationEditRef.current) {
      annotationEditRef.current = null;
      return;
    }

    if (dragBraaRef.current) {
      const d = dragBraaRef.current;
      const distPx = Math.hypot(
        latLonToScreen(d.fromLat, d.fromLon).x - latLonToScreen(d.toLat, d.toLon).x,
        latLonToScreen(d.fromLat, d.fromLon).y - latLonToScreen(d.toLat, d.toLon).y
      );
      if (distPx > 14) {
        onAddBraaPin({
          fromTrackId: d.fromTrack?.id,
          fromLat: d.fromLat,
          fromLon: d.fromLon,
          fromLabel: d.fromTrack ? d.fromTrack.callsign : 'Point',
          toTrackId: d.toTrack?.id,
          toLat: d.toLat,
          toLon: d.toLon,
          toLabel: d.toTrack ? d.toTrack.callsign : 'Point',
        });
      }
      dragBraaRef.current = null;
      setDragBraa(null);
      if (toolMode === 'BRAA') onToolModeChange('PAN');
      return;
    }

    if (dragWatchCreateRef.current) {
      const d = dragWatchCreateRef.current;
      const dragDistNm = distanceNm(d.startLat, d.startLon, d.curLat, d.curLon);

      if (d.shape === 'CIRCLE') {
        const radiusNm = d.moved ? Math.max(3, Math.min(250, Math.round(dragDistNm))) : 25;
        onAddWatchZone({
          lat: d.startLat,
          lon: d.startLon,
          shape: 'CIRCLE',
          radiusNm,
          widthNm: radiusNm * 2,
          heightNm: radiusNm * 2,
          angleDeg: 0,
        });
      } else {
        const heightNm = d.moved ? Math.max(6, Math.min(300, Math.round(dragDistNm))) : 20;
        const widthNm = d.moved ? Math.max(6, Math.round(heightNm * 0.55)) : 40;
        const angleDeg = d.moved
          ? Math.round(normalizeAngle(bearingDeg(d.startLat, d.startLon, d.curLat, d.curLon)))
          : 0;
        const lat = d.moved ? (d.startLat + d.curLat) / 2 : d.startLat;
        const lon = d.moved ? (d.startLon + d.curLon) / 2 : d.startLon;
        onAddWatchZone({
          lat,
          lon,
          shape: 'RECTANGLE',
          radiusNm: Math.round(Math.max(widthNm, heightNm) / 2),
          widthNm,
          heightNm,
          angleDeg,
        });
      }

      dragWatchCreateRef.current = null;
      setDragWatchCreate(null);
      onToolModeChange('PAN');
      return;
    }

    if (dragWatchEditRef.current) {
      dragWatchEditRef.current = null;
      return;
    }

    if (panStateRef.current.active) {
      const wasClick = !panStateRef.current.moved;
      panStateRef.current.active = false;
      if (wasClick && explorerMode) {
        const annHit = findAnnotationHit(sx, sy);
        if (annHit) {
          onSelectAnnotation?.(annHit.id);
        } else {
          onSelectAnnotation?.(null);
          const hit = settings.showAirbases
            ? nearestAirbase(airbases, sx, sy, latLonToScreen, 20)
            : undefined;
          onSelectAirbase?.(hit ? hit.id : null);
        }
      } else if (wasClick) {
        const annHit = findAnnotationHit(sx, sy);
        if (annHit) {
          onSelectAnnotation?.(annHit.id);
          panStateRef.current.active = false;
          return;
        }
        onSelectAnnotation?.(null);
        const hit = findNearestTrack(sx, sy, 20);
        const additive = e.ctrlKey || e.metaKey || e.shiftKey;
        onSelectTrack(hit ? hit.id : null, additive);
        if (!hit && !additive) {
          onSelectWatchZone(null);
        }
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const panStepNm = scaleNmPerScreen * (e.shiftKey ? 0.25 : 0.1);
    const pan = (bearing: number) => {
      const next = destinationPoint(centerLat, centerLon, bearing, panStepNm);
      onViewportChange(next.lat, next.lon, scaleNmPerScreen);
    };
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault();
        pan(0);
        break;
      case 'ArrowDown':
        e.preventDefault();
        pan(180);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        pan(270);
        break;
      case 'ArrowRight':
        e.preventDefault();
        pan(90);
        break;
      case '+':
      case '=':
        e.preventDefault();
        zoomAt(size.width / 2, size.height / 2, 0.8);
        break;
      case '-':
      case '_':
        e.preventDefault();
        zoomAt(size.width / 2, size.height / 2, 1.25);
        break;
      case '0':
        e.preventDefault();
        onResetView();
        break;
      default:
        break;
    }
  };

  const cursorBullseye = computeBullseye(
    bullseye.lat,
    bullseye.lon,
    cursorGeo.lat,
    cursorGeo.lon,
    settings.useMagnetic ? magneticVarDeg : 0
  );

  const scaleBar = chooseScaleBar(pixelsPerNm, settings.units);
  const isLightHud = isLightMapSurface(settings.theme, settings.mapLayer);
  const activeLayerDef = getMapLayerDef(settings.mapLayer);

  return (
    <div
      ref={containerRef}
      data-tour={explorerMode ? 'explorer' : 'scope'}
      className={`relative flex-1 h-full overflow-hidden select-none ${
        isLightHud ? 'bg-slate-100' : 'bg-[#070B11]'
      }`}
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="application"
        aria-label={
          explorerMode
            ? 'Map explorer. Arrow keys pan, plus and minus zoom, zero recentres on bullseye. Click an airbase for details.'
            : 'Tactical radar scope. Arrow keys pan, plus and minus zoom, zero recentres on bullseye.'
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => { if (annotationDraftRef.current) finishAnnotationDraft(); }}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        style={{ touchAction: 'none' }}
        className={`w-full h-full block ${
          toolMode !== 'PAN'
            ? 'cursor-crosshair'
            : hoveredTrackId || hoveredAirbaseId
            ? 'cursor-pointer'
            : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* Top-Left Scope Tool Overlay (drawing tools in scope + explorer;
          BRAA/watch-bubble scope only) */}
      {(true) && (
      <div data-tour="scope-tools" className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5 z-10">
        <div
          className={`flex items-center p-1 rounded-md border shadow-sm ${
            isLightHud
              ? 'bg-white/95 border-slate-300 text-slate-800'
              : 'bg-slate-900/92 border-slate-700/80 text-slate-200'
          }`}
        >
          <button
            type="button"
            onClick={() => onToolModeChange('PAN')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'PAN'
                ? 'bg-cyan-500 text-slate-950 font-semibold'
                : isLightHud
                ? 'hover:bg-slate-100'
                : 'hover:bg-slate-800'
            }`}
            title="Select & Pan (Left Drag)"
          >
            <MousePointer className="w-3.5 h-3.5" />
            <span>Select / Pan</span>
          </button>
          {!explorerMode && (
          <button
            type="button"
            onClick={() => onToolModeChange(toolMode === 'BRAA' ? 'PAN' : 'BRAA')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'BRAA'
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : isLightHud
                ? 'hover:bg-slate-100'
                : 'hover:bg-slate-800'
            }`}
            title="Draw BRAA Vector (or Right-Click + Drag anywhere)"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>BRAA Vector</span>
          </button>
          )}
          {!explorerMode && (
          <button
            type="button"
            onClick={() => onToolModeChange(toolMode === 'WATCH_ZONE' ? 'PAN' : 'WATCH_ZONE')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              toolMode === 'WATCH_ZONE'
                ? 'bg-red-600 text-white font-semibold'
                : isLightHud
                ? 'hover:bg-slate-100'
                : 'hover:bg-slate-800'
            }`}
            title="Place Circle or Rectangle Watch Bubble (Click or Drag to Size & Angle)"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Watch Bubble</span>
          </button>
          )}
          {!hideAnnotationTools && (
            [
              ['MARKPOINT', 'Markpoint', MapPin],
              ['ANNOTATION_CIRCLE', 'Circle Zone', Circle],
              ['ANNOTATION_POLYGON', 'Polygon Zone', Hexagon],
              ['ROUTE', 'Route', RouteIcon],
            ] as const
          ).map(([mode, label, Icon]) => (
            <button
              key={mode}
              type="button"
              data-testid={`tool-${mode.toLowerCase()}`}
              aria-pressed={toolMode === mode}
              onClick={() => {
                cancelAnnotationDraft();
                onToolModeChange(toolMode === mode ? 'PAN' : mode);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                toolMode === mode
                  ? 'bg-violet-500 text-white font-semibold'
                  : isLightHud
                  ? 'hover:bg-slate-100'
                  : 'hover:bg-slate-800'
              }`}
              title={
                mode === 'MARKPOINT'
                  ? 'Place a named markpoint (click)'
                  : mode === 'ANNOTATION_CIRCLE'
                  ? 'Annotation circle zone (click or drag to size; no alerts)'
                  : mode === 'ANNOTATION_POLYGON'
                  ? 'Annotation polygon zone (click vertices, double-click/Enter to close; no alerts)'
                  : 'Plot a route / measurement line (click waypoints, double-click/Enter to finish)'
              }
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
          {annotationDraft && (
            <>
              <button
                type="button"
                data-testid="tool-finish-drawing"
                onClick={finishAnnotationDraft}
                className="px-2.5 py-1.5 text-xs font-semibold rounded bg-emerald-500 text-slate-950 whitespace-nowrap shrink-0"
              >
                Finish ({annotationDraft.points.length} pts)
              </button>
              <button
                type="button"
                onClick={() => {
                  cancelAnnotationDraft();
                  onToolModeChange('PAN');
                }}
                className={`px-2.5 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  isLightHud ? 'hover:bg-slate-100' : 'hover:bg-slate-800'
                }`}
              >
                Cancel
              </button>
            </>
          )}
        </div>

        {/* Shape Selector when Watch Bubble Tool is Active */}
        {toolMode === 'WATCH_ZONE' && (
          <div
            className={`flex items-center p-1 rounded-md border shadow-sm ${
              isLightHud
                ? 'bg-white/95 border-slate-300 text-slate-800'
                : 'bg-slate-900/92 border-slate-700/80 text-slate-200'
            }`}
          >
            <button
              type="button"
              onClick={() => onWatchBubbleShapeChange('CIRCLE')}
              className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                watchBubbleShape === 'CIRCLE'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : isLightHud
                  ? 'hover:bg-slate-100'
                  : 'hover:bg-slate-800'
              }`}
              title="Circle Watch Bubble"
            >
              <Circle className="w-3 h-3" />
              <span>Circle</span>
            </button>
            <button
              type="button"
              onClick={() => onWatchBubbleShapeChange('RECTANGLE')}
              className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                watchBubbleShape === 'RECTANGLE'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : isLightHud
                  ? 'hover:bg-slate-100'
                  : 'hover:bg-slate-800'
              }`}
              title="Rectangle Watch Bubble (Drag for Angle & Length)"
            >
              <Square className="w-3 h-3" />
              <span>Rectangle</span>
            </button>
          </div>
        )}

        <div
          className={`hidden xl:flex items-center px-2.5 py-1.5 rounded-md border text-[11px] font-mono shadow-sm ${
            isLightHud
              ? 'bg-white/92 border-slate-300 text-slate-700'
              : 'bg-slate-900/90 border-slate-700/80 text-slate-300'
          }`}
        >
          {toolMode === 'WATCH_ZONE'
            ? watchBubbleShape === 'RECTANGLE'
              ? 'Click or drag on scope to set center, length & angle'
              : 'Click or drag on scope to set center & radius'
            : toolMode === 'MARKPOINT'
            ? 'Click to place markpoint · Esc cancels'
            : toolMode === 'ANNOTATION_CIRCLE'
            ? 'Click or drag to size annotation zone · Esc cancels'
            : toolMode === 'ANNOTATION_POLYGON'
            ? 'Click vertices · double-click/Enter closes · Esc cancels'
            : toolMode === 'ROUTE'
            ? 'Click waypoints · double-click/Enter finishes · Esc cancels'
            : explorerMode
            ? hideAnnotationTools
              ? 'Scroll zooms to cursor · pick a theatre to draw annotations'
              : 'Scroll zooms to cursor · drawing tools save per theatre'
            : 'Right-drag for instant BRAA · Scroll zooms to cursor'}
        </div>
      </div>
      )}

      {/* Top-Right Zoom & Center Controls */}
      <div
        className={`absolute top-3 right-3 flex items-center gap-1 p-1 rounded-md border z-10 shadow-sm ${
          isLightHud
            ? 'bg-white/95 border-slate-300 text-slate-800'
            : 'bg-slate-900/92 border-slate-700/80 text-slate-200'
        }`}
      >
        <button
          type="button"
          onClick={() =>
            onViewportChange(centerLat, centerLon, clampScaleNm(scaleNmPerScreen * 0.8))
          }
          className={`p-1.5 rounded transition-colors ${
            isLightHud ? 'hover:bg-slate-100' : 'hover:bg-slate-800'
          }`}
          title="Zoom In"
          aria-label="Zoom In"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() =>
            onViewportChange(centerLat, centerLon, clampScaleNm(scaleNmPerScreen * 1.25))
          }
          className={`p-1.5 rounded transition-colors ${
            isLightHud ? 'hover:bg-slate-100' : 'hover:bg-slate-800'
          }`}
          title="Zoom Out"
          aria-label="Zoom Out"
        >
          <Minus className="w-4 h-4" />
        </button>
        <span
          className="px-1 text-[11px] font-mono tabular-nums whitespace-nowrap"
          title="Viewport width"
          aria-label={`Viewport width ${scaleNmPerScreen < 10 ? scaleNmPerScreen.toFixed(1) : Math.round(scaleNmPerScreen)} nautical miles`}
        >
          {scaleNmPerScreen < 10
            ? scaleNmPerScreen.toFixed(1)
            : Math.round(scaleNmPerScreen)}{' '}
          NM
        </span>
        <div className={`w-px h-4 mx-0.5 ${isLightHud ? 'bg-slate-300' : 'bg-slate-700'}`} />
        {onToggleTheaterExtents && (
          <button
            type="button"
            onClick={onToggleTheaterExtents}
            aria-pressed={showTheaterExtents}
            className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              showTheaterExtents
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : isLightHud
                ? 'hover:bg-slate-100'
                : 'hover:bg-slate-800'
            }`}
            title="Toggle theatre bounding extents"
          >
            <SquareDashed className="w-3.5 h-3.5" />
            <span>Extents</span>
          </button>
        )}
        <button
          type="button"
          onClick={onResetView}
          className={`flex items-center gap-1 px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
            isLightHud ? 'hover:bg-slate-100' : 'hover:bg-slate-800'
          }`}
          title="Center on Bullseye"
        >
          <LocateFixed className="w-3.5 h-3.5" />
          <span>Recenter</span>
        </button>
      </div>

      {/* Bottom-Left Cursor Coordinates, Scale Bar & ESRI Attribution */}
      <div
        className={`absolute bottom-3 left-3 flex items-center gap-3 px-3 py-1.5 rounded-md border text-[11px] font-mono tabular-nums pointer-events-none shadow-sm ${
          isLightHud
            ? 'bg-white/95 border-slate-300 text-slate-800'
            : 'bg-slate-900/90 border-slate-700/80 text-slate-200'
        }`}
      >
        <span>{formatCoordinates(cursorGeo.lat, cursorGeo.lon, settings.coordinateFormat)}</span>
        <span className={isLightHud ? 'text-slate-300' : 'text-slate-600'}>|</span>
        <div className="flex items-center gap-2">
          <div
            className={`h-1.5 border-b border-x ${
              isLightHud ? 'border-slate-800' : 'border-cyan-400/80'
            }`}
            style={{ width: `${scaleBar.widthPx}px` }}
          />
          <span>{scaleBar.label}</span>
        </div>
        {activeLayerDef.urlTemplate && (
          <>
            <span className={isLightHud ? 'text-slate-300' : 'text-slate-600'}>|</span>
            <span className="text-[10px] opacity-80">{activeLayerDef.shortLabel} · {activeLayerDef.attribution}</span>
          </>
        )}
      </div>

      {/* Bottom-Right Live Cursor Bullseye Readout (hidden in the fused
          All-theatres view, which has no single bullseye) */}
      {!hideBullseye && (
      <div
        className={`absolute bottom-3 right-3 flex items-center gap-2.5 px-3 py-1.5 rounded-md border font-mono text-xs tabular-nums pointer-events-none shadow-sm ${
          isLightHud
            ? 'bg-white/95 border-slate-300 text-slate-900'
            : 'bg-slate-900/92 border-slate-700/80 text-cyan-300'
        }`}
      >
        <Radar className="w-3.5 h-3.5 opacity-75" />
        <span className="text-[11px] uppercase tracking-wider opacity-70">Bullseye</span>
        <span className="font-semibold">
          {formatBearing(cursorBullseye.bearingDeg)} /{' '}
          {settings.units === 'METRIC'
            ? `${Math.round(cursorBullseye.rangeNm * 1.852)} km`
            : `${Math.round(cursorBullseye.rangeNm)} NM`}
        </span>
        <span className="text-[10px] opacity-60">
          {settings.useMagnetic ? 'MAG' : 'TRUE'}
        </span>
      </div>
      )}
    </div>
  );
};
