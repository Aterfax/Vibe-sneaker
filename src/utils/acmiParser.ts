import {
  AcmiFrame,
  AcmiMission,
  AcmiStoredTrack,
  AcmiTrackMeta,
  Coalition,
  RadarTrack,
  TrackDomain,
  TrackRole,
} from '../types/gci';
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
  // Caches derived from type/name/pilot/callsign. A server recording has
  // millions of update lines; recomputing inclusion (regexes, uppercase
  // copies), domain/role and the display callsign for every line is the
  // parser's main CPU and allocation cost. Invalidated in
  // applyEntityAttributes when a relevant attribute changes.
  includedCache?: boolean;
  excludedLockedCache?: boolean;
  isBullseyeCache?: boolean;
  domainRoleCache?: { domain: TrackDomain; role: TrackRole };
  callsignCache?: string;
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

const EXCLUDED_TYPE_MARKERS = [
  'NAVAID',
  'WEAPON',
  'MISSILE',
  'BOMB',
  'PROJECTILE',
  'SHELL',
  'ROCKET',
  'DECOY',
  'CHAFF',
  'FLARE',
  'SHRAPNEL',
  'MISC',
  'PARACHUTIST',
  'STATIC',
  'INFANTRY',
  'HUMAN',
];

function shouldIncludeAcmiEntity(ent: RawEntityState): boolean {
  if (!ent.hasPosition || !Number.isFinite(ent.lat) || !Number.isFinite(ent.lon)) return false;
  if (ent.includedCache !== undefined) return ent.includedCache;

  let included: boolean;
  if (!ent.hasType && ent.name === 'Unknown') {
    included = false;
  } else {
    const t = ent.type.toUpperCase();
    if (EXCLUDED_TYPE_MARKERS.some((marker) => t.includes(marker))) {
      included = false;
    } else {
      const tokens = getTypeTokens(ent.type);
      if (tokens.has('AIR') || tokens.has('SEA') || tokens.has('WATERCRAFT')) {
        included = true;
      } else if (tokens.has('GROUND')) {
        included = RADAR_EMITTER_RE.test(ent.name);
      } else {
        included = true;
      }
    }
  }
  ent.includedCache = included;
  return included;
}

/**
 * Entities whose type alone excludes them (chaff, weapons, projectiles…)
 * make up the overwhelming majority of objects in a server recording.
 * Once the type is known, their update lines can be skipped almost
 * entirely; only a later Type= change can bring one back, and the caller
 * checks for that. Bullseyes are exempt: their position/colour still
 * need tracking for bullseye detection.
 */
function isExcludedLocked(ent: RawEntityState): boolean {
  if (!ent.hasType) return false;
  if (ent.excludedLockedCache !== undefined) return ent.excludedLockedCache;
  const t = ent.type.toUpperCase();
  const locked =
    !t.includes('BULLSEYE') && EXCLUDED_TYPE_MARKERS.some((marker) => t.includes(marker));
  ent.excludedLockedCache = locked;
  return locked;
}

function isBullseyeEntity(ent: RawEntityState): boolean {
  if (ent.isBullseyeCache !== undefined) return ent.isBullseyeCache;
  const result = ent.type.toUpperCase().includes('BULLSEYE');
  ent.isBullseyeCache = result;
  return result;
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
  // Fast path: almost no lines contain escapes, and the char-by-char
  // builder below allocates a cons-string per character on millions of
  // lines. split(',') is equivalent when there is no backslash.
  if (!line.includes('\\')) return line.split(',');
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
  if (ent.callsignCache !== undefined) return ent.callsignCache;
  let resolved: string;
  if (ent.callsign && ent.callsign !== ent.id) {
    resolved = ent.callsign;
  } else if (
    ent.pilot &&
    !/^(USA|RUSSIA|CJTF|Insurgents|Combined)\s+(air|gnd|sea)\s+\d+/i.test(ent.pilot.trim())
  ) {
    resolved = ent.pilot.trim();
  } else {
    resolved = ent.name !== 'Unknown' ? ent.name : ent.id;
  }
  ent.callsignCache = resolved;
  return resolved;
}

