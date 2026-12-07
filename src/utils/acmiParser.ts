import { AcmiFrame, AcmiMission, Coalition, RadarTrack, TrackDomain, TrackRole } from '../types/gci';
import { bearingDeg, distanceNm } from './geo';

interface RawEntityState {
  id: string;
  lon: number;
  lat: number;
  altMeters: number;
  headingDeg: number;
  speedKt: number;
  verticalFpm: number;
  name: string;
  type: string;
  hasType: boolean;
  hasPosition: boolean;
  coalition: Coalition;
  hasExplicitColor: boolean;
  callsign: string;
  pilot?: string;
  // Anchor for derived speed / vertical rate. The anchor only advances once
  // enough time has accumulated to measure over, so high-rate feeds (>6 Hz)
  // still produce a speed instead of a perpetually-too-small dt.
  derivLat?: number;
  derivLon?: number;
  derivAltMeters?: number;
  derivTimeSec?: number;
}

function newRawEntity(id: string, refLon: number, refLat: number): RawEntityState {
  return {
    id,
    lon: refLon,
    lat: refLat,
    altMeters: 0,
    headingDeg: 0,
    speedKt: 0,
    verticalFpm: 0,
    name: 'Unknown',
    type: 'Air+FixedWing',
    hasType: false,
    hasPosition: false,
    coalition: 'NEUTRAL',
    hasExplicitColor: false,
    callsign: id,
  };
}

/** Minimum interval over which derived speed / vertical rate is measured. */
const DERIVATION_MIN_DT_SEC = 0.25;
/** Implied speeds above this are teleports/respawns, not flight. */
const DERIVATION_MAX_SPEED_KT = 4000;
const DERIVATION_MAX_VERTICAL_FPM = 60000;

/**
 * In Tacview ACMI / DCS2ACMI streams, `Color=` is the authoritative indicator
 * of BLUFOR (Blue) vs REDFOR (Red) regardless of mission host perspective,
 * whereas `Coalition=Allies|Enemies` is relative to the recorder's side
 * (and is frequently inverted on servers like Hoggit GAW/PGAW).
 */
export function mapAcmiColor(raw?: string): Coalition | null {
  if (!raw) return null;
  const up = raw.trim().toUpperCase();
  if (up === 'BLUE' || up === 'CYAN') return 'BLUE';
  if (up === 'RED' || up === 'ORANGE') return 'RED';
  if (
    up === 'GREEN' ||
    up === 'GREY' ||
    up === 'GRAY' ||
    up === 'NEUTRAL' ||
    up === 'WHITE' ||
    up === 'YELLOW'
  ) {
    return 'NEUTRAL';
  }
  return null;
}

function mapCoalitionFallback(raw?: string): Coalition {
  if (!raw) return 'NEUTRAL';
  const up = raw.trim().toUpperCase();
  if (
    up.includes('BLUE') ||
    up.includes('BLUFOR') ||
    up.includes('ALLIES') ||
    up.includes('USA') ||
    up.includes('USAF') ||
    up.includes('USN') ||
    up.includes('CYAN') ||
    up === 'US' ||
    up === 'UK' ||
    up === 'GBR' ||
    up === 'FRA' ||
    up === 'FR' ||
    up === 'GER' ||
    up === 'CAN' ||
    up === 'AUS'
  ) {
    return 'BLUE';
  }
  if (
    up.includes('RED') ||
    up.includes('REDFOR') ||
    up.includes('OPFOR') ||
    up.includes('ENEM') ||
    up.includes('USSR') ||
    up.includes('RUSSIA') ||
    up.includes('IRAN') ||
    up.includes('SYRIA') ||
    up.includes('INSURG') ||
    up.includes('CHINA') ||
    up.includes('PLA') ||
    up === 'RU' ||
    up === 'RUS' ||
    up === 'PRK'
  ) {
    return 'RED';
  }
  return 'NEUTRAL';
}

const RADAR_EMITTER_RE =
  /EWR|RADAR|1L13|55G6|DOG EAR|PATRIOT\s*STR|HAWK\s*(SR|TR|CWAR)|NASAMS_RADAR|BUK\s*SR|1S91|64H6E|40B6M|5H63C|30H6|SNR_|SNR\s|RPC_5N62|RLS_19J6|P-19|ROLAND\s*ADS/i;

