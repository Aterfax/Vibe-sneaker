import { BraaTelemetry, GeoPoint, RadarTrack, UnitSystem, WatchZone } from '../types/gci';

const EARTH_RADIUS_NM = 3440.065;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function normalizeAngle(deg: number): number {
  const res = deg % 360;
  return res < 0 ? res + 360 : res;
}

/** Normalise a longitude to [-180, 180). */
export function normalizeLongitude(lon: number): number {
  const res = ((lon + 180) % 360 + 360) % 360;
  return res - 180;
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
    lon: normalizeLongitude(lambda2 * RAD_TO_DEG),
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

  const targetSpeedKt = targetTrack ? targetTrack.speedKt : 0;
  const isStatic = !targetTrack || targetSpeedKt < 15;

  // Aspect angle: off-nose angle of the target relative to the line of
  // sight (0 = nose directly at us = HOT, 180 = tail directly at us = DRAG).
  let aspectLabel: BraaTelemetry['aspectLabel'] = 'STATIC';
  let aspectAngleDeg = 0;
  if (!isStatic && targetTrack) {
    const targetToSourceBrg = normalizeAngle(bearingTrueDeg + 180);
    const offNose = Math.abs(shortestAngleDiff(targetTrack.headingDeg, targetToSourceBrg));
    aspectAngleDeg = Math.round(offNose);
    if (offNose <= 35) aspectLabel = 'HOT';
    else if (offNose <= 75) aspectLabel = 'FLANKING';
    else if (offNose <= 115) aspectLabel = 'BEAM';
    else aspectLabel = 'DRAG';
  }

  // Local tangent-plane vectors: x east, y north, speeds in knots.
  const losUx = Math.sin(bearingTrueDeg * DEG_TO_RAD);
  const losUy = Math.cos(bearingTrueDeg * DEG_TO_RAD);
  const tgtVx = targetTrack
    ? targetSpeedKt * Math.sin(targetTrack.headingDeg * DEG_TO_RAD)
    : 0;
  const tgtVy = targetTrack
    ? targetSpeedKt * Math.cos(targetTrack.headingDeg * DEG_TO_RAD)
    : 0;

  let closureKt: number | null = null;
  let interceptHeadingDeg: number | null = null;
  let interceptPossible = false;
  let ttgSeconds: number | null = null;

  if (sourceTrack) {
    const srcVx = sourceTrack.speedKt * Math.sin(sourceTrack.headingDeg * DEG_TO_RAD);
    const srcVy = sourceTrack.speedKt * Math.cos(sourceTrack.headingDeg * DEG_TO_RAD);
    // Closure is the rate the range is shrinking on current headings. For a
    // static target that is the source velocity component toward it, which
    // is negative when the source is heading away.
    closureKt = Math.round((srcVx - tgtVx) * losUx + (srcVy - tgtVy) * losUy);

    // Constant-velocity intercept: solve |r + vt*t| = vOwn*t for t (hours),
    // where r is the current relative position in NM. No positive root
    // means the target cannot be intercepted at source speed (crossing too
    // fast, or dragging away faster than the source) — report that instead
    // of clamping a lead angle into a fictitious heading.
    const vOwn = sourceTrack.speedKt;
    if (rangeNm < 0.01) {
      interceptPossible = true;
      interceptHeadingDeg = bearingMagDeg;
      ttgSeconds = 0;
    } else if (vOwn > 20) {
      const rx = rangeNm * losUx;
      const ry = rangeNm * losUy;
      const a = tgtVx * tgtVx + tgtVy * tgtVy - vOwn * vOwn;
      const b = 2 * (rx * tgtVx + ry * tgtVy);
      const c = rangeNm * rangeNm;
      let tHours: number | null = null;
      if (Math.abs(a) < 1e-9) {
        if (b < 0) tHours = -c / b;
      } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const sqrtDisc = Math.sqrt(disc);
          const roots = [(-b - sqrtDisc) / (2 * a), (-b + sqrtDisc) / (2 * a)]
            .filter((t) => t > 0)
            .sort((x, y) => x - y);
          tHours = roots[0] ?? null;
        }
      }
      if (tHours !== null && Number.isFinite(tHours)) {
        interceptPossible = true;
        const aimX = rx + tgtVx * tHours;
        const aimY = ry + tgtVy * tHours;
        interceptHeadingDeg = normalizeAngle(
          Math.atan2(aimX, aimY) * RAD_TO_DEG - magVarDeg
        );
        ttgSeconds = Math.round(tHours * 3600);
      }
    }
  } else {
    // No source track: closure is the target component toward the point.
    closureKt = Math.round(-(tgtVx * losUx + tgtVy * losUy));
  }

  return {
    bearingTrueDeg,
    bearingMagDeg,
    rangeNm,
    altitudeFt,
    angels,
    aspectLabel,
    aspectAngleDeg,
    closureKt,
    interceptHeadingDeg,
    interceptPossible,
    ttgSeconds,
    trackDirCardinal: isStatic
      ? 'STATIONARY'
      : cardinalDirection(targetTrack?.headingDeg ?? 0),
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

function degreesMinutes(absValue: number): { deg: number; min: string } {
  // Round total minutes first so 41.9999999 carries into degrees instead of
  // formatting as the invalid 41°60.00'.
  const totalMinutes = Math.round(absValue * 60 * 100) / 100;
  const deg = Math.floor(totalMinutes / 60);
  const min = totalMinutes - deg * 60;
  return { deg, min: min.toFixed(2).padStart(5, '0') };
}

export function formatCoords(lat: number, lon: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const normalizedLon = normalizeLongitude(lon);
  const lonHem = normalizedLon >= 0 ? 'E' : 'W';
  const latDm = degreesMinutes(Math.min(90, Math.abs(lat)));
  const lonDm = degreesMinutes(Math.abs(normalizedLon));
  return `${latHem}${latDm.deg.toString().padStart(2, '0')}°${latDm.min}' ${lonHem}${lonDm.deg
    .toString()
    .padStart(3, '0')}°${lonDm.min}'`;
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
