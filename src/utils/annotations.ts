/**
 * Operator-drawn annotations (markpoints, circle/polygon zones, routes):
 * sanitisation of untrusted stored/imported data, pure geometry helpers,
 * and GeoJSON / KML / CSV export plus GeoJSON / KML import.
 *
 * Everything here is pure and DOM-free (KML is parsed with string/regex
 * scanning, not DOMParser) so it runs identically in the browser and in
 * Node tests. Annotations are operator state only; nothing here talks to
 * the server.
 */
import type { Annotation, AnnotationKind, CoordinateFormat, GeoPoint } from '../types/gci';
import { bearingDeg, destinationPoint, distanceNm, normalizeAngle } from './geo';
import { formatCoordinates } from './coords';
import { buildCsv } from './csv';

export const MAX_ANNOTATIONS_PER_THEATER = 200;
export const MAX_ANNOTATION_POINTS = 200;
export const MAX_ANNOTATION_NAME = 60;

/** Import text cap (characters, ~2 MB) for GeoJSON/KML parsing. */
export const MAX_ANNOTATION_IMPORT_CHARS = 2 * 1024 * 1024;

const MAX_ANNOTATION_ID = 80;
const MIN_CIRCLE_RADIUS_NM = 0.5;
const MAX_CIRCLE_RADIUS_NM = 500;
const DEFAULT_CIRCLE_RADIUS_NM = 10;
/** Matches geo.ts so areas agree with its distances/bearings. */
const EARTH_RADIUS_NM = 3440.065;
const DEG_TO_RAD = Math.PI / 180;

const ANNOTATION_KINDS: readonly AnnotationKind[] = [
  'MARKPOINT',
  'CIRCLE_ZONE',
  'POLYGON_ZONE',
  'ROUTE',
];

const DEFAULT_NAMES: Record<AnnotationKind, string> = {
  MARKPOINT: 'Markpoint',
  CIRCLE_ZONE: 'Circle Zone',
  POLYGON_ZONE: 'Polygon Zone',
  ROUTE: 'Route',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidKind(value: unknown): value is AnnotationKind {
  return typeof value === 'string' && (ANNOTATION_KINDS as readonly string[]).includes(value);
}

function sanitizePoint(raw: unknown): GeoPoint | null {
  if (!isRecord(raw)) return null;
  const { lat, lon } = raw;
  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon) ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  return { lat, lon };
}

function clampCircleRadiusNm(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(MAX_CIRCLE_RADIUS_NM, Math.max(MIN_CIRCLE_RADIUS_NM, raw))
    : DEFAULT_CIRCLE_RADIUS_NM;
}

/**
 * Validate one annotation from untrusted input (localStorage, imports).
 * Returns a fresh, capped copy or null when it cannot be made valid:
 * unknown kind, missing/blank id, or too few usable points for the kind
 * (markpoint/circle >= 1 — only the first point is kept — polygon >= 3,
 * route >= 2). Invalid points are dropped; names are trimmed, capped,
 * and defaulted per kind; circle radius is clamped to 0.5..500 NM.
 */
export function sanitizeAnnotation(raw: unknown): Annotation | null {
  if (!isRecord(raw)) return null;
  if (!isValidKind(raw.kind)) return null;
  const kind = raw.kind;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const id = raw.id.trim().slice(0, MAX_ANNOTATION_ID);
  if (!Array.isArray(raw.points)) return null;

  const points: GeoPoint[] = [];
  for (const entry of raw.points) {
    const point = sanitizePoint(entry);
    if (point) points.push(point);
    if (points.length >= MAX_ANNOTATION_POINTS) break;
  }

  const minPoints = kind === 'POLYGON_ZONE' ? 3 : kind === 'ROUTE' ? 2 : 1;
  if (points.length < minPoints) return null;

  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim().slice(0, MAX_ANNOTATION_NAME)
      : DEFAULT_NAMES[kind];

  const annotation: Annotation = {
    id,
    kind,
    name,
    points: kind === 'MARKPOINT' || kind === 'CIRCLE_ZONE' ? points.slice(0, 1) : points,
  };
  if (kind === 'CIRCLE_ZONE') annotation.radiusNm = clampCircleRadiusNm(raw.radiusNm);
  return annotation;
}

