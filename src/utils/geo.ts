import { BraaTelemetry, GeoPoint, RadarTrack, UnitSystem, WatchZone } from '../types/gci';

const EARTH_RADIUS_NM = 3440.065;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function normalizeAngle(deg: number): number {
  const res = deg % 360;
  return res < 0 ? res + 360 : res;
}

export function shortestAngleDiff(fromDeg: number, toDeg: number): number {
  let diff = normalizeAngle(toDeg) - normalizeAngle(fromDeg);
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return diff;
}

export function distanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dPhi = (lat2 - lat1) * DEG_TO_RAD;
  const dLambda = (lon2 - lon1) * DEG_TO_RAD;

  const a =
    Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_NM * c;
}

export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lon2 - lon1) * DEG_TO_RAD;

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return normalizeAngle(Math.atan2(y, x) * RAD_TO_DEG);
}

export function destinationPoint(
  lat: number,
  lon: number,
  bearingTrueDeg: number,
  distNm: number
): { lat: number; lon: number } {
  const angDist = distNm / EARTH_RADIUS_NM;
  const brng = bearingTrueDeg * DEG_TO_RAD;
  const phi1 = lat * DEG_TO_RAD;
  const lambda1 = lon * DEG_TO_RAD;

  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(angDist) +
      Math.cos(phi1) * Math.sin(angDist) * Math.cos(brng)
  );
  const lambda2 =
    lambda1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(angDist) * Math.cos(phi1),
      Math.cos(angDist) - Math.sin(phi1) * Math.sin(phi2)
    );

  return {
    lat: phi2 * RAD_TO_DEG,
    lon: lambda2 * RAD_TO_DEG,
  };
}

export function formatBearing(deg: number): string {
  const rounded = Math.round(normalizeAngle(deg)) % 360;
  return rounded.toString().padStart(3, '0');
}

export function cardinalDirection(deg: number): string {
  const dirs = ['NORTH', 'NORTHEAST', 'EAST', 'SOUTHEAST', 'SOUTH', 'SOUTHWEST', 'WEST', 'NORTHWEST'];
  const idx = Math.round(normalizeAngle(deg) / 45) % 8;
  return dirs[idx];
}

export function computeBullseye(
  bullseyeLat: number,
  bullseyeLon: number,
  targetLat: number,
  targetLon: number,
  magVarDeg = 0
): { bearingDeg: number; rangeNm: number; formatted: string } {
  const trueBrg = bearingDeg(bullseyeLat, bullseyeLon, targetLat, targetLon);
  const brg = normalizeAngle(trueBrg - magVarDeg);
  const rng = distanceNm(bullseyeLat, bullseyeLon, targetLat, targetLon);
  return {
    bearingDeg: brg,
    rangeNm: rng,
    formatted: `${formatBearing(brg)} / ${Math.round(rng)}`,
  };
}

export function computeBraa(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  targetTrack?: RadarTrack,
  sourceTrack?: RadarTrack,
  magVarDeg = 0
): BraaTelemetry {
  const bearingTrueDeg = bearingDeg(fromLat, fromLon, toLat, toLon);
  const bearingMagDeg = normalizeAngle(bearingTrueDeg - magVarDeg);
  const rangeNm = distanceNm(fromLat, fromLon, toLat, toLon);
  const altitudeFt = targetTrack ? targetTrack.altitudeFt : 0;
  const angels = Math.round(altitudeFt / 1000);

  if (!targetTrack || targetTrack.speedKt < 15) {
    return {
      bearingTrueDeg,
      bearingMagDeg,
      rangeNm,
      altitudeFt,
      angels,
      aspectLabel: 'STATIC',
      aspectAngleDeg: 0,
      closureKt: sourceTrack ? sourceTrack.speedKt : null,
      interceptHeadingDeg: normalizeAngle(bearingTrueDeg - magVarDeg),
      ttgSeconds:
        sourceTrack && sourceTrack.speedKt > 20
          ? Math.round((rangeNm / sourceTrack.speedKt) * 3600)
          : null,
      trackDirCardinal: 'STATIONARY',
    };
  }

  // Aspect angle: angle between target's tail/nose vector and line-of-sight from source
  // Target-to-source bearing:
  const targetToSourceBrg = normalizeAngle(bearingTrueDeg + 180);
  // Off-nose angle (0 = nose directly at us = HOT, 180 = tail directly at us = DRAG)
  const offNose = Math.abs(shortestAngleDiff(targetTrack.headingDeg, targetToSourceBrg));

  let aspectLabel: BraaTelemetry['aspectLabel'] = 'BEAM';
  if (offNose <= 35) aspectLabel = 'HOT';
  else if (offNose <= 75) aspectLabel = 'FLANKING';
  else if (offNose <= 115) aspectLabel = 'BEAM';
  else aspectLabel = 'DRAG';

  // Closure rate Vc
  let closureKt: number | null = null;
  let interceptHeadingDeg: number | null = bearingMagDeg;
  let ttgSeconds: number | null = null;

  const tgtVx = targetTrack.speedKt * Math.sin(targetTrack.headingDeg * DEG_TO_RAD);
  const tgtVy = targetTrack.speedKt * Math.cos(targetTrack.headingDeg * DEG_TO_RAD);
  const losUx = Math.sin(bearingTrueDeg * DEG_TO_RAD);
  const losUy = Math.cos(bearingTrueDeg * DEG_TO_RAD);

  if (sourceTrack) {
    const srcVx = sourceTrack.speedKt * Math.sin(sourceTrack.headingDeg * DEG_TO_RAD);
    const srcVy = sourceTrack.speedKt * Math.cos(sourceTrack.headingDeg * DEG_TO_RAD);
    const relVx = srcVx - tgtVx;
    const relVy = srcVy - tgtVy;
    closureKt = Math.round(relVx * losUx + relVy * losUy);

    // Lead pursuit intercept heading calculation
    const vOwn = Math.max(sourceTrack.speedKt, 250);
    const tgtCross =
      targetTrack.speedKt *
      Math.sin((targetTrack.headingDeg - bearingTrueDeg) * DEG_TO_RAD);
    const sinLead = Math.max(-0.92, Math.min(0.92, tgtCross / vOwn));
    const leadAngle = Math.asin(sinLead) * RAD_TO_DEG;
    interceptHeadingDeg = normalizeAngle(bearingTrueDeg + leadAngle - magVarDeg);

    if (closureKt > 25) {
      ttgSeconds = Math.round((rangeNm / closureKt) * 3600);
    }
  } else {
    // Pure target aspect closure component
    closureKt = Math.round(-(tgtVx * losUx + tgtVy * losUy));
  }

  return {
    bearingTrueDeg,
    bearingMagDeg,
    rangeNm,
    altitudeFt,
    angels,
    aspectLabel,
    aspectAngleDeg: Math.round(offNose),
    closureKt,
    interceptHeadingDeg,
    ttgSeconds,
    trackDirCardinal: cardinalDirection(targetTrack.headingDeg),
  };
}