function entityDomainRole(ent: RawEntityState): { domain: TrackDomain; role: TrackRole } {
  if (!ent.domainRoleCache) ent.domainRoleCache = mapDomainAndRole(ent.type, ent.name);
  return ent.domainRoleCache;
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
      ent.includedCache = undefined;
      ent.domainRoleCache = undefined;
      ent.callsignCache = undefined;
    } else if (key === 'Type' && val) {
      ent.type = val;
      ent.hasType = true;
      ent.includedCache = undefined;
      ent.excludedLockedCache = undefined;
      ent.isBullseyeCache = undefined;
      ent.domainRoleCache = undefined;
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
      ent.callsignCache = undefined;
    } else if (key === 'Pilot' && val.trim()) {
      ent.pilot = val.trim();
      ent.callsignCache = undefined;
    }
  }
}

export interface ParseAcmiOptions {
  /** Called with a 0..1 fraction as input is consumed. */
  onProgress?: (fraction: number) => void;
}

/** Upper bound for one ACMI line; protects the tab from a broken/hostile feed or file. */
export const MAX_ACMI_LINE_CHARS = 1_000_000;

/** Playback frames between full state snapshots (see AcmiFrame). */
export const ACMI_KEYFRAME_INTERVAL = 120;

function buildStoredTrack(ent: RawEntityState, prevMeta: AcmiTrackMeta | undefined): AcmiStoredTrack {
  const { domain, role } = entityDomainRole(ent);
  const callsign = resolveDisplayCallsign(ent);
  const type = ent.name || 'Unknown';
  const radarActive = domain === 'AIR' || role === 'EWR' || role === 'SAM';
  let meta = prevMeta;
  if (
    !meta ||
    meta.callsign !== callsign ||
    meta.pilot !== ent.pilot ||
    meta.type !== type ||
    meta.coalition !== ent.coalition ||
    meta.domain !== domain ||
    meta.role !== role ||
    meta.radarActive !== radarActive
  ) {
    meta = {
      id: ent.id,
      callsign,
      pilot: ent.pilot,
      type,
      coalition: ent.coalition,
      domain,
      role,
      radarActive,
    };
  }
  return {
    meta,
    lat: ent.lat,
    lon: ent.lon,
    altitudeFt: Math.max(0, Math.round(ent.altMeters * 3.28084)),
    speedKt: Math.round(ent.speedKt),
    headingDeg: Math.round(ent.headingDeg) % 360,
    verticalFpm: Math.round(ent.verticalFpm),
  };
}

/**
 * Incremental ACMI recording parser. Feed decoded text in chunks (from a
 * decompression stream, say) and call finish() at end of input. Unlike
 * the previous whole-text parser, this never materialises the full
 * recording text, a split-lines array, a full track map per frame, or a
 * copied history array per track update — on a four-hour Hoggit GAW
 * recording those cost ~1.1 GB peak RSS and ~350 MB retained heap. The
 * retained mission is delta frames with shared track metadata (see
 * AcmiFrame); use materializeAcmiFrame() to get RadarTracks for display.
 */
export class AcmiRecordingParser {
  private refLon = 0;
  private refLat = 0;
  private refTime = new Date().toISOString();
  private title: string;
  private readonly entities = new Map<string, RawEntityState>();
  private readonly frames: AcmiFrame[] = [];
  private currentTimeSec = 0;
  private lastSnapshotTime = -999;
  private detectedBullseye: { lat: number; lon: number; isBlue: boolean } | null = null;
  private minLat = 90;
  private maxLat = -90;
  private minLon = 180;
  private maxLon = -180;
  /** Included tracks as of the last committed frame. */
  private readonly currentState = new Map<string, AcmiStoredTrack>();
  private readonly dirtyIds = new Set<string>();
  private continuation = '';
  private lineBuffer = '';

  constructor(fileName = 'Imported Sortie') {
    this.title = fileName.replace(/\.(txt\.)?acmi$/i, '').replace(/\.zip$/i, '');
  }

