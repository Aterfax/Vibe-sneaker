import type { Airbase, Annotation, MapExtent, RadarTrack, WatchZone } from '../types/gci';
import { destinationPoint, getWatchZoneRectCorners } from './geo';
import { clampScaleNm } from './scopePerf';

/**
 * Pure helpers for the MapLibre GL 3D layer: viewport scale <-> zoom
 * conversion and GeoJSON builders. Kept free of maplibre-gl imports so
 * they unit-test in Node and don't pull the GL chunk into the bundle.
 */

// MapLibre's world is 512 * 2^zoom CSS pixels wide (512px tiles).
const TILE_PX = 512;
// Earth circumference in NM at the equator (360 * 60).
const EQUATOR_NM = 21600;

export function scaleNmToZoom(scaleNm: number, centerLat: number, widthPx: number): number {
  const width = Math.max(200, widthPx || 1200);
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const zoom = Math.log2((EQUATOR_NM * cosLat * width) / (TILE_PX * clampScaleNm(scaleNm)));
  // Floor 0 (whole world in one 512px tile) so the fused All-theatres
  // scale fits on narrow canvases; MapLibre minZoom matches.
  return Math.max(0, Math.min(16, zoom));
}

export function zoomToScaleNm(zoom: number, centerLat: number, widthPx: number): number {
  const width = Math.max(200, widthPx || 1200);
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const scale = (EQUATOR_NM * cosLat * width) / (TILE_PX * Math.pow(2, zoom));
  return clampScaleNm(scale);
}

export interface GeoJsonFeature {
  type: 'Feature';
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, string | number | boolean>;
}

export interface GeoJsonCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

const fc = (features: GeoJsonFeature[]): GeoJsonCollection => ({
  type: 'FeatureCollection',
  features,
});

const point = (lon: number, lat: number, properties: GeoJsonFeature['properties']): GeoJsonFeature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties,
});

export function coalitionColorKey(coalition: string): 'blue' | 'red' | 'neutral' {
  return coalition === 'BLUE' ? 'blue' : coalition === 'RED' ? 'red' : 'neutral';
}

export interface TrackFeatureOptions {
  selectedIds: ReadonlySet<string>;
  primaryId: string | null;
  showIcons: boolean;
  showLabels: boolean;
}

/**
 * Track points at ground position: ground/sea icons, air-track labels
 * anchored at the ground dot, and hit targets. Air symbols themselves
 * are drawn at altitude by the custom WebGL layer. Labels are limited
 * to air tracks plus selected/watched so a 1,100-entity picture stays
 * readable.
 */
export function buildTrackFeatures(
  tracks: RadarTrack[],
  opts: TrackFeatureOptions
): GeoJsonCollection {
  const features: GeoJsonFeature[] = [];
  for (const t of tracks) {
    const selected = opts.selectedIds.has(t.id);
    const primary = t.id === opts.primaryId;
    const labelWanted =
      opts.showLabels && (t.domain === 'AIR' || selected || !!t.watched);
    // Only properties a layer expression or the click handler reads:
    // every extra field is structured-cloned to the worker at 10 Hz
    // for every track (~4 ms/update at GAW's 1,107-entity peak).
    features.push(
      point(t.lon, t.lat, {
        id: t.id,
        coalition: coalitionColorKey(t.coalition),
        domain: t.domain,
        heading: t.headingDeg,
        label: labelWanted
          ? `${t.callsign}\n${t.domain === 'AIR' ? `FL${String(Math.round(t.altitudeFt / 100)).padStart(3, '0')}` : t.type}`
          : '',
        selected: selected ? 1 : 0,
        primary: primary ? 1 : 0,
        watched: t.watched ? 1 : 0,
        showIcon: opts.showIcons ? 1 : 0,
      })
    );
  }
  return fc(features);
}

