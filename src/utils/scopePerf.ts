import { destinationPoint, normalizeAngle } from './geo';
import type { GeoPoint, RadarTrack, TrackProximityAlert, UnitSystem } from '../types/gci';
import { bearingDeg, distanceNm } from './geo';

/** Closest zoom: 4 NM across the screen puts a ~1-2 NM runway/airfield
 * across most of the viewport. */
export const MIN_SCALE_NM = 4;
/** Widest zoom: near whole-world, so the fused All-theatres explorer
 * view (airbases spanning lon -118..146) fits with headroom on
 * wide/short viewports. A single theatre still defaults to its own
 * whole-theatre scale; this only raises how far back zoom may go. */
export const MAX_SCALE_NM = 20000;

export function clampScaleNm(scaleNm: number): number {
  if (!Number.isFinite(scaleNm)) return MAX_SCALE_NM;
  return Math.max(MIN_SCALE_NM, Math.min(MAX_SCALE_NM, scaleNm));
}

/** Bullseye range-ring spacing for a given scale, so rings stay visible
 * (and uncrowded) from whole-theatre down to airfield zoom. */
export function ringStepNm(scaleNmPerScreen: number): number {
  if (scaleNmPerScreen > 4000) return 1000;
  if (scaleNmPerScreen > 1500) return 500;
  if (scaleNmPerScreen > 700) return 200;
  if (scaleNmPerScreen > 240) return 40;
  if (scaleNmPerScreen > 110) return 25;
  if (scaleNmPerScreen > 40) return 10;
  if (scaleNmPerScreen > 12) return 5;
  return 1;
}

/** Lat/lon graticule spacing in degrees for a given scale. */
export function gridStepDeg(scaleNmPerScreen: number): number {
  if (scaleNmPerScreen > 8000) return 20;
  if (scaleNmPerScreen > 3000) return 10;
  if (scaleNmPerScreen > 1200) return 5;
  if (scaleNmPerScreen > 150) return 1;
  if (scaleNmPerScreen > 60) return 0.5;
  if (scaleNmPerScreen > 25) return 0.25;
  if (scaleNmPerScreen > 10) return 0.1;
  if (scaleNmPerScreen > 5) return 0.05;
  return 0.02;
}

/** Round distances (NM) a scale bar may represent, ascending. */
const SCALE_BAR_STEPS_NM = [
  0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 25, 50, 75, 100, 150, 200, 300,
  500, 750, 1000, 1500, 2000, 3000, 5000,
];

export interface ScaleBarChoice {
  distanceNm: number;
  widthPx: number;
  label: string;
}

/**
 * Pick the largest round distance whose bar fits within maxWidthPx (and is
 * at least minWidthPx when possible). The returned width is the true pixel
 * width of that distance at the current scale — never clamped separately
 * from the label, which is what made the old bar lie at high zoom.
 */
export function chooseScaleBar(
  pixelsPerNm: number,
  units: UnitSystem,
  maxWidthPx = 120
): ScaleBarChoice {
  const ppn = Number.isFinite(pixelsPerNm) && pixelsPerNm > 0 ? pixelsPerNm : 1;
  let chosen = SCALE_BAR_STEPS_NM[0];
  for (const step of SCALE_BAR_STEPS_NM) {
    if (step * ppn <= maxWidthPx) chosen = step;
    else break;
  }
  // If even the smallest step overflows (extreme zoom), keep it and report
  // its true width rather than silently shrinking the bar.
  const widthPx = Math.max(1, Math.round(chosen * ppn));
  const label =
    units === 'METRIC'
      ? `${formatTrimmed(chosen * 1.852)} km`
      : `${formatTrimmed(chosen)} NM`;
  return { distanceNm: chosen, widthPx, label };
}

function formatTrimmed(value: number): string {
  if (Number.isInteger(value)) return String(value);
  // Two decimals so sub-NM bars stay truthful (0.25 NM = 0.46 km, not 0.5).
  return value.toFixed(2).replace(/0$/, '').replace(/\.$/, '');
}

export interface LabelCandidate {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Higher wins when labels overlap. */
  priority: number;
}

export interface PlacedLabel extends LabelCandidate {
  /** Top-left after clamping inside the viewport. */
  placedX: number;
  placedY: number;
}

/**
 * Greedy label declutter: consider candidates highest-priority first, keep a
 * label only if its (viewport-clamped) box does not overlap an already-kept
 * label. Returns placements for the kept labels.
 */