  feed(chunk: string): void {
    if (!chunk) return;
    const text = this.lineBuffer ? this.lineBuffer + chunk : chunk;
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl === -1) break;
      let line = text.slice(start, nl);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.processRawLine(line);
      start = nl + 1;
    }
    this.lineBuffer = start === 0 ? text : text.slice(start);
    if (this.lineBuffer.length > MAX_ACMI_LINE_CHARS) {
      this.lineBuffer = '';
      throw new Error('ACMI recording contains an oversized line.');
    }
  }

  finish(): AcmiMission {
    if (this.lineBuffer) {
      const rest = this.lineBuffer;
      this.lineBuffer = '';
      this.processRawLine(rest.endsWith('\r') ? rest.slice(0, -1) : rest);
    }
    this.commitFrame(this.currentTimeSec);

    const validBounds = this.minLat <= this.maxLat && this.minLon <= this.maxLon;
    const centerLat = validBounds ? (this.minLat + this.maxLat) / 2 : 42.2;
    const centerLon = validBounds ? (this.minLon + this.maxLon) / 2 : 41.8;

    return {
      title: this.title,
      referenceTimeIso: this.refTime,
      durationSec: Math.max(10, this.currentTimeSec),
      frames: this.frames,
      centerLat,
      centerLon,
      bullseyeLat: this.detectedBullseye ? this.detectedBullseye.lat : centerLat,
      bullseyeLon: this.detectedBullseye ? this.detectedBullseye.lon : centerLon,
    };
  }

  private commitFrame(timeSec: number): void {
    if (this.dirtyIds.size === 0 && this.frames.length > 0) return;
    const changes = new Map<string, AcmiStoredTrack | null>();
    for (const id of this.dirtyIds) {
      const ent = this.entities.get(id);
      if (!ent || !shouldIncludeAcmiEntity(ent)) {
        if (this.currentState.delete(id)) changes.set(id, null);
        continue;
      }
      const stored = buildStoredTrack(ent, this.currentState.get(id)?.meta);
      this.currentState.set(id, stored);
      changes.set(id, stored);
    }
    this.dirtyIds.clear();
    if (this.currentState.size > 0 || this.frames.length > 0) {
      const frame: AcmiFrame = { timeSec, changes };
      if (this.frames.length % ACMI_KEYFRAME_INTERVAL === 0) {
        frame.snapshot = new Map(this.currentState);
      }
      this.frames.push(frame);
    }
  }

  private processRawLine(rawLine: string): void {
    const merged = this.continuation ? `${this.continuation} ${rawLine}` : rawLine;
    if (merged.length > MAX_ACMI_LINE_CHARS) {
      this.continuation = '';
      throw new Error('ACMI recording contains an oversized line.');
    }
    if (hasTrailingUnescapedBackslash(merged)) {
      this.continuation = merged.slice(0, -1);
      return;
    }
    this.continuation = '';

    const line = merged.trim();
    if (!line) return;
    if (line.startsWith('FileType=') || line.startsWith('FileVersion=')) return;

    if (line.startsWith('#')) {
      const parsedTime = parseFloat(line.slice(1));
      if (!Number.isNaN(parsedTime)) {
        if (this.currentTimeSec - this.lastSnapshotTime >= 1 || this.frames.length === 0) {
          this.commitFrame(this.currentTimeSec);
          this.lastSnapshotTime = this.currentTimeSec;
        }
        this.currentTimeSec = parsedTime;
      }
      return;
    }

    const parts = splitAcmiFields(line);
    if (parts.length === 0) return;
    const objId = parts[0].trim();

    // Global metadata record (0,...)
    if (objId === '0') {
      for (let i = 1; i < parts.length; i++) {
        const eq = parts[i].indexOf('=');
        if (eq === -1) continue;
        const key = parts[i].slice(0, eq).trim();
        const val = parts[i].slice(eq + 1);
        if (key === 'ReferenceLongitude') this.refLon = parseFloat(val) || 0;
        else if (key === 'ReferenceLatitude') this.refLat = parseFloat(val) || 0;
        else if (key === 'ReferenceTime') this.refTime = val;
        else if (key === 'Title' && val) this.title = val;
      }
      return;
    }

    // Removal (-id)
    if (objId.startsWith('-')) {
      const deadId = objId.slice(1);
      this.entities.delete(deadId);
      if (this.currentState.has(deadId)) this.dirtyIds.add(deadId);
      return;
    }

    if (!/^[0-9a-fA-F]+$/.test(objId)) return;

    let ent = this.entities.get(objId);
    if (!ent) {
      ent = newRawEntity(objId, this.refLon, this.refLat);
      this.entities.set(objId, ent);
    }

    if (isExcludedLocked(ent)) {
      // Chaff/weapon/projectile churn: only a Type= change can make this
      // entity relevant again, everything else can be skipped.
      let hasTypeChange = false;
      for (let i = 1; i < parts.length; i++) {
        if (parts[i].startsWith('Type=')) {
          hasTypeChange = true;
          break;
        }
      }
      if (!hasTypeChange) return;
    }

    applyEntityAttributes(ent, parts, this.refLon, this.refLat, this.currentTimeSec);

    if (isBullseyeEntity(ent) && ent.hasPosition) {
      if (!this.detectedBullseye || (!this.detectedBullseye.isBlue && ent.coalition === 'BLUE')) {
        this.detectedBullseye = { lat: ent.lat, lon: ent.lon, isBlue: ent.coalition === 'BLUE' };
      }
    }

    const included = shouldIncludeAcmiEntity(ent);
    if (included || this.currentState.has(objId)) this.dirtyIds.add(objId);

    if (included && ent.lat !== 0 && ent.lon !== 0) {
      this.minLat = Math.min(this.minLat, ent.lat);
      this.maxLat = Math.max(this.maxLat, ent.lat);
      this.minLon = Math.min(this.minLon, ent.lon);
      this.maxLon = Math.max(this.maxLon, ent.lon);
    }
  }
}