export function buildTrailFeatures(
  tracks: RadarTrack[],
  trailLength: number
): GeoJsonCollection {
  if (trailLength <= 0) return fc([]);
  const features: GeoJsonFeature[] = [];
  for (const t of tracks) {
    if (t.domain !== 'AIR' || t.history.length < 2) continue;
    const pts = t.history.slice(-trailLength);
    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [...pts.map((h) => [h.lon, h.lat]), [t.lon, t.lat]],
      },
      properties: { id: t.id, coalition: coalitionColorKey(t.coalition) },
    });
  }
  return fc(features);
}

export function buildAirbaseFeatures(
  airbases: Airbase[],
  selectedId: string | null
): GeoJsonCollection {
  return fc(
    airbases.map((ab) =>
      point(ab.lon, ab.lat, {
        id: ab.id,
        name: ab.icao ? `${ab.icao} ${ab.name}` : ab.name,
        coalition: coalitionColorKey(ab.coalition),
        heading: ab.runwayHdg,
        selected: ab.id === selectedId ? 1 : 0,
      })
    )
  );
}

/** Geodesic circle as a closed line ring. */
export function circleRing(
  lat: number,
  lon: number,
  radiusNm: number,
  segments = 72
): [number, number][] {
  const ring: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const p = destinationPoint(lat, lon, (i / segments) * 360, radiusNm);
    ring.push([p.lon, p.lat]);
  }
  return ring;
}

export function buildRangeRingFeatures(
  bullseye: { name: string; lat: number; lon: number },
  ringStepNm: number,
  ringCount = 6
): GeoJsonCollection {
  const features: GeoJsonFeature[] = [
    point(bullseye.lon, bullseye.lat, { label: bullseye.name, kind: 'bullseye' }),
  ];
  for (let i = 1; i <= ringCount; i++) {
    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: circleRing(bullseye.lat, bullseye.lon, ringStepNm * i),
      },
      properties: { kind: 'ring', rangeNm: ringStepNm * i },
    });
  }
  return fc(features);
}

/** Theatre bounding-extent rectangles as closed polygon rings, with a
 * name label point inside the top-left corner (collision-managed by
 * the symbol layer, so small neighbours drop out at world zoom). */
export function buildExtentFeatures(extents: MapExtent[]): GeoJsonCollection {
  const features: GeoJsonFeature[] = [];
  for (const ext of extents) {
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [ext.minLon, ext.minLat],
            [ext.maxLon, ext.minLat],
            [ext.maxLon, ext.maxLat],
            [ext.minLon, ext.maxLat],
            [ext.minLon, ext.minLat],
          ],
        ],
      },
      properties: { kind: 'extent', name: ext.name ?? '' },
    });
    if (ext.name) {
      features.push(
        point(ext.minLon, ext.maxLat, { kind: 'extent-label', name: ext.name })
      );
    }
  }
  return fc(features);
}

export function buildWatchZoneFeatures(zones: WatchZone[]): GeoJsonCollection {
  const features: GeoJsonFeature[] = [];
  for (const z of zones) {
    if (!z.enabled) continue;
    const ring =
      z.shape === 'CIRCLE'
        ? circleRing(z.lat, z.lon, z.radiusNm)
        : (() => {
            const corners = getWatchZoneRectCorners(z);
            const pts = corners.map((c): [number, number] => [c.lon, c.lat]);
            pts.push(pts[0]);
            return pts;
          })();
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        id: z.id,
        label: z.label,
        alert: z.breachedIds.length > 0 ? 1 : 0,
      },
    });
  }
  return fc(features);
}

/**
 * Change key for the static sources (airbases, range rings, watch
 * zones). They only change on theatre/selection/toggle/zone edits,
 * so re-sending them on every 10 Hz track tick wastes main-thread
 * cloning and worker re-indexing; the component compares this key
 * and only calls setData for them when it changes. Keyed on values,
 * not object identity, because some props are rebuilt per render.
 */