export function declutterLabels<T extends LabelCandidate>(
  candidates: T[],
  viewportWidth: number,
  viewportHeight: number,
  paddingPx = 2
): (T & { placedX: number; placedY: number })[] {
  const sorted = [...candidates].sort((a, b) => b.priority - a.priority);
  const placed: (T & { placedX: number; placedY: number })[] = [];
  for (const cand of sorted) {
    const placedX = clamp(cand.x, 2, Math.max(2, viewportWidth - cand.width - 2));
    const placedY = clamp(cand.y, 2, Math.max(2, viewportHeight - cand.height - 2));
    const overlaps = placed.some(
      (p) =>
        placedX < p.placedX + p.width + paddingPx &&
        placedX + cand.width + paddingPx > p.placedX &&
        placedY < p.placedY + p.height + paddingPx &&
        placedY + cand.height + paddingPx > p.placedY
    );
    if (!overlaps) placed.push({ ...cand, placedX, placedY });
  }
  return placed;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Priority for track data blocks: selected/watched/hostile first. */
export function trackLabelPriority(
  track: Pick<RadarTrack, 'coalition' | 'domain' | 'watched' | 'groupSize'>,
  isSelected: boolean,
  isHovered: boolean
): number {
  let priority = track.domain === 'GROUND' ? 30 : track.coalition === 'RED' ? 60 : track.coalition === 'BLUE' ? 50 : 40;
  if (track.watched) priority += 25;
  if (isHovered) priority += 40;
  if (isSelected) priority += 60;
  priority += Math.min(10, (track.groupSize ?? 1) - 1);
  return priority;
}

export function isPointOnScreen(
  x: number,
  y: number,
  width: number,
  height: number,
  marginPx = 60
): boolean {
  return x >= -marginPx && x <= width + marginPx && y >= -marginPx && y <= height + marginPx;
}

export function circleIntersectsScreen(
  x: number,
  y: number,
  radiusPx: number,
  width: number,
  height: number
): boolean {
  return (
    x + radiusPx >= 0 && x - radiusPx <= width && y + radiusPx >= 0 && y - radiusPx <= height
  );
}

/**
 * Points on a true ground-distance ring around a centre, for projection by
 * the caller. A screen-space circle is wrong under Mercator because scale
 * varies with latitude; sampling destination points keeps every point on
 * the ring exactly radiusNm from the centre.
 */
export function geodesicRingPoints(
  centerLat: number,
  centerLon: number,
  radiusNm: number,
  segments = 72
): GeoPoint[] {
  const points: GeoPoint[] = [];
  const count = Math.max(12, Math.floor(segments));
  for (let i = 0; i <= count; i++) {
    points.push(destinationPoint(centerLat, centerLon, (i / count) * 360, radiusNm));
  }
  return points;
}

/** Screen-space angle (radians) for a bullseye spoke labelled with a bearing. */
export function spokeScreenAngleRad(
  labelledBearingDeg: number,
  useMagnetic: boolean,
  magneticVarDeg: number
): number {
  // Magnetic bearing = true bearing - variation, so the spoke for a given
  // magnetic label points along true bearing label + variation.
  const trueBearing = labelledBearingDeg + (useMagnetic ? magneticVarDeg : 0);
  return (normalizeAngle(trueBearing) - 90) * (Math.PI / 180);
}

/** Exponential backoff for failed map tiles, capped at 30 s. */
export function tileRetryDelayMs(retries: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, retries));
}

export const MAX_TILE_RETRIES = 5;

export function shouldRetryTile(
  status: 'loading' | 'loaded' | 'error',
  errorAtMs: number | undefined,
  retries: number,
  nowMs: number
): boolean {
  if (status !== 'error' || errorAtMs === undefined) return false;
  if (retries >= MAX_TILE_RETRIES) return false;
  return nowMs - errorAtMs >= tileRetryDelayMs(retries);
}

/**
 * Elapsed seconds between two performance.now() timestamps, clamped so a
 * backgrounded/throttled tab does not produce a huge simulation jump, and
 * never negative if clocks misbehave.
 */
export function elapsedStepSec(
  lastMs: number,
  nowMs: number,
  maxStepSec = 1
): number {
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return 0;
  const elapsed = (nowMs - lastMs) / 1000;
  return clamp(elapsed, 0, maxStepSec);
}

/**
 * Cheap bounding-box pre-filter for proximity pairing. Returns false only
 * when the pair is certainly farther apart than maxRangeNm, so exact
 * haversine/bearing maths only runs for plausible pairs and results are
 * identical to the unfiltered computation.
 */