function getTypeTokens(rawType: string): Set<string> {
  return new Set(
    rawType
      .toUpperCase()
      .split('+')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function shouldIncludeAcmiEntity(ent: RawEntityState): boolean {
  if (!ent.hasPosition || !Number.isFinite(ent.lat) || !Number.isFinite(ent.lon)) return false;
  if (!ent.hasType && ent.name === 'Unknown') return false;

  const t = ent.type.toUpperCase();
  if (
    t.includes('NAVAID') ||
    t.includes('WEAPON') ||
    t.includes('MISSILE') ||
    t.includes('BOMB') ||
    t.includes('PROJECTILE') ||
    t.includes('SHELL') ||
    t.includes('ROCKET') ||
    t.includes('DECOY') ||
    t.includes('CHAFF') ||
    t.includes('FLARE') ||
    t.includes('SHRAPNEL') ||
    t.includes('MISC') ||
    t.includes('PARACHUTIST') ||
    t.includes('STATIC') ||
    t.includes('INFANTRY') ||
    t.includes('HUMAN')
  ) {
    return false;
  }

  const tokens = getTypeTokens(ent.type);
  if (tokens.has('AIR') || tokens.has('SEA') || tokens.has('WATERCRAFT')) {
    return true;
  }

  if (tokens.has('GROUND')) {
    return RADAR_EMITTER_RE.test(ent.name);
  }

  return true;
}

function mapDomainAndRole(rawType: string, rawName: string): { domain: TrackDomain; role: TrackRole } {
  const tokens = getTypeTokens(rawType);
  const t = `${rawType} ${rawName}`.toUpperCase();

  if (tokens.has('SEA') || tokens.has('WATERCRAFT') || t.includes('CARRIER') || t.includes('CRUISER') || t.includes('FRIGATE') || t.includes('WARSHIP')) {
    return { domain: 'SEA', role: 'SHIP' };
  }
  if (tokens.has('GROUND')) {
    if (t.includes('EWR') || t.includes('1L13') || t.includes('55G6') || t.includes('DOG EAR') || t.includes('64H6E') || t.includes('P-19') || t.includes('RLS_19J6')) {
      return { domain: 'GROUND', role: 'EWR' };
    }
    return { domain: 'GROUND', role: 'SAM' };
  }
  if (t.includes('E-3') || t.includes('E-2') || t.includes('A-50') || t.includes('AWACS') || t.includes('KJ-')) {
    return { domain: 'AIR', role: 'AWACS' };
  }
  if (t.includes('KC-') || t.includes('KC135') || t.includes('KC130') || t.includes('IL-78') || t.includes('S-3B') || t.includes('TANKER')) {
    return { domain: 'AIR', role: 'TANKER' };
  }
  if (t.includes('B-52') || t.includes('B-1') || t.includes('TU-') || t.includes('BOMBER')) {
    return { domain: 'AIR', role: 'BOMBER' };
  }
  if (tokens.has('ROTORCRAFT') || t.includes('AH-') || t.includes('UH-') || t.includes('KA-') || t.includes('MI-') || t.includes('CH-') || t.includes('OH-') || t.includes('SA342')) {
    return { domain: 'AIR', role: 'HELO' };
  }
  if (t.includes('A-10') || t.includes('SU-25') || t.includes('HARRIER') || t.includes('AV-8') || t.includes('AJS37')) {
    return { domain: 'AIR', role: 'ATTACK' };
  }
  return { domain: 'AIR', role: 'FIGHTER' };
}

function hasTrailingUnescapedBackslash(line: string): boolean {
  let count = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) {
    count++;
  }
  return count % 2 === 1;
}

function splitAcmiFields(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function resolveDisplayCallsign(ent: RawEntityState): string {
  if (ent.callsign && ent.callsign !== ent.id) return ent.callsign;
  if (
    ent.pilot &&
    !/^(USA|RUSSIA|CJTF|Insurgents|Combined)\s+(air|gnd|sea)\s+\d+/i.test(ent.pilot.trim())
  ) {
    return ent.pilot.trim();
  }
  return ent.name !== 'Unknown' ? ent.name : ent.id;
}

function applyEntityAttributes(
  ent: RawEntityState,
  parts: string[],
  refLon: number,
  refLat: number,
  currentTimeSec: number
): void {
  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    if (eq === -1) continue;
    const key = parts[i].slice(0, eq).trim();
    const val = parts[i].slice(eq + 1);

    if (key === 'T') {
      const coords = val.split('|');
      if (coords[0] !== undefined && coords[0] !== '') {
        const dx = parseFloat(coords[0]);
        if (Number.isFinite(dx)) ent.lon = refLon + dx;
      }
      if (coords[1] !== undefined && coords[1] !== '') {
        const dy = parseFloat(coords[1]);
        if (Number.isFinite(dy)) ent.lat = refLat + dy;
      }
      if (coords[2] !== undefined && coords[2] !== '') {
        const alt = parseFloat(coords[2]);
        if (Number.isFinite(alt)) ent.altMeters = alt;
      }
      ent.hasPosition = true;

      // In 9-field T=lon|lat|alt|roll|pitch|yaw|u|v|heading
      let explicitHeading = false;
      if (coords[8] !== undefined && coords[8] !== '') {
        const hdg = parseFloat(coords[8]);
        if (Number.isFinite(hdg)) {
          ent.headingDeg = ((hdg % 360) + 360) % 360;
          explicitHeading = true;
        }
      } else if (coords[5] !== undefined && coords[5] !== '') {
        const yaw = parseFloat(coords[5]);
        if (Number.isFinite(yaw)) {
          ent.headingDeg = ((yaw % 360) + 360) % 360;
          explicitHeading = true;
        }
      }

      // Derived speed / vertical rate from position deltas, measured from
      // an anchor that only advances once DERIVATION_MIN_DT_SEC has elapsed.
      // Partial T= records without lon/lat leave the anchor untouched.
      const hasHorizontalPosition =
        (coords[0] !== undefined && coords[0] !== '') ||
        (coords[1] !== undefined && coords[1] !== '');
      if (!hasHorizontalPosition) {
        // fall through to attribute handling below
      } else if (ent.derivTimeSec === undefined || ent.derivLat === undefined || ent.derivLon === undefined) {
        ent.derivLat = ent.lat;
        ent.derivLon = ent.lon;
        ent.derivAltMeters = ent.altMeters;
        ent.derivTimeSec = currentTimeSec;
      } else {
        const dtSec = currentTimeSec - ent.derivTimeSec;
        if (dtSec < 0) {
          // Stream clock reset / recording loop: re-anchor, drop stale rates.
          ent.derivLat = ent.lat;
          ent.derivLon = ent.lon;
          ent.derivAltMeters = ent.altMeters;
          ent.derivTimeSec = currentTimeSec;
          ent.speedKt = 0;
          ent.verticalFpm = 0;
        } else if (dtSec >= DERIVATION_MIN_DT_SEC) {
          const distNm = distanceNm(ent.derivLat, ent.derivLon, ent.lat, ent.lon);
          const impliedKt = (distNm / dtSec) * 3600;
          if (impliedKt > DERIVATION_MAX_SPEED_KT) {
            ent.speedKt = 0;
            ent.verticalFpm = 0;
          } else {
            ent.speedKt = impliedKt;
            const altDeltaFt = (ent.altMeters - (ent.derivAltMeters ?? ent.altMeters)) * 3.28084;
            const fpm = (altDeltaFt / dtSec) * 60;
            ent.verticalFpm = Math.max(
              -DERIVATION_MAX_VERTICAL_FPM,
              Math.min(DERIVATION_MAX_VERTICAL_FPM, fpm)
            );
            if (!explicitHeading && distNm > 0.0002) {
              ent.headingDeg = bearingDeg(ent.derivLat, ent.derivLon, ent.lat, ent.lon);
            }
          }
          ent.derivLat = ent.lat;
          ent.derivLon = ent.lon;
          ent.derivAltMeters = ent.altMeters;
          ent.derivTimeSec = currentTimeSec;
        }
        // dtSec below the minimum: keep the anchor and accumulate.
      }
    } else if (key === 'Name' && val) {
      ent.name = val;
    } else if (key === 'Type' && val) {
      ent.type = val;
      ent.hasType = true;
    } else if (key === 'Color') {
      const mapped = mapAcmiColor(val);
      if (mapped !== null) {
        ent.coalition = mapped;
        ent.hasExplicitColor = true;
      }
    } else if (key === 'Coalition') {
      if (!ent.hasExplicitColor) {
        ent.coalition = mapCoalitionFallback(val);
      }
    } else if (key === 'Country') {
      if (!ent.hasExplicitColor && ent.coalition === 'NEUTRAL') {
        ent.coalition = mapCoalitionFallback(val);
      }
    } else if (key === 'CallSign' && val.trim()) {
      ent.callsign = val.trim();
    } else if (key === 'Pilot' && val.trim()) {
      ent.pilot = val.trim();
    }
  }
}

export interface ParseAcmiOptions {
  /** Called with a 0..1 fraction as lines are consumed (throttled by caller if needed). */
  onProgress?: (fraction: number) => void;
}

export function parseAcmiText(
  content: string,
  fileName = 'Imported Sortie',
  options: ParseAcmiOptions = {}
): AcmiMission {
  const rawLines = content.split(/\r?\n/);

  let refLon = 0;
  let refLat = 0;
  let refTime = new Date().toISOString();
  let title = fileName.replace(/\.(txt\.)?acmi$/i, '').replace(/\.zip$/i, '');

  const entities = new Map<string, RawEntityState>();
  const frames: AcmiFrame[] = [];
  let currentTimeSec = 0;
  let lastSnapshotTime = -999;
  let detectedBullseye: { lat: number; lon: number; isBlue: boolean } | null = null;

  let minLat = 90;
  let maxLat = -90;
  let minLon = 180;
  let maxLon = -180;

  // Copy-on-write frames: each frame's map starts as a shallow copy of the
  // previous frame's, and only entities that changed since the last commit
  // get a fresh track object. Unchanged tracks are shared between frames
  // instead of being re-created (with a copied history) every second.
  let lastCommittedTracks = new Map<string, RadarTrack>();
  const dirtyIds = new Set<string>();

  const commitFrame = (timeSec: number) => {
    if (dirtyIds.size === 0 && frames.length > 0) return;
    const map = new Map(lastCommittedTracks);
    for (const id of dirtyIds) {
      const ent = entities.get(id);
      if (!ent || !shouldIncludeAcmiEntity(ent)) {
        map.delete(id);
        continue;
      }
      const { domain, role } = mapDomainAndRole(ent.type, ent.name);
      const prevTrack = lastCommittedTracks.get(id);
      const history = prevTrack ? [...prevTrack.history.slice(-24)] : [];
      history.push({
        lat: ent.lat,
        lon: ent.lon,
        altFt: Math.round(ent.altMeters * 3.28084),
        t: timeSec,
      });
      map.set(id, {
        id,
        callsign: resolveDisplayCallsign(ent),
        pilot: ent.pilot,
        type: ent.name || 'Unknown',
        coalition: ent.coalition,
        domain,
        role,
        lat: ent.lat,
        lon: ent.lon,
        altitudeFt: Math.max(0, Math.round(ent.altMeters * 3.28084)),
        speedKt: Math.round(ent.speedKt),
        headingDeg: Math.round(ent.headingDeg) % 360,
        verticalFpm: Math.round(ent.verticalFpm),
        radarActive: domain === 'AIR' || role === 'EWR' || role === 'SAM',
        history,
      });
    }
    dirtyIds.clear();
    lastCommittedTracks = map;
    if (map.size > 0 || frames.length > 0) {
      frames.push({ timeSec, tracks: map });
    }
  };

  let continuation = '';
  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    if (options.onProgress && lineIdx % 5000 === 0) {
      options.onProgress(rawLines.length === 0 ? 1 : lineIdx / rawLines.length);
    }
    const merged = continuation ? `${continuation} ${rawLines[lineIdx]}` : rawLines[lineIdx];
    if (hasTrailingUnescapedBackslash(merged)) {
      continuation = merged.slice(0, -1);
      continue;
    }
    continuation = '';

    const line = merged.trim();
    if (!line) continue;
    if (line.startsWith('FileType=') || line.startsWith('FileVersion=')) continue;

    if (line.startsWith('#')) {
      const parsedTime = parseFloat(line.slice(1));
      if (!Number.isNaN(parsedTime)) {
        if (currentTimeSec - lastSnapshotTime >= 1 || frames.length === 0) {
          commitFrame(currentTimeSec);
          lastSnapshotTime = currentTimeSec;
        }
        currentTimeSec = parsedTime;
      }
      continue;
    }

    const parts = splitAcmiFields(line);
    if (parts.length === 0) continue;
    const objId = parts[0].trim();

    // Global metadata record (0,...)
    if (objId === '0') {
      for (let i = 1; i < parts.length; i++) {
        const eq = parts[i].indexOf('=');
        if (eq === -1) continue;
        const key = parts[i].slice(0, eq).trim();
        const val = parts[i].slice(eq + 1);
        if (key === 'ReferenceLongitude') refLon = parseFloat(val) || 0;
        else if (key === 'ReferenceLatitude') refLat = parseFloat(val) || 0;
        else if (key === 'ReferenceTime') refTime = val;
        else if (key === 'Title' && val) title = val;
      }
      continue;
    }

    // Removal (-id)
    if (objId.startsWith('-')) {
      const deadId = objId.slice(1);
      entities.delete(deadId);
      dirtyIds.add(deadId);
      continue;
    }

    if (!/^[0-9a-fA-F]+$/.test(objId)) continue;

    let ent = entities.get(objId);
    if (!ent) {
      ent = newRawEntity(objId, refLon, refLat);
      entities.set(objId, ent);
    }

    applyEntityAttributes(ent, parts, refLon, refLat, currentTimeSec);
    dirtyIds.add(objId);

    if (ent.type.toUpperCase().includes('BULLSEYE') && ent.hasPosition) {
      if (!detectedBullseye || (!detectedBullseye.isBlue && ent.coalition === 'BLUE')) {
        detectedBullseye = { lat: ent.lat, lon: ent.lon, isBlue: ent.coalition === 'BLUE' };
      }
    }

    if (shouldIncludeAcmiEntity(ent) && ent.lat !== 0 && ent.lon !== 0) {
      minLat = Math.min(minLat, ent.lat);
      maxLat = Math.max(maxLat, ent.lat);
      minLon = Math.min(minLon, ent.lon);
      maxLon = Math.max(maxLon, ent.lon);
    }
  }

  commitFrame(currentTimeSec);
  options.onProgress?.(1);

  const validBounds = minLat <= maxLat && minLon <= maxLon;
  const centerLat = validBounds ? (minLat + maxLat) / 2 : 42.2;
  const centerLon = validBounds ? (minLon + maxLon) / 2 : 41.8;

  return {
    title,
    referenceTimeIso: refTime,
    durationSec: Math.max(10, currentTimeSec),
    frames,
    centerLat,
    centerLon,
    bullseyeLat: detectedBullseye ? detectedBullseye.lat : centerLat,
    bullseyeLon: detectedBullseye ? detectedBullseye.lon : centerLon,
  };
}