/** Annotation features for 3D: markpoint points, zone polygons, route lines. */
export function buildAnnotationFeatures(
  annotations: Annotation[],
  selectedAnnotationId: string | null
): GeoJsonCollection {
  const features: GeoJsonFeature[] = [];
  for (const ann of annotations) {
    const selected = ann.id === selectedAnnotationId ? 1 : 0;
    if (ann.kind === 'MARKPOINT' && ann.points[0]) {
      features.push(point(ann.points[0].lon, ann.points[0].lat, {
        id: ann.id, kind: 'markpoint', name: ann.name, selected,
      }));
    } else if (ann.kind === 'CIRCLE_ZONE' && ann.points[0]) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [circleRing(ann.points[0].lat, ann.points[0].lon, ann.radiusNm ?? 10)] },
        properties: { id: ann.id, kind: 'zone', name: ann.name, selected },
      });
      features.push(point(ann.points[0].lon, ann.points[0].lat, {
        id: ann.id, kind: 'zone-label', name: ann.name, selected,
      }));
    } else if (ann.kind === 'POLYGON_ZONE' && ann.points.length >= 3) {
      const ring = ann.points.map((pt): [number, number] => [pt.lon, pt.lat]);
      ring.push(ring[0]);
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: { id: ann.id, kind: 'zone', name: ann.name, selected },
      });
      features.push(point(ann.points[0].lon, ann.points[0].lat, {
        id: ann.id, kind: 'zone-label', name: ann.name, selected,
      }));
    } else if (ann.kind === 'ROUTE' && ann.points.length >= 2) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: ann.points.map((pt) => [pt.lon, pt.lat]) },
        properties: { id: ann.id, kind: 'route', name: ann.name, selected },
      });
      ann.points.forEach((pt, i) => {
        features.push(point(pt.lon, pt.lat, {
          id: ann.id, kind: 'waypoint', name: i === 0 ? ann.name : String(i + 1), selected,
        }));
      });
    }
  }
  return fc(features);
}

export function staticSourceKey(args: {
  airbases: Airbase[];
  selectedAirbaseId: string | null;
  showAirbases: boolean;
  bullseye: { name: string; lat: number; lon: number };
  ringStepNm: number;
  showRings: boolean;
  watchZones: WatchZone[];
  annotations?: Annotation[];
  selectedAnnotationId?: string | null;
  extents?: MapExtent[];
  showExtents?: boolean;
}): string {
  const abs = args.showAirbases
    ? args.airbases.map((ab) => `${ab.id}:${ab.coalition}:${ab.runwayHdg}`).join(',')
    : '';
  const zones = args.watchZones
    .map(
      (z) =>
        `${z.id}:${z.enabled ? 1 : 0}:${z.shape}:${z.lat},${z.lon},${z.radiusNm},` +
        `${z.widthNm},${z.heightNm},${z.angleDeg}:${z.breachedIds.length > 0 ? 1 : 0}`
    )
    .join(',');
  const anns = (args.annotations ?? [])
    .map((a) => `${a.id}:${a.kind}:${a.name}:${a.radiusNm ?? ''}:${a.points.map((pt) => `${pt.lat},${pt.lon}`).join(';')}`)
    .join(',');
  return [
    abs,
    anns,
    args.selectedAnnotationId ?? '',
    args.selectedAirbaseId ?? '',
    args.showRings ? `${args.bullseye.name}:${args.bullseye.lat},${args.bullseye.lon}:${args.ringStepNm}` : '',
    zones,
    args.showExtents
      ? (args.extents ?? [])
          .map((e) => `${e.name ?? ''}:${e.minLat},${e.maxLat},${e.minLon},${e.maxLon}`)
          .join(',')
      : '',
  ].join('|');
}

/**
 * Altitude symbology helpers for the custom WebGL layer.
 *
 * The 3D view is true-scale (terrain exaggeration 1.0): an aircraft's
 * symbol sits at its real MSL altitude and a stalk drops to a dot on
 * the terrain beneath it, so nap-of-the-earth flying reads directly
 * as a short stalk and canyon occlusion works via the depth buffer.
 */