/**
 * Sanitise a list of annotations: invalid entries dropped, duplicate ids
 * dropped (first wins), capped at MAX_ANNOTATIONS_PER_THEATER.
 */
export function sanitizeAnnotations(raw: unknown): Annotation[] {
  if (!Array.isArray(raw)) return [];
  const out: Annotation[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const annotation = sanitizeAnnotation(entry);
    if (!annotation || seen.has(annotation.id)) continue;
    seen.add(annotation.id);
    out.push(annotation);
    if (out.length >= MAX_ANNOTATIONS_PER_THEATER) break;
  }
  return out;
}

export function newAnnotationId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    try {
      return cryptoObj.randomUUID();
    } catch {
      // Fall through to the non-crypto fallback below.
    }
  }
  const random = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `ann-${Date.now().toString(36)}-${random}`;
}

// --- Geometry ------------------------------------------------------------

export interface RouteLeg {
  from: GeoPoint;
  to: GeoPoint;
  bearingTrueDeg: number;
  bearingMagDeg: number;
  distanceNm: number;
  cumulativeNm: number;
}

/** Per-leg bearing/distance for a route; magnetic = true - variation. */
export function routeLegs(points: readonly GeoPoint[], magneticVarDeg = 0): RouteLeg[] {
  const magVar = Number.isFinite(magneticVarDeg) ? magneticVarDeg : 0;
  const legs: RouteLeg[] = [];
  let cumulativeNm = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const bearingTrueDeg = bearingDeg(from.lat, from.lon, to.lat, to.lon);
    const legDistanceNm = distanceNm(from.lat, from.lon, to.lat, to.lon);
    cumulativeNm += legDistanceNm;
    legs.push({
      from: { lat: from.lat, lon: from.lon },
      to: { lat: to.lat, lon: to.lon },
      bearingTrueDeg,
      bearingMagDeg: normalizeAngle(bearingTrueDeg - magVar),
      distanceNm: legDistanceNm,
      cumulativeNm,
    });
  }
  return legs;
}

function stripClosingPoint(points: readonly GeoPoint[]): GeoPoint[] {
  const copy = points.map((p) => ({ lat: p.lat, lon: p.lon }));
  if (copy.length > 1) {
    const first = copy[0];
    const last = copy[copy.length - 1];
    if (first.lat === last.lat && first.lon === last.lon) copy.pop();
  }
  return copy;
}

/**
 * Spherical polygon area in NM^2 (Chamberlain–Duquette). Vertices may be
 * given open or closed; fewer than 3 vertices give 0.
 */
export function polygonAreaNm2(points: readonly GeoPoint[]): number {
  const vertices = stripClosingPoint(points).filter(
    (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)
  );
  if (vertices.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    total +=
      (b.lon - a.lon) *
      DEG_TO_RAD *
      (2 + Math.sin(a.lat * DEG_TO_RAD) + Math.sin(b.lat * DEG_TO_RAD));
  }
  return Math.abs((total * EARTH_RADIUS_NM * EARTH_RADIUS_NM) / 2);
}

export function circleAreaNm2(radiusNm: number): number {
  if (!Number.isFinite(radiusNm) || radiusNm <= 0) return 0;
  return Math.PI * radiusNm * radiusNm;
}

/**
 * Representative centre: the mark/circle centre itself, otherwise the
 * mean of the polygon vertices / route waypoints. {0, 0} if empty.
 */
export function annotationCentroid(annotation: Annotation): GeoPoint {
  const points =
    annotation.kind === 'POLYGON_ZONE'
      ? stripClosingPoint(annotation.points)
      : annotation.points;
  if (points.length === 0) return { lat: 0, lon: 0 };
  if (annotation.kind === 'MARKPOINT' || annotation.kind === 'CIRCLE_ZONE') {
    return { lat: points[0].lat, lon: points[0].lon };
  }
  let lat = 0;
  let lon = 0;
  for (const point of points) {
    lat += point.lat;
    lon += point.lon;
  }
  return { lat: lat / points.length, lon: lon / points.length };
}