export function generateSampleAcmiText(): string {
  const lines: string[] = [
    'FileType=text/acmi/tacview',
    'FileVersion=2.2',
    '0,ReferenceTime=2026-12-06T14:00:00Z',
    '0,Title=Operation Caucasus Resolve (ACMI Sample)',
    '0,ReferenceLatitude=42.0',
    '0,ReferenceLongitude=41.5',
    '#0',
    '101,T=0.20|0.40|7620|0|0|090|0|0|090,Name=F-16CM,Type=Air+FixedWing,Color=Blue,Coalition=Allies,CallSign=Uzi 1-1,Pilot=Maj. Vance',
    '102,T=0.18|0.37|7620|0|0|090|0|0|090,Name=F-16CM,Type=Air+FixedWing,Color=Blue,Coalition=Allies,CallSign=Uzi 1-2,Pilot=Capt. Sato',
    '103,T=-0.30|0.10|9144|0|0|045|0|0|045,Name=E-3A,Type=Air+FixedWing,Color=Blue,Coalition=Allies,CallSign=Magic 1-1',
    '201,T=1.40|0.75|8534|0|0|255|0|0|255,Name=Su-27S,Type=Air+FixedWing,Color=Red,Coalition=Enemies,CallSign=Bear 41',
    '202,T=1.44|0.72|8230|0|0|255|0|0|255,Name=Su-27S,Type=Air+FixedWing,Color=Red,Coalition=Enemies,CallSign=Bear 42',
    '203,T=1.60|0.20|6096|0|0|280|0|0|280,Name=MiG-29A,Type=Air+FixedWing,Color=Red,Coalition=Enemies,CallSign=Viper Red 1',
  ];

  for (let t = 2; t <= 120; t += 2) {
    lines.push(`#${t}`);
    const p = t / 120;
    const uzi1Lon = 0.2 + p * 0.58;
    const uzi1Lat = 0.4 + Math.sin(p * Math.PI) * 0.14;
    const uziHdg = p < 0.55 ? 78 : 102;
    lines.push(`101,T=${uzi1Lon.toFixed(4)}|${uzi1Lat.toFixed(4)}|${(7620 + p * 900).toFixed(0)}|0|0|${uziHdg}|0|0|${uziHdg}`);
    lines.push(`102,T=${(uzi1Lon - 0.025).toFixed(4)}|${(uzi1Lat - 0.028).toFixed(4)}|${(7620 + p * 850).toFixed(0)}|0|0|${uziHdg}|0|0|${uziHdg}`);

    const magicLon = -0.3 + Math.sin(p * Math.PI * 2) * 0.08;
    const magicLat = 0.1 + Math.cos(p * Math.PI * 2) * 0.08;
    const magicHdg = Math.round(((p * 360 + 90) % 360));
    lines.push(`103,T=${magicLon.toFixed(4)}|${magicLat.toFixed(4)}|9144|0|0|${magicHdg}|0|0|${magicHdg}`);

    const bearLon = 1.4 - p * 0.62;
    const bearLat = 0.75 - p * 0.22;
    lines.push(`201,T=${bearLon.toFixed(4)}|${bearLat.toFixed(4)}|8534|0|0|250|0|0|250`);
    lines.push(`202,T=${(bearLon + 0.03).toFixed(4)}|${(bearLat - 0.025).toFixed(4)}|8230|0|0|250|0|0|250`);

    const migLon = 1.6 - p * 0.72;
    const migLat = 0.2 + p * 0.18;
    lines.push(`203,T=${migLon.toFixed(4)}|${migLat.toFixed(4)}|${(6096 + p * 1400).toFixed(0)}|0|0|285|0|0|285`);
  }

  return lines.join('\n');
}

