import { RadarTrack, TacticalEvent, WatchZone } from '../types/gci';
import {
  bearingDeg,
  destinationPoint,
  distanceNm,
  isPointInWatchZone,
  normalizeAngle,
  shortestAngleDiff,
} from './geo';

export function evaluateWatchZones(
  tracks: RadarTrack[],
  watchZones: WatchZone[],
  zuluNow: string,
  timeKey: number | string
): { nextWatchZones: WatchZone[]; newEvents: TacticalEvent[] } {
  const newEvents: TacticalEvent[] = [];
  const nextWatchZones = watchZones.map((wz) => {
    if (!wz.enabled) return wz;
    const currentBreached: string[] = [];
    for (const trk of tracks) {
      if (trk.domain !== 'AIR') continue;
      if (wz.watchCoalition !== 'ALL' && trk.coalition !== wz.watchCoalition) continue;
      if (isPointInWatchZone(wz, trk.lat, trk.lon)) {
        currentBreached.push(trk.id);
        if (!wz.breachedIds.includes(trk.id)) {
          const d = distanceNm(wz.lat, wz.lon, trk.lat, trk.lon);
          newEvents.push({
            id: `evt-${timeKey}-${wz.id}-${trk.id}`,
            zuluTime: zuluNow,
            severity: 'CRITICAL',
            message: `${trk.callsign} (${trk.type}) entered watch zone "${wz.label}" (${d.toFixed(1)} NM)`,
            lat: trk.lat,
            lon: trk.lon,
            trackId: trk.id,
          });
        }
      }
    }
    return { ...wz, breachedIds: currentBreached };
  });
  return { nextWatchZones, newEvents };
}

export function stepSimulationTracks(
  tracks: RadarTrack[],
  dtSec: number,
  simTimeSec: number,
  watchZones: WatchZone[]
): {
  nextTracks: RadarTrack[];
  nextWatchZones: WatchZone[];
  newEvents: TacticalEvent[];
} {
  const newEvents: TacticalEvent[] = [];
  const zuluNow = formatSimZulu(simTimeSec);

  const nextTracks = tracks.map((trk) => {
    if (trk.domain === 'GROUND') return trk;

    let heading = trk.headingDeg;
    const speed = trk.speedKt;
    let alt = trk.altitudeFt;
    let vfpm = trk.verticalFpm;

    // Racetrack / orbit guidance around patrolCenter
    if (trk.patrolCenter && trk.patrolRadiusNm) {
      const distFromCenter = distanceNm(
        trk.patrolCenter.lat,
        trk.patrolCenter.lon,
        trk.lat,
        trk.lon
      );
      const brgToCenter = bearingDeg(
        trk.lat,
        trk.lon,
        trk.patrolCenter.lat,
        trk.patrolCenter.lon
      );

      let desiredHeading = heading;
      if (trk.role === 'AWACS' || trk.role === 'TANKER') {
        // Smooth circular/racetrack orbit
        const tangent = normalizeAngle(brgToCenter + 90);
        const radialCorrection = Math.max(-45, Math.min(45, (distFromCenter - trk.patrolRadiusNm) * 4));
        desiredHeading = normalizeAngle(tangent - radialCorrection);
      } else if (distFromCenter > trk.patrolRadiusNm) {
        // Turn smoothly back toward patrol sector
        desiredHeading = normalizeAngle(brgToCenter + (trk.coalition === 'BLUE' ? 28 : -28));
      } else {
        // Gentle figure-8 CAP weave
        const wave = Math.sin(simTimeSec * 0.03 + trk.id.length) * 14;
        desiredHeading = normalizeAngle(heading + wave * 0.05);
      }

      const maxTurnRate = trk.domain === 'SEA' ? 2.5 : trk.role === 'FIGHTER' ? 9.0 : 4.5;
      const diff = shortestAngleDiff(heading, desiredHeading);
      const stepTurn = Math.max(-maxTurnRate * dtSec, Math.min(maxTurnRate * dtSec, diff));
      heading = normalizeAngle(heading + stepTurn);
    }

    // Subtle altitude modulation for airborne fighters
    if (trk.domain === 'AIR' && trk.role === 'FIGHTER') {
      const altWave = Math.sin(simTimeSec * 0.05 + trk.callsign.length) * 240;
      vfpm = Math.round(altWave);
      alt = Math.max(2500, Math.min(44000, alt + (vfpm * dtSec) / 60));
    }

    // Move along heading
    const distNm = (speed * dtSec) / 3600;
    const nextPos = destinationPoint(trk.lat, trk.lon, heading, distNm);

    // Record breadcrumb every ~3 seconds of sim time
    const lastHist = trk.history[trk.history.length - 1];
    let history = trk.history;
    if (!lastHist || simTimeSec - lastHist.t >= 3) {
      history = [...trk.history.slice(-59), { lat: trk.lat, lon: trk.lon, altFt: alt, t: simTimeSec }];
    }

    // Subtle fuel consumption
    const fuelBurn =
      trk.fuelPct !== undefined && trk.domain === 'AIR'
        ? Math.max(5, trk.fuelPct - dtSec * 0.004)
        : trk.fuelPct;

    return {
      ...trk,
      lat: nextPos.lat,
      lon: nextPos.lon,
      headingDeg: heading,
      altitudeFt: alt,
      verticalFpm: vfpm,
      fuelPct: fuelBurn,
      history,
    };
  });

  // Check WatchZone breaches
  const { nextWatchZones, newEvents: watchEvents } = evaluateWatchZones(
    nextTracks,
    watchZones,
    zuluNow,
    simTimeSec
  );
  newEvents.push(...watchEvents);

  return { nextTracks, nextWatchZones, newEvents };
}

export function formatSimZulu(simTimeSec: number): string {
  const baseSeconds = 14 * 3600; // 14:00:00Z mission start
  const total = Math.floor(baseSeconds + simTimeSec) % 86400;
  const h = Math.floor(total / 3600)
    .toString()
    .padStart(2, '0');
  const m = Math.floor((total % 3600) / 60)
    .toString()
    .padStart(2, '0');
  const s = (total % 60).toString().padStart(2, '0');
  return `${h}:${m}:${s}Z`;
}