/**
 * Closed ring approximating a circle (first point repeated at the end),
 * starting due north of the centre and running clockwise.
 */
export function circlePolygonPoints(
  centre: GeoPoint,
  radiusNm: number,
  segments = 64
): GeoPoint[] {
  const count =
    Number.isFinite(segments) && segments >= 3 ? Math.min(720, Math.floor(segments)) : 64;
  const radius = Number.isFinite(radiusNm) ? Math.max(0, radiusNm) : 0;
  const ring: GeoPoint[] = [];
  for (let i = 0; i < count; i++) {
    ring.push(destinationPoint(centre.lat, centre.lon, (i * 360) / count, radius));
  }
  ring.push({ lat: ring[0].lat, lon: ring[0].lon });
  return ring;
}

// --- Export --------------------------------------------------------------

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function closedRing(points: readonly GeoPoint[]): GeoPoint[] {
  const ring = stripClosingPoint(points);
  if (ring.length > 0) ring.push({ lat: ring[0].lat, lon: ring[0].lon });
  return ring;
}

/**
 * GeoJSON FeatureCollection. Circles export as an approximating Polygon
 * plus exact centreLat/centreLon/radiusNm properties, routes carry a
 * per-leg `legs` property array (true bearings), so our own import
 * round-trips kind/name/points exactly.
 */