export function formatAltitude(altFt: number, units: UnitSystem): string {
  if (units === 'METRIC') {
    const meters = Math.round(altFt * 0.3048);
    if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
    return `${meters} m`;
  }
  if (altFt >= 18000) {
    return `FL${Math.round(altFt / 100).toString().padStart(3, '0')}`;
  }
  return `${Math.round(altFt).toLocaleString()} ft`;
}

export function formatAltitudeShort(altFt: number, units: UnitSystem): string {
  if (units === 'METRIC') {
    const meters = Math.round(altFt * 0.3048);
    return `${(meters / 1000).toFixed(1)}k`;
  }
  const hundreds = Math.round(altFt / 100);
  return hundreds.toString().padStart(3, '0');
}

export function formatSpeed(speedKt: number, units: UnitSystem): string {
  if (units === 'METRIC') {
    return `${Math.round(speedKt * 1.852)} km/h`;
  }
  return `${Math.round(speedKt)} kt`;
}

export function formatDistance(distNm: number, units: UnitSystem): string {
  if (units === 'METRIC') {
    return `${(distNm * 1.852).toFixed(1)} km`;
  }
  return `${distNm.toFixed(1)} NM`;
}

export function formatBrevityCall(
  friendlyCallsign: string,
  braa: BraaTelemetry,
  target: RadarTrack,
  useMagnetic: boolean
): string {
  const brg = formatBearing(useMagnetic ? braa.bearingMagDeg : braa.bearingTrueDeg);
  const rng = Math.round(braa.rangeNm);
  const altCall =
    braa.angels >= 1
      ? `${braa.angels} thousand`
      : `${Math.round(braa.altitudeFt / 100) * 100} feet`;
  const aspectCall =
    braa.aspectLabel === 'HOT'
      ? 'hot'
      : braa.aspectLabel === 'DRAG'
      ? `drag ${braa.trackDirCardinal.toLowerCase()}`
      : `${braa.aspectLabel.toLowerCase()} ${braa.trackDirCardinal.toLowerCase()}`;
  const groupStr = (target.groupSize ?? 1) > 1 ? `heavy ${target.groupSize} ship` : 'single';
  return `${friendlyCallsign}, Overlord, BRAA ${brg} / ${rng}, ${altCall}, ${aspectCall}, ${groupStr} (${target.callsign})`;
}

export function getWatchZoneRectCorners(
  wz: Pick<WatchZone, 'lat' | 'lon' | 'widthNm' | 'heightNm' | 'angleDeg'>
): GeoPoint[] {
  const hw = Math.max(1, wz.widthNm) / 2;
  const hh = Math.max(1, wz.heightNm) / 2;
  // Local offsets (x = right/East when angle=0, y = up/North when angle=0)
  const localCorners: [number, number][] = [
    [-hw, hh],
    [hw, hh],
    [hw, -hh],
    [-hw, -hh],
  ];
  return localCorners.map(([lx, ly]) => {
    const r = Math.hypot(lx, ly);
    const localAngleDeg = Math.atan2(lx, ly) * RAD_TO_DEG;
    const trueBrg = normalizeAngle(wz.angleDeg + localAngleDeg);
    return destinationPoint(wz.lat, wz.lon, trueBrg, r);
  });
}

export function isPointInWatchZone(wz: WatchZone, lat: number, lon: number): boolean {
  const dist = distanceNm(wz.lat, wz.lon, lat, lon);
  if (wz.shape === 'RECTANGLE') {
    const brg = bearingDeg(wz.lat, wz.lon, lat, lon);
    const relRad = (brg - wz.angleDeg) * DEG_TO_RAD;
    const localX = dist * Math.sin(relRad);
    const localY = dist * Math.cos(relRad);
    return Math.abs(localX) <= wz.widthNm / 2 && Math.abs(localY) <= wz.heightNm / 2;
  }
  return dist <= wz.radiusNm;
}

export function formatCoords(lat: number, lon: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  const absLat = Math.abs(lat);
  const absLon = Math.abs(lon);
  const latDeg = Math.floor(absLat);
  const latMin = ((absLat - latDeg) * 60).toFixed(2).padStart(5, '0');
  const lonDeg = Math.floor(absLon);
  const lonMin = ((absLon - lonDeg) * 60).toFixed(2).padStart(5, '0');
  return `${latHem}${latDeg.toString().padStart(2, '0')}°${latMin}' ${lonHem}${lonDeg
    .toString()
    .padStart(3, '0')}°${lonMin}'`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}