export function buildTacviewHandshake(clientName = 'Linesman-GCI', password = ''): string {
  // Tacview Real-Time Telemetry Protocol handshake (null-terminated)
  const pwdLine = password ? password : '';
  return `XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\n${clientName}\n${pwdLine}\0`;
}

/** Upper bound for one ACMI line; protects the tab from a broken/hostile feed. */
export const MAX_ACMI_LINE_CHARS = 1_000_000;

export class StreamingAcmiSession {
  private refLon = 0;
  private refLat = 0;
  private currentTimeSec = 0;
  private hasFrameTime = false;
  private referenceTimeIso = '';
  private lastHistoryTimeSec = -999;
  private entities = new Map<string, RawEntityState>();
  private historyMap = new Map<string, { lat: number; lon: number; altFt: number; t: number }[]>();
  private lineBuffer = '';
  private continuationBuffer = '';
  private bullseye: { lat: number; lon: number; isBlue: boolean } | null = null;

  /**
   * Mission clock for the live feed: recording reference time plus the
   * latest frame offset. Null until the first frame timestamp arrives.
   * With a delayed feed (e.g. Tacview's 10-minute delay) this correctly
   * lags real Zulu time.
   */
  getMissionClock(): { referenceTimeIso: string; elapsedSec: number } | null {
    if (!this.hasFrameTime) return null;
    return { referenceTimeIso: this.referenceTimeIso, elapsedSec: this.currentTimeSec };
  }