export function parseAcmiText(
  content: string,
  fileName = 'Imported Sortie',
  options: ParseAcmiOptions = {}
): AcmiMission {
  const parser = new AcmiRecordingParser(fileName);
  // Feed in slices so progress reporting keeps working and the parser
  // never builds a split-lines array over the whole recording.
  const CHUNK_CHARS = 64 * 1024;
  for (let offset = 0; offset < content.length; offset += CHUNK_CHARS) {
    parser.feed(content.slice(offset, offset + CHUNK_CHARS));
    options.onProgress?.(Math.min(1, (offset + CHUNK_CHARS) / content.length));
  }
  const mission = parser.finish();
  options.onProgress?.(1);
  return mission;
}

/** Index of the latest frame at or before timeSec (clamped to frame 0). */
export function findAcmiFrameIndex(mission: AcmiMission, timeSec: number): number {
  const frames = mission.frames;
  if (frames.length === 0) return -1;
  let lo = 0;
  let hi = frames.length - 1;
  let chosen = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].timeSec <= timeSec) {
      chosen = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return chosen;
}

const HISTORY_POINTS = 60;
/**
 * How far back materialisation scans for trail points. Active tracks
 * change about once a second, so 25 points are found within ~25 frames;
 * the bound just stops static tracks (one change in four hours) from
 * forcing a scan of the whole recording on every playback tick. Their
 * trail is a single point either way.
 */
const HISTORY_SCAN_FRAMES = 300;

/**
 * Materialise the RadarTracks for one playback frame from the stored
 * delta frames, rebuilding each track's trail history from its recent
 * stored updates. Cost is bounded by the keyframe interval plus the
 * history scan, independent of recording length.
 */
export function materializeAcmiFrame(
  mission: AcmiMission,
  frameIndex: number
): Map<string, RadarTrack> {
  const frames = mission.frames;
  const result = new Map<string, RadarTrack>();
  if (frames.length === 0 || frameIndex < 0) return result;
  const index = Math.min(frameIndex, frames.length - 1);

  let keyIndex = index;
  while (keyIndex > 0 && !frames[keyIndex].snapshot) keyIndex--;
  const state = new Map<string, AcmiStoredTrack>(frames[keyIndex].snapshot);
  for (let i = frames[keyIndex].snapshot ? keyIndex + 1 : keyIndex; i <= index; i++) {
    for (const [id, change] of frames[i].changes) {
      if (change === null) state.delete(id);
      else state.set(id, change);
    }
  }

  for (const [id, stored] of state) {
    const history: { lat: number; lon: number; altFt: number; t: number }[] = [];
    for (
      let i = index;
      i >= 0 && history.length < HISTORY_POINTS && index - i < HISTORY_SCAN_FRAMES;
      i--
    ) {
      const change = frames[i].changes.get(id);
      if (change === undefined) continue;
      if (change === null) break; // removed before this point; older points are a previous life
      history.push({
        lat: change.lat,
        lon: change.lon,
        altFt: change.altitudeFt,
        t: frames[i].timeSec,
      });
    }
    history.reverse();
    const { meta } = stored;
    result.set(id, {
      id: meta.id,
      callsign: meta.callsign,
      pilot: meta.pilot,
      type: meta.type,
      coalition: meta.coalition,
      domain: meta.domain,
      role: meta.role,
      lat: stored.lat,
      lon: stored.lon,
      altitudeFt: stored.altitudeFt,
      speedKt: stored.speedKt,
      headingDeg: stored.headingDeg,
      verticalFpm: stored.verticalFpm,
      radarActive: meta.radarActive,
      history,
    });
  }
  return result;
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
      const { domain, role } = entityDomainRole(ent);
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
