/**
 * Airbase helpers for the Map Explorer: screen-space hit-testing and
 * bullseye BRAA for a static airfield. Pure functions, unit-tested.
 */
import type { Airbase } from '../types/gci';
import { computeBullseye } from './geo';

export interface ScreenPoint {
  x: number;
  y: number;
}

/**
 * Nearest airbase to a screen point, within maxPx pixels. Projection is
 * injected so the canvas Mercator mapping stays in RadarCanvas.
 * Returns undefined when nothing is in range (empty-map click).
 */
export function nearestAirbase(
  airbases: Airbase[],
  sx: number,
  sy: number,
  project: (lat: number, lon: number) => ScreenPoint,
  maxPx = 20
): Airbase | undefined {
  let best: Airbase | undefined;
  let bestDist = maxPx;
  for (const ab of airbases) {
    const pos = project(ab.lat, ab.lon);
    const dist = Math.hypot(pos.x - sx, pos.y - sy);
    if (dist < bestDist) {
      bestDist = dist;
      best = ab;
    }
  }
  return best;
}

/** Bullseye bearing/range to an airbase, honouring magnetic variation. */
export function airbaseBullseyeBraa(
  bullseye: { lat: number; lon: number },
  airbase: Airbase,
  magneticVarDeg: number,
  useMagnetic: boolean
): { bearingDeg: number; rangeNm: number; formatted: string } {
  return computeBullseye(
    bullseye.lat,
    bullseye.lon,
    airbase.lat,
    airbase.lon,
    useMagnetic ? magneticVarDeg : 0
  );
}

/** Case-insensitive name/ICAO filter for the explorer airbase list.
 * Fused All-theatres copies also match their home theatre name, so
 * searching "Germany" lists that theatre's airbases. */
export function filterAirbases(airbases: Airbase[], query: string): Airbase[] {
  const q = query.trim().toLowerCase();
  const sorted = [...airbases].sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      (a.theaterName ?? '').localeCompare(b.theaterName ?? '')
  );
  if (!q) return sorted;
  return sorted.filter(
    (ab) =>
      ab.name.toLowerCase().includes(q) ||
      ab.icao.toLowerCase().includes(q) ||
      (ab.theaterName ?? '').toLowerCase().includes(q)
  );
}