export function couldBeWithinRange(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  maxRangeNm: number
): boolean {
  // 1 degree of latitude is at least ~59 NM everywhere.
  if (Math.abs(lat2 - lat1) * 59 > maxRangeNm) return false;
  // Longitude degrees shrink toward the poles; use the larger |latitude|
  // (smallest NM-per-degree) so the bound stays conservative. Wrap dLon.
  let dLon = Math.abs(lon2 - lon1) % 360;
  if (dLon > 180) dLon = 360 - dLon;
  const maxAbsLat = Math.min(89, Math.max(Math.abs(lat1), Math.abs(lat2)));
  const nmPerLonDeg = 60 * Math.cos(maxAbsLat * (Math.PI / 180));
  if (dLon * nmPerLonDeg > maxRangeNm * 1.05) return false;
  return true;
}

/** WR/TR proximity alerts with the pre-filter applied. */
export function computeTrackAlerts(
  tracks: RadarTrack[],
  useMagnetic: boolean,
  magneticVarDeg: number
): TrackProximityAlert[] {
  const alerts: TrackProximityAlert[] = [];
  for (const guarded of tracks) {
    const wr = guarded.warningRadiusNm ?? 0;
    const tr = guarded.threatRadiusNm ?? 0;
    if (wr <= 0 && tr <= 0) continue;
    const maxRange = Math.max(wr, tr);

    for (const other of tracks) {
      if (other.id === guarded.id) continue;
      if (other.domain !== 'AIR' || other.speedKt < 25) continue;
      if (other.coalition === 'NEUTRAL' || other.coalition === guarded.coalition) continue;
      if (!couldBeWithinRange(guarded.lat, guarded.lon, other.lat, other.lon, maxRange)) {
        continue;
      }

      const rangeNm = distanceNm(guarded.lat, guarded.lon, other.lat, other.lon);
      if (rangeNm > maxRange) continue;
      const brgTrue = bearingDeg(guarded.lat, guarded.lon, other.lat, other.lon);
      const brg = useMagnetic ? normalizeAngle(brgTrue - magneticVarDeg) : brgTrue;

      if (tr > 0 && rangeNm <= tr) {
        alerts.push({
          id: `tr:${guarded.id}:${other.id}`,
          protectedTrackId: guarded.id,
          protectedCallsign: guarded.callsign,
          intruderTrackId: other.id,
          intruderCallsign: other.callsign,
          intruderType: other.type,
          severity: 'THREAT',
          rangeNm,
          bearingDeg: brg,
        });
      } else if (wr > 0 && rangeNm <= wr) {
        alerts.push({
          id: `wr:${guarded.id}:${other.id}`,
          protectedTrackId: guarded.id,
          protectedCallsign: guarded.callsign,
          intruderTrackId: other.id,
          intruderCallsign: other.callsign,
          intruderType: other.type,
          severity: 'WARNING',
          rangeNm,
          bearingDeg: brg,
        });
      }
    }
  }
  alerts.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'THREAT' ? -1 : 1;
    return a.rangeNm - b.rangeNm;
  });
  return alerts;
}

/**
 * Nearest candidate by exact great-circle distance, using a local
 * equirectangular approximation to shortlist candidates so exact maths
 * only runs for plausible winners. Identical result to brute force for
 * theatre-scale distances (shortlist margin is generous).
 */
export function nearestTrack<T extends { lat: number; lon: number }>(
  lat: number,
  lon: number,
  candidates: T[]
): { track: T; rangeNm: number } | null {
  if (candidates.length === 0) return null;
  const cosLat = Math.max(0.1, Math.cos(lat * (Math.PI / 180)));
  const approx = candidates.map((track) => {
    let dLon = (track.lon - lon) % 360;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    const dx = dLon * 60 * cosLat;
    const dy = (track.lat - lat) * 60;
    return { track, approxNm: Math.hypot(dx, dy) };
  });
  const bestApprox = Math.min(...approx.map((a) => a.approxNm));
  const shortlist = approx.filter((a) => a.approxNm <= bestApprox * 1.15 + 10);
  let best: { track: T; rangeNm: number } | null = null;
  for (const { track } of shortlist) {
    const rangeNm = distanceNm(lat, lon, track.lat, track.lon);
    if (!best || rangeNm < best.rangeNm) best = { track, rangeNm };
  }
  return best;
}