export function annotationsToGeoJson(
  annotations: readonly Annotation[],
  theaterName?: string
): string {
  const features = sanitizeAnnotations(annotations).map((annotation) => {
    const properties: Record<string, unknown> = {
      linesmanKind: annotation.kind,
      name: annotation.name,
    };
    let geometry: Record<string, unknown>;
    switch (annotation.kind) {
      case 'MARKPOINT': {
        const p = annotation.points[0];
        geometry = { type: 'Point', coordinates: [p.lon, p.lat] };
        break;
      }
      case 'CIRCLE_ZONE': {
        const centre = annotation.points[0];
        const radiusNm = annotation.radiusNm ?? DEFAULT_CIRCLE_RADIUS_NM;
        properties.radiusNm = radiusNm;
        properties.centreLat = centre.lat;
        properties.centreLon = centre.lon;
        geometry = {
          type: 'Polygon',
          coordinates: [
            circlePolygonPoints(centre, radiusNm).map((p) => [p.lon, p.lat]),
          ],
        };
        break;
      }
      case 'POLYGON_ZONE':
        geometry = {
          type: 'Polygon',
          coordinates: [closedRing(annotation.points).map((p) => [p.lon, p.lat])],
        };
        break;
      case 'ROUTE':
        properties.legs = routeLegs(annotation.points).map((leg) => ({
          bearingTrueDeg: round(leg.bearingTrueDeg, 3),
          distanceNm: round(leg.distanceNm, 3),
          cumulativeNm: round(leg.cumulativeNm, 3),
        }));
        geometry = {
          type: 'LineString',
          coordinates: annotation.points.map((p) => [p.lon, p.lat]),
        };
        break;
    }
    return { type: 'Feature', id: annotation.id, properties, geometry };
  });

  const collection: Record<string, unknown> = { type: 'FeatureCollection' };
  if (theaterName && theaterName.trim()) collection.name = theaterName.trim();
  collection.features = features;
  return JSON.stringify(collection, null, 2) + '\n';
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function kmlCoordinates(points: readonly GeoPoint[]): string {
  return points.map((p) => `${p.lon},${p.lat},0`).join(' ');
}

/**
 * KML Document, one Placemark per annotation. ExtendedData carries
 * linesmanKind (plus radiusNm and exact centre for circles, and the
 * annotation id) so our own import round-trips exactly; other tools
 * just see ordinary Point/LineString/Polygon placemarks.
 */
export function annotationsToKml(
  annotations: readonly Annotation[],
  theaterName?: string
): string {
  const placemarks = sanitizeAnnotations(annotations).map((annotation) => {
    const data: [string, string][] = [
      ['linesmanKind', annotation.kind],
      ['annotationId', annotation.id],
    ];
    let geometry: string;
    switch (annotation.kind) {
      case 'MARKPOINT':
        geometry = `<Point><coordinates>${kmlCoordinates(annotation.points)}</coordinates></Point>`;
        break;
      case 'CIRCLE_ZONE': {
        const centre = annotation.points[0];
        const radiusNm = annotation.radiusNm ?? DEFAULT_CIRCLE_RADIUS_NM;
        data.push(['radiusNm', String(radiusNm)]);
        data.push(['centreLat', String(centre.lat)]);
        data.push(['centreLon', String(centre.lon)]);
        geometry =
          `<Polygon><outerBoundaryIs><LinearRing><coordinates>` +
          `${kmlCoordinates(circlePolygonPoints(centre, radiusNm))}` +
          `</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
        break;
      }
      case 'POLYGON_ZONE':
        geometry =
          `<Polygon><outerBoundaryIs><LinearRing><coordinates>` +
          `${kmlCoordinates(closedRing(annotation.points))}` +
          `</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
        break;
      case 'ROUTE':
        geometry = `<LineString><coordinates>${kmlCoordinates(annotation.points)}</coordinates></LineString>`;
        break;
    }
    const extendedData =
      '<ExtendedData>' +
      data
        .map(
          ([key, value]) =>
            `<Data name="${escapeXml(key)}"><value>${escapeXml(value)}</value></Data>`
        )
        .join('') +
      '</ExtendedData>';
    return (
      `<Placemark><name>${escapeXml(annotation.name)}</name>${extendedData}${geometry}</Placemark>`
    );
  });

  const documentName =
    theaterName && theaterName.trim() ? theaterName.trim() : 'Linesman annotations';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    `<name>${escapeXml(documentName)}</name>` +
    placemarks.join('') +
    '</Document></kml>\n'
  );
}

export interface AnnotationCsvOptions {
  coordinateFormat?: CoordinateFormat;
  magneticVarDeg?: number;
}

/**
 * One row per point/waypoint (point_index is 1-based). Leg columns are
 * filled only on route waypoints after the first, with the magnetic
 * bearing of the leg arriving at that waypoint; radius_nm only on
 * circle rows.
 */
export function annotationsToCsv(
  annotations: readonly Annotation[],
  opts: AnnotationCsvOptions = {}
): string {
  const coordinateFormat = opts.coordinateFormat ?? 'DDM';
  const magneticVarDeg = opts.magneticVarDeg ?? 0;
  const rows: (string | number)[][] = [];
  for (const annotation of sanitizeAnnotations(annotations)) {
    const legs =
      annotation.kind === 'ROUTE' ? routeLegs(annotation.points, magneticVarDeg) : [];
    annotation.points.forEach((point, index) => {
      const leg = index > 0 ? legs[index - 1] : undefined;
      rows.push([
        annotation.id,
        annotation.kind,
        index + 1,
        annotation.name,
        point.lat.toFixed(6),
        point.lon.toFixed(6),
        formatCoordinates(point.lat, point.lon, coordinateFormat),
        leg ? leg.bearingMagDeg.toFixed(1) : '',
        leg ? leg.distanceNm.toFixed(2) : '',
        leg ? leg.cumulativeNm.toFixed(2) : '',
        annotation.kind === 'CIRCLE_ZONE'
          ? String(annotation.radiusNm ?? DEFAULT_CIRCLE_RADIUS_NM)
          : '',
      ]);
    });
  }
  return buildCsv(
    [
      'annotation',
      'kind',
      'point_index',
      'name',
      'lat',
      'lon',
      'coordinates',
      'leg_bearing_deg',
      'leg_distance_nm',
      'cumulative_nm',
      'radius_nm',
    ],
    rows
  );
}

// --- Import --------------------------------------------------------------

interface AnnotationCandidate {
  id?: string;
  kind: AnnotationKind;
  name?: string;
  points: GeoPoint[];
  radiusNm?: number;
}

/**
 * Turn import candidates into sanitised annotations, generating a fresh
 * id whenever one is missing or duplicates an already-accepted id.
 */
function finalizeCandidates(candidates: readonly AnnotationCandidate[]): Annotation[] {
  const out: Annotation[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    let id = candidate.id?.trim() ? candidate.id.trim().slice(0, MAX_ANNOTATION_ID) : '';
    if (!id || seen.has(id)) {
      do {
        id = newAnnotationId();
      } while (seen.has(id));
    }
    const annotation = sanitizeAnnotation({ ...candidate, id });
    if (!annotation) continue;
    seen.add(annotation.id);
    out.push(annotation);
    if (out.length >= MAX_ANNOTATIONS_PER_THEATER) break;
  }
  return out;
}

function checkImportText(text: unknown, format: string): string {
  if (typeof text !== 'string') {
    throw new Error(`Invalid ${format}: input is empty.`);
  }
  if (text.length > MAX_ANNOTATION_IMPORT_CHARS) {
    throw new Error(
      `Invalid ${format}: input exceeds the 2 MB import limit (${text.length} characters).`
    );
  }
  if (!text.trim()) {
    throw new Error(`Invalid ${format}: input is empty.`);
  }
  return text;
}

function numericValue(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function centreFromProperties(
  properties: Record<string, unknown>
): GeoPoint | null {
  const lat = numericValue(properties.centreLat);
  const lon = numericValue(properties.centreLon);
  if (lat === undefined || lon === undefined) return null;
  return sanitizePoint({ lat, lon });
}

function meanPoint(points: readonly GeoPoint[]): GeoPoint | null {
  const stripped = stripClosingPoint(points);
  if (stripped.length === 0) return null;
  let lat = 0;
  let lon = 0;
  for (const point of stripped) {
    lat += point.lat;
    lon += point.lon;
  }
  return { lat: lat / stripped.length, lon: lon / stripped.length };
}

/**
 * Resolve a candidate from a kind hint plus extracted geometry points.
 * A linesmanKind hint wins over the geometry-derived kind; for circles
 * the centre comes from exact centre properties when present, else the
 * single point, else the centroid of the ring/line points.
 */
function candidateFromGeometry(
  kindHint: unknown,
  geometryKind: AnnotationKind,
  geometryPoints: GeoPoint[],
  properties: Record<string, unknown>,
  id: string | undefined,
  name: string | undefined
): AnnotationCandidate | null {
  const kind = isValidKind(kindHint) ? kindHint : geometryKind;
  if (kind === 'CIRCLE_ZONE') {
    const centre =
      centreFromProperties(properties) ??
      (geometryKind === 'MARKPOINT' ? geometryPoints[0] : meanPoint(geometryPoints));
    if (!centre) return null;
    return {
      id,
      kind,
      name,
      points: [centre],
      radiusNm: numericValue(properties.radiusNm),
    };
  }
  const points =
    kind === 'POLYGON_ZONE' ? stripClosingPoint(geometryPoints) : geometryPoints;
  return { id, kind, name, points };
}

function geoJsonCoordPoint(raw: unknown): GeoPoint | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const [lon, lat] = raw;
  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  return sanitizePoint({ lat, lon });
}

function geoJsonCoordList(raw: unknown): GeoPoint[] {
  if (!Array.isArray(raw)) return [];
  const points: GeoPoint[] = [];
  for (const entry of raw) {
    const point = geoJsonCoordPoint(entry);
    if (point) points.push(point);
    if (points.length > MAX_ANNOTATION_POINTS) break;
  }
  return points;
}

function geoJsonGeometryCandidate(
  geometry: unknown,
  properties: Record<string, unknown>,
  id: string | undefined,
  name: string | undefined
): AnnotationCandidate | null {
  if (!isRecord(geometry) || typeof geometry.type !== 'string') return null;
  switch (geometry.type) {
    case 'Point': {
      const point = geoJsonCoordPoint(geometry.coordinates);
      if (!point) return null;
      return candidateFromGeometry(
        properties.linesmanKind,
        'MARKPOINT',
        [point],
        properties,
        id,
        name
      );
    }
    case 'LineString':
      return candidateFromGeometry(
        properties.linesmanKind,
        'ROUTE',
        geoJsonCoordList(geometry.coordinates),
        properties,
        id,
        name
      );
    case 'Polygon': {
      const rings = Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
      return candidateFromGeometry(
        properties.linesmanKind,
        'POLYGON_ZONE',
        geoJsonCoordList(rings[0]),
        properties,
        id,
        name
      );
    }
    default:
      // Multi*/GeometryCollection etc. are not annotations; skip them
      // rather than failing the whole import.
      return null;
  }
}

function geoJsonFeatureCandidate(feature: unknown): AnnotationCandidate | null {
  if (!isRecord(feature)) return null;
  const properties = isRecord(feature.properties) ? feature.properties : {};
  const rawId = feature.id ?? properties.id ?? properties.annotationId;
  const id =
    typeof rawId === 'string' && rawId.trim()
      ? rawId
      : typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : undefined;
  const rawName = properties.name ?? properties.title;
  const name =
    typeof rawName === 'string'
      ? rawName
      : typeof rawName === 'number' && Number.isFinite(rawName)
        ? String(rawName)
        : undefined;
  return geoJsonGeometryCandidate(feature.geometry, properties, id, name);
}

/**
 * Parse GeoJSON (FeatureCollection, single Feature, or bare geometry).
 * Point -> markpoint, LineString -> route, Polygon -> polygon zone,
 * unless properties.linesmanKind says otherwise (a CIRCLE_ZONE polygon
 * becomes a circle at its centre properties / ring centroid). Throws on
 * malformed or oversize input; unusable features are skipped.
 */
export function parseAnnotationsGeoJson(text: string): Annotation[] {
  const input = checkImportText(text, 'GeoJSON');
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new Error('Invalid GeoJSON: input is not valid JSON.');
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    throw new Error('Invalid GeoJSON: expected a FeatureCollection, Feature, or geometry.');
  }

  const candidates: AnnotationCandidate[] = [];
  if (parsed.type === 'FeatureCollection') {
    if (!Array.isArray(parsed.features)) {
      throw new Error('Invalid GeoJSON: FeatureCollection has no features array.');
    }
    for (const feature of parsed.features) {
      const candidate = geoJsonFeatureCandidate(feature);
      if (candidate) candidates.push(candidate);
    }
  } else if (parsed.type === 'Feature') {
    const candidate = geoJsonFeatureCandidate(parsed);
    if (candidate) candidates.push(candidate);
  } else if (
    ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon'].includes(
      parsed.type
    )
  ) {
    const candidate = geoJsonGeometryCandidate(parsed, {}, undefined, undefined);
    if (candidate) candidates.push(candidate);
  } else {
    throw new Error(
      `Invalid GeoJSON: unsupported top-level type "${parsed.type.slice(0, 40)}".`
    );
  }
  return finalizeCandidates(candidates);
}

