/**
 * Coordinate formatting: DDM (degrees decimal minutes, the scope
 * default), DMS (degrees minutes seconds) and MGRS (Military Grid
 * Reference System, WGS84 UTM). Pure functions, unit-tested against
 * known vectors.
 */
import type { CoordinateFormat } from '../types/gci';

export type { CoordinateFormat };

function normalizeLongitude(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function clampLat(lat: number): number {
  return Math.min(90, Math.max(-90, lat));
}

/** Split absolute degrees into whole degrees + decimal minutes, carrying 60.00'. */
function degreesMinutes(absDeg: number): { deg: number; min: string } {
  let deg = Math.floor(absDeg);
  let min = (absDeg - deg) * 60;
  if (Number(min.toFixed(2)) >= 60) {
    deg += 1;
    min = 0;
  }
  return { deg, min: min.toFixed(2).padStart(5, '0') };
}

export function formatDDM(lat: number, lon: number): string {
  const cLat = clampLat(lat);
  const nLon = normalizeLongitude(lon);
  const latDm = degreesMinutes(Math.abs(cLat));
  const lonDm = degreesMinutes(Math.abs(nLon));
  return `${cLat >= 0 ? 'N' : 'S'}${latDm.deg.toString().padStart(2, '0')}°${latDm.min}' ${
    nLon >= 0 ? 'E' : 'W'
  }${lonDm.deg.toString().padStart(3, '0')}°${lonDm.min}'`;
}

function degreesMinutesSeconds(absDeg: number): { deg: number; min: number; sec: string } {
  let deg = Math.floor(absDeg);
  const remMin = (absDeg - deg) * 60;
  let min = Math.floor(remMin);
  let sec = (remMin - min) * 60;
  if (Number(sec.toFixed(1)) >= 60) {
    sec = 0;
    min += 1;
  }
  if (min >= 60) {
    min = 0;
    deg += 1;
  }
  return { deg, min, sec: sec.toFixed(1).padStart(4, '0') };
}

export function formatDMS(lat: number, lon: number): string {
  const cLat = clampLat(lat);
  const nLon = normalizeLongitude(lon);
  const la = degreesMinutesSeconds(Math.abs(cLat));
  const lo = degreesMinutesSeconds(Math.abs(nLon));
  return `${cLat >= 0 ? 'N' : 'S'}${la.deg.toString().padStart(2, '0')}°${la.min
    .toString()
    .padStart(2, '0')}'${la.sec}" ${nLon >= 0 ? 'E' : 'W'}${lo.deg
    .toString()
    .padStart(3, '0')}°${lo.min.toString().padStart(2, '0')}'${lo.sec}"`;
}

// --- MGRS (WGS84 UTM) ---

const BAND_LETTERS = 'CDEFGHJKLMNPQRSTUVWX';
const COLUMN_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV';

function utmZone(lat: number, lon: number): number {
  // Norway exception.
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) return 32;
  // Svalbard exceptions.
  if (lat >= 72 && lat < 84) {
    if (lon >= 0 && lon < 9) return 31;
    if (lon >= 9 && lon < 21) return 33;
    if (lon >= 21 && lon < 33) return 35;
    if (lon >= 33 && lon < 42) return 37;
  }
  return Math.floor((lon + 180) / 6) + 1;
}

export function formatMGRS(lat: number, lon: number): string {
  const cLat = clampLat(lat);
  const nLon = normalizeLongitude(lon);
  if (cLat < -80 || cLat > 84) return 'MGRS n/a (polar)';

  const zone = utmZone(cLat, nLon);
  const band = BAND_LETTERS[Math.min(19, Math.floor((cLat + 80) / 8))];

  // WGS84 transverse Mercator forward projection (Snyder series).
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const latRad = (cLat * Math.PI) / 180;
  const lonRad = (nLon * Math.PI) / 180;
  const lon0Rad = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const tanLat = Math.tan(latRad);
  const n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = ep2 * cosLat * cosLat;
  const aTerm = cosLat * (lonRad - lon0Rad);
  const m =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256) * latRad -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * latRad) +
      ((15 * e2 * e2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * latRad) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * latRad));

  let easting =
    k0 *
      n *
      (aTerm +
        ((1 - t + c) * aTerm ** 3) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * aTerm ** 5) / 120) +
    500000;
  let northing =
    k0 *
    (m +
      n *
        tanLat *
        (aTerm ** 2 / 2 +
          ((5 - t + 9 * c + 4 * c * c) * aTerm ** 4) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * aTerm ** 6) / 720));
  if (cLat < 0) northing += 10000000;

  easting = Math.floor(easting);
  northing = Math.floor(northing);

  const columnSet = COLUMN_SETS[(zone - 1) % 3];
  const column = columnSet[Math.floor(easting / 100000) - 1] ?? '?';
  let rowIndex = Math.floor(northing / 100000) % 20;
  if (zone % 2 === 0) rowIndex = (rowIndex + 5) % 20;
  const row = ROW_LETTERS[rowIndex];

  const eastingDigits = (easting % 100000).toString().padStart(5, '0');
  const northingDigits = (northing % 100000).toString().padStart(5, '0');
  return `${zone}${band} ${column}${row} ${eastingDigits} ${northingDigits}`;
}

export function formatCoordinates(
  lat: number,
  lon: number,
  format: CoordinateFormat
): string {
  if (format === 'DMS') return formatDMS(lat, lon);
  if (format === 'MGRS') return formatMGRS(lat, lon);
  return formatDDM(lat, lon);
}