  getBullseye(): { lat: number; lon: number } | null {
    return this.bullseye ? { lat: this.bullseye.lat, lon: this.bullseye.lon } : null;
  }

  feedChunk(chunkText: string): RadarTrack[] | null {
    this.lineBuffer += chunkText.replace(/\0/g, '');
    if (this.lineBuffer.length > MAX_ACMI_LINE_CHARS && !/[\r\n]/.test(this.lineBuffer)) {
      this.lineBuffer = '';
      throw new Error('ACMI stream sent an oversized line; disconnecting.');
    }
    const rawLines = this.lineBuffer.split(/\r?\n/);
    this.lineBuffer = rawLines.pop() ?? '';
    if (this.lineBuffer.length > MAX_ACMI_LINE_CHARS) {
      this.lineBuffer = '';
      throw new Error('ACMI stream sent an oversized line; disconnecting.');
    }

    let dirty = false;

    for (const rawLine of rawLines) {
      const merged = this.continuationBuffer ? `${this.continuationBuffer} ${rawLine}` : rawLine;
      if (merged.length > MAX_ACMI_LINE_CHARS) {
        this.continuationBuffer = '';
        throw new Error('ACMI stream sent an oversized line; disconnecting.');
      }
      if (hasTrailingUnescapedBackslash(merged)) {
        this.continuationBuffer = merged.slice(0, -1);
        continue;
      }
      this.continuationBuffer = '';

      const line = merged.trim();
      if (!line) continue;
      if (
        line.startsWith('XtraLib.') ||
        line.startsWith('Tacview.') ||
        line.startsWith('FileType=') ||
        line.startsWith('FileVersion=')
      ) {
        continue;
      }

      if (line.startsWith('#')) {
        const parsedTime = parseFloat(line.slice(1));
        if (!Number.isNaN(parsedTime)) {
          this.currentTimeSec = parsedTime;
          this.hasFrameTime = true;
          dirty = true;
        }
        continue;
      }

      const parts = splitAcmiFields(line);
      if (parts.length === 0) continue;
      const objId = parts[0].trim();

      if (objId === '0') {
        for (let i = 1; i < parts.length; i++) {
          const eq = parts[i].indexOf('=');
          if (eq === -1) continue;
          const key = parts[i].slice(0, eq).trim();
          const val = parts[i].slice(eq + 1);
          if (key === 'ReferenceLongitude') this.refLon = parseFloat(val) || 0;
          else if (key === 'ReferenceLatitude') this.refLat = parseFloat(val) || 0;
          else if (key === 'ReferenceTime') this.referenceTimeIso = val.trim();
        }
        continue;
      }

      if (objId.startsWith('-')) {
        const deadId = objId.slice(1);
        this.entities.delete(deadId);
        this.historyMap.delete(deadId);
        dirty = true;
        continue;
      }

      if (!/^[0-9a-fA-F]+$/.test(objId)) continue;

      let ent = this.entities.get(objId);
      if (!ent) {
        ent = newRawEntity(objId, this.refLon, this.refLat);
        this.entities.set(objId, ent);
      }

      applyEntityAttributes(ent, parts, this.refLon, this.refLat, this.currentTimeSec);

      if (ent.type.toUpperCase().includes('BULLSEYE') && ent.hasPosition) {
        if (!this.bullseye || (!this.bullseye.isBlue && ent.coalition === 'BLUE')) {
          this.bullseye = { lat: ent.lat, lon: ent.lon, isBlue: ent.coalition === 'BLUE' };
        }
      }

      dirty = true;
    }

    if (!dirty) return null;

    const recordHist = this.currentTimeSec - this.lastHistoryTimeSec >= 2;
    if (recordHist) this.lastHistoryTimeSec = this.currentTimeSec;

    const tracks: RadarTrack[] = [];
    this.entities.forEach((ent, id) => {
      if (!shouldIncludeAcmiEntity(ent)) return;
      const { domain, role } = mapDomainAndRole(ent.type, ent.name);
      const altFt = Math.max(0, Math.round(ent.altMeters * 3.28084));
      let hist = this.historyMap.get(id) ?? [];
      if (recordHist) {
        hist = [...hist.slice(-24), { lat: ent.lat, lon: ent.lon, altFt, t: this.currentTimeSec }];
        this.historyMap.set(id, hist);
      }

      tracks.push({
        id,
        callsign: resolveDisplayCallsign(ent),
        pilot: ent.pilot,
        type: ent.name || 'Unknown',
        coalition: ent.coalition,
        domain,
        role,
        lat: ent.lat,
        lon: ent.lon,
        altitudeFt: altFt,
        speedKt: Math.round(ent.speedKt),
        headingDeg: Math.round(ent.headingDeg) % 360,
        verticalFpm: Math.round(ent.verticalFpm),
        radarActive: domain === 'AIR' || role === 'EWR' || role === 'SAM',
        history: hist,
      });
    });

    return tracks;
  }
}