function unescapeXml(text: string): string {
  const trimmed = text.trim();
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(trimmed);
  if (cdata) return cdata[1];
  return trimmed
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const PLACEMARK_RE = /<(?:\w+:)?Placemark\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Placemark>/gi;

function kmlPlacemarkCandidate(body: string): AnnotationCandidate | null {
  const nameMatch = /<(?:\w+:)?name\b[^>]*>([\s\S]*?)<\/(?:\w+:)?name>/i.exec(body);
  const name = nameMatch ? unescapeXml(nameMatch[1]) : undefined;

  const properties: Record<string, unknown> = {};
  const dataRe =
    /<(?:\w+:)?(?:Data|SimpleData)\b[^>]*\bname\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/(?:\w+:)?(?:Data|SimpleData)>/gi;
  for (const match of body.matchAll(dataRe)) {
    const key = match[1] ?? match[2];
    const inner = match[3];
    const valueMatch = /<(?:\w+:)?value\b[^>]*>([\s\S]*?)<\/(?:\w+:)?value>/i.exec(inner);
    properties[key] = unescapeXml(valueMatch ? valueMatch[1] : inner);
  }

  // First geometry element wins (MultiGeometry: first child geometry).
  const geometryTags: [RegExp, AnnotationKind][] = [
    [/<(?:\w+:)?Point\b/i, 'MARKPOINT'],
    [/<(?:\w+:)?LineString\b/i, 'ROUTE'],
    [/<(?:\w+:)?Polygon\b/i, 'POLYGON_ZONE'],
    [/<(?:\w+:)?LinearRing\b/i, 'POLYGON_ZONE'],
  ];
  let geometryKind: AnnotationKind | null = null;
  let geometryIndex = Number.POSITIVE_INFINITY;
  for (const [pattern, kind] of geometryTags) {
    const match = pattern.exec(body);
    if (match && match.index < geometryIndex) {
      geometryIndex = match.index;
      geometryKind = kind;
    }
  }
  if (!geometryKind) return null;

  const coordinatesMatch = /<(?:\w+:)?coordinates\b[^>]*>([\s\S]*?)<\/(?:\w+:)?coordinates>/i.exec(
    body.slice(geometryIndex)
  );
  if (!coordinatesMatch) return null;
  const points: GeoPoint[] = [];
  for (const tuple of coordinatesMatch[1].trim().split(/\s+/)) {
    if (!tuple) continue;
    const [lonText, latText] = tuple.split(',');
    const lon = Number(lonText);
    const lat = Number(latText);
    const point = sanitizePoint({ lat, lon });
    if (point) points.push(point);
    if (points.length > MAX_ANNOTATION_POINTS) break;
  }
  if (points.length === 0) return null;

  const rawId = properties.annotationId ?? properties.id;
  const id = typeof rawId === 'string' && rawId.trim() ? rawId : undefined;
  return candidateFromGeometry(properties.linesmanKind, geometryKind, points, properties, id, name);
}

/**
 * Parse KML placemarks without a DOM (regex/string scanning, so it runs
 * in Node). Point -> markpoint, LineString -> route, Polygon/LinearRing
 * -> polygon zone, unless ExtendedData linesmanKind says otherwise.
 * Throws on malformed or oversize input; placemarks without usable
 * geometry are skipped.
 */
export function parseAnnotationsKml(text: string): Annotation[] {
  const input = checkImportText(text, 'KML');
  if (!/<(?:\w+:)?(?:kml|Placemark)\b/i.test(input)) {
    throw new Error('Invalid KML: no <kml> document or <Placemark> elements found.');
  }
  const bodies = [...input.matchAll(PLACEMARK_RE)].map((match) => match[1]);
  if (bodies.length === 0) {
    if (/<(?:\w+:)?Placemark\b/i.test(input)) {
      throw new Error('Invalid KML: malformed <Placemark> elements (unclosed?).');
    }
    return [];
  }
  const candidates: AnnotationCandidate[] = [];
  for (const body of bodies) {
    const candidate = kmlPlacemarkCandidate(body);
    if (candidate) candidates.push(candidate);
  }
  return finalizeCandidates(candidates);
}

/**
 * Import dispatch by filename extension, falling back to content
 * sniffing. CSV is export-only; KMZ (zipped KML) is not supported.
 */
export function parseAnnotationsFile(text: string, filename?: string): Annotation[] {
  const lower = (filename ?? '').toLowerCase();
  if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
    return parseAnnotationsGeoJson(text);
  }
  if (lower.endsWith('.kml')) return parseAnnotationsKml(text);
  if (lower.endsWith('.kmz')) {
    throw new Error('Unsupported annotation file: KMZ is not supported; export plain KML instead.');
  }
  if (lower.endsWith('.csv')) {
    throw new Error('Unsupported annotation file: CSV is export-only; import GeoJSON or KML.');
  }
  const trimmed = typeof text === 'string' ? text.trimStart() : '';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseAnnotationsGeoJson(text);
  }
  if (trimmed.startsWith('<')) return parseAnnotationsKml(text);
  throw new Error(
    'Unsupported annotation file: could not recognise GeoJSON or KML content.'
  );
}
