import type { Airbase, RadarTrack, WatchZone } from '../types/gci';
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
  return Math.max(2, Math.min(16, zoom));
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
 * Track points draped at ground position. Altitude is drawn by the
 * custom stalk layer; labels are limited to air tracks plus
 * selected/watched so a 1,100-entity picture stays readable.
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
export function staticSourceKey(args: {
  airbases: Airbase[];
  selectedAirbaseId: string | null;
  showAirbases: boolean;
  bullseye: { name: string; lat: number; lon: number };
  ringStepNm: number;
  showRings: boolean;
  watchZones: WatchZone[];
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
  return [
    abs,
    args.selectedAirbaseId ?? '',
    args.showRings ? `${args.bullseye.name}:${args.bullseye.lat},${args.bullseye.lon}:${args.ringStepNm}` : '',
    zones,
  ].join('|');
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