export const FT_TO_M = 0.3048;
/** Stalk only drawn when the aircraft is at least this far above terrain. */
export const STALK_MIN_AGL_M = 30;
/**
 * DEM-vs-DCS terrain error band. Real-world DEM and DCS terrain differ
 * by tens of metres in mountains; an aircraft reported slightly below
 * DEM elevation is almost certainly on/near the DCS surface, so clamp
 * it to the terrain instead of burying the symbol. Further below than
 * this is treated as true altitude (genuine canyon/NOE geometry, or
 * bad data) and depth testing will hide it behind terrain, correctly.
 */
export const DEM_ERROR_BAND_M = 60;
/** Ground dot raised this far above terrain to avoid z-fighting. */
export const GROUND_DOT_EPSILON_M = 5;

/** Display altitude (m MSL) for an air track, with the DEM-error clamp. */
export function displayAltitudeM(altitudeFt: number, terrainM: number | null): number {
  const altM = altitudeFt * FT_TO_M;
  if (terrainM !== null && altM < terrainM && terrainM - altM <= DEM_ERROR_BAND_M) {
    return terrainM;
  }
  return altM;
}

/** Whether the altitude stalk is worth drawing (aircraft well above terrain). */
export function stalkVisible(displayAltM: number, terrainM: number | null): boolean {
  return displayAltM - (terrainM ?? 0) > STALK_MIN_AGL_M;
}

/**
 * Chevron outline in local screen coordinates: x right, y forward,
 * unit size (scaled by a pixel size in the shader). Nose, right wing,
 * tail notch, left wing.
 */
export const CHEVRON_OUTLINE: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [0.65, -0.75],
  [0, -0.3],
  [-0.65, -0.75],
];

/** Chevron triangulated as a fan: nose/right/notch + nose/notch/left. */
export function chevronTriangles(scale = 1): Array<[number, number]> {
  const [nose, right, notch, left] = CHEVRON_OUTLINE;
  return [nose, right, notch, nose, notch, left].map(
    ([x, y]) => [x * scale, y * scale] as [number, number]
  );
}

/** Ring outline (line segments) in local screen coordinates. */
export function ringSegments(radius: number, segments = 28): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    pts.push([Math.cos(a0) * radius, Math.sin(a0) * radius]);
    pts.push([Math.cos(a1) * radius, Math.sin(a1) * radius]);
  }
  return pts;
}

/** Nearest projected point within radiusPx of a click, or null. */
export function nearestPick<T extends { x: number; y: number }>(
  points: readonly T[],
  click: { x: number; y: number },
  radiusPx: number
): T | null {
  let best: T | null = null;
  let bestDist = radiusPx;
  for (const p of points) {
    const d = Math.hypot(p.x - click.x, p.y - click.y);
    if (d <= bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

/** Hostile threat rings, capped for performance (nearest the centre first). */
export function buildThreatRingFeatures(
  tracks: RadarTrack[],
  centerLat: number,
  centerLon: number,
  cap = 100
): GeoJsonCollection {
  const hostiles = tracks
    .filter((t) => t.coalition === 'RED' && t.domain === 'AIR' && (t.threatRadiusNm ?? 0) > 0)
    .map((t) => ({
      t,
      d: Math.hypot(t.lat - centerLat, (t.lon - centerLon) * Math.cos((centerLat * Math.PI) / 180)),
    }))
    .sort((a, b) => a.d - b.d)
    .slice(0, cap);
  return fc(
    hostiles.map(({ t }) => ({
      type: 'Feature' as const,
      geometry: {
        type: 'LineString',
        coordinates: circleRing(t.lat, t.lon, t.threatRadiusNm as number, 48),
      },
      properties: { id: t.id },
    }))
  );
}
