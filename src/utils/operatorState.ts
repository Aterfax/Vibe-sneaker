import {
  Annotation,
  GroundVisibilityMode,
  RadarTrack,
  ScopeSettings,
  TagProfile,
  TrackRadiusConfig,
  WatchZone,
} from '../types/gci';
import { normalizeTags, normalizeTypeKey } from './profiles';
import { sanitizeAnnotations } from './annotations';

/**
 * Durable operator state: scope settings, watch zones and WR/TR rings kept
 * per theatre, and the watched-track id set. Persisted to localStorage so a
 * reload or server switch does not wipe the operator's setup. Everything
 * read back is sanitised — stored JSON is treated as untrusted input.
 */
export interface OperatorState {
  /** True when state was restored from storage (vs first-run defaults). */
  restored: boolean;
  settings: ScopeSettings;
  watchZonesByTheater: Record<string, WatchZone[]>;
  /** Operator-drawn annotations per theatre; never sent to the server. */
  annotationsByTheater: Record<string, Annotation[]>;
  trackRadiiByTheater: Record<string, Record<string, TrackRadiusConfig>>;
  trackTagsByTheater: Record<string, Record<string, string[]>>;
  /** Type tags keyed by normalised type name; global, not per theatre. */
  typeTags: Record<string, string[]>;
  profiles: TagProfile[];
  watchedIds: string[];
  /** Viewer-selected ground visibility per server id (clamped to policy). */
  groundVisibilityByServer: Record<string, GroundVisibilityMode>;
}

// Legacy storage key retained across the Linesman rename so saved state survives.
export const OPERATOR_STATE_STORAGE_KEY = 'overlord_gci_operator_state_v1';

const MAX_WATCHED_IDS = 2000;
const MAX_ZONES_PER_THEATER = 200;
const MAX_RADII_PER_THEATER = 2000;
const MAX_TAGGED_TRACKS_PER_THEATER = 2000;
const MAX_TAGS_PER_TRACK = 20;
const MAX_PROFILES = 50;
const MAX_TAGGED_TYPES = 500;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function sanitizeSettings(raw: unknown, defaults: ScopeSettings): ScopeSettings {
  if (!isRecord(raw)) return { ...defaults };
  const bool = (key: keyof ScopeSettings): boolean =>
    typeof raw[key] === 'boolean' ? (raw[key] as boolean) : (defaults[key] as boolean);
  return {
    theme: oneOf(raw.theme, ['dark-radar', 'night-amber', 'daylight'] as const, defaults.theme),
    mapLayer: oneOf(
      raw.mapLayer,
      [
        'esri-dark-gray',
        'esri-imagery',
        'esri-topo',
        'esri-light-gray',
        'esri-streets',
        'esri-relief',
        'vector-radar',
        'maplibre-3d',
      ] as const,
      defaults.mapLayer
    ),
    mapOpacity: finiteNumber(raw.mapOpacity, defaults.mapOpacity, 0, 1),
    units: oneOf(raw.units, ['IMPERIAL', 'METRIC'] as const, defaults.units),
    showBullseyeGrid: bool('showBullseyeGrid'),
    showRangeRings: bool('showRangeRings'),
    showTerrain: bool('showTerrain'),
    showAirbases: bool('showAirbases'),
    showThreatRings: bool('showThreatRings'),
    showTrails: bool('showTrails'),
    showTrackIcons: bool('showTrackIcons'),
    showTrackLabels: bool('showTrackLabels'),
    trailLength: Math.round(finiteNumber(raw.trailLength, defaults.trailLength, 0, 60)),
    dataBlockDensity: oneOf(
      raw.dataBlockDensity,
      ['FULL', 'COMPACT', 'MINIMAL'] as const,
      defaults.dataBlockDensity
    ),
    coordinateFormat: oneOf(
      raw.coordinateFormat,
      ['DDM', 'DMS', 'MGRS'] as const,
      defaults.coordinateFormat
    ),
    audioAlerts: bool('audioAlerts'),
    useMagnetic: bool('useMagnetic'),
  };
}

export function sanitizeWatchZone(raw: unknown): WatchZone | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (
    typeof raw.lat !== 'number' ||
    !Number.isFinite(raw.lat) ||
    raw.lat < -90 ||
    raw.lat > 90 ||
    typeof raw.lon !== 'number' ||
    !Number.isFinite(raw.lon) ||
    raw.lon < -180 ||
    raw.lon > 180
  ) {
    return null;
  }
  const lat = raw.lat;
  const lon = raw.lon;
  return {
    id: raw.id.slice(0, 80),
    label: typeof raw.label === 'string' && raw.label ? raw.label.slice(0, 80) : 'Watch Zone',
    shape: oneOf(raw.shape, ['CIRCLE', 'RECTANGLE'] as const, 'CIRCLE'),
    lat,
    lon,
    radiusNm: finiteNumber(raw.radiusNm, 25, 1, 500),
    widthNm: finiteNumber(raw.widthNm, 40, 1, 1000),
    heightNm: finiteNumber(raw.heightNm, 40, 1, 1000),
    angleDeg: finiteNumber(raw.angleDeg, 0, -360, 360),
    watchCoalition: oneOf(raw.watchCoalition, ['BLUE', 'RED', 'NEUTRAL', 'ALL'] as const, 'RED'),
    enabled: raw.enabled !== false,
    // Breach state is derived live; never restore it.
    breachedIds: [],
  };
}

export function sanitizeZonesByTheater(raw: unknown): Record<string, WatchZone[]> {
  if (!isRecord(raw)) return {};
  const out: Record<string, WatchZone[]> = {};
  for (const [theaterId, zones] of Object.entries(raw)) {
    if (!Array.isArray(zones)) continue;
    const clean = zones
      .slice(0, MAX_ZONES_PER_THEATER)
      .map(sanitizeWatchZone)
      .filter((z): z is WatchZone => z !== null);
    // Keep empty arrays: deleting every zone in a theatre is a choice
    // that must survive reload, not resurrect the defaults.
    out[theaterId.slice(0, 80)] = clean;
  }
  return out;
}

export function sanitizeAnnotationsByTheater(raw: unknown): Record<string, Annotation[]> {
  if (!isRecord(raw)) return {};
  const out: Record<string, Annotation[]> = {};
  for (const [theaterId, annotations] of Object.entries(raw)) {
    if (!Array.isArray(annotations)) continue;
    out[theaterId.slice(0, 80)] = sanitizeAnnotations(annotations);
  }
  return out;
}

export function sanitizeRadiiByTheater(
  raw: unknown
): Record<string, Record<string, TrackRadiusConfig>> {
  if (!isRecord(raw)) return {};
  const out: Record<string, Record<string, TrackRadiusConfig>> = {};
  for (const [theaterId, radii] of Object.entries(raw)) {
    if (!isRecord(radii)) continue;
    const clean: Record<string, TrackRadiusConfig> = {};
    for (const [trackId, cfg] of Object.entries(radii).slice(0, MAX_RADII_PER_THEATER)) {
      if (!isRecord(cfg)) continue;
      const warning = finiteNumber(cfg.warningRadiusNm, 0, 0, 500);
      const threat = finiteNumber(cfg.threatRadiusNm, 0, 0, 500);
      if (warning > 0 || threat > 0) {
        clean[trackId.slice(0, 80)] = {
          ...(warning > 0 ? { warningRadiusNm: warning } : {}),
          ...(threat > 0 ? { threatRadiusNm: threat } : {}),
        };
      }
    }
    out[theaterId.slice(0, 80)] = clean;
  }
  return out;
}

export function sanitizeTagsByTheater(
  raw: unknown
): Record<string, Record<string, string[]>> {
  if (!isRecord(raw)) return {};
  const out: Record<string, Record<string, string[]>> = {};
  for (const [theaterId, byTrack] of Object.entries(raw)) {
    if (!isRecord(byTrack)) continue;
    const clean: Record<string, string[]> = {};
    for (const [trackId, tags] of Object.entries(byTrack).slice(
      0,
      MAX_TAGGED_TRACKS_PER_THEATER
    )) {
      if (!Array.isArray(tags)) continue;
      const normalized = normalizeTags(
        tags.filter((t): t is string => typeof t === 'string')
      ).slice(0, MAX_TAGS_PER_TRACK);
      if (normalized.length > 0) clean[trackId.slice(0, 80)] = normalized;
    }
    out[theaterId.slice(0, 80)] = clean;
  }
  return out;
}

export function sanitizeTypeTags(raw: unknown): Record<string, string[]> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [type, tags] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_TAGGED_TYPES) break;
    if (!Array.isArray(tags)) continue;
    const key = normalizeTypeKey(type);
    if (!key) continue;
    const normalized = normalizeTags(
      tags.filter((t): t is string => typeof t === 'string')
    ).slice(0, MAX_TAGS_PER_TRACK);
    if (normalized.length === 0) continue;
    // Merge rather than overwrite if two stored keys normalise alike.
    out[key] = normalizeTags([...(out[key] ?? []), ...normalized]).slice(0, MAX_TAGS_PER_TRACK);
  }
  return out;
}

export function sanitizeTagProfiles(raw: unknown): TagProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: TagProfile[] = [];
  for (const item of raw.slice(0, MAX_PROFILES)) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== 'string' || !item.id) continue;
    if (typeof item.name !== 'string' || !item.name.trim()) continue;
    const tags = Array.isArray(item.tags)
      ? normalizeTags(item.tags.filter((t): t is string => typeof t === 'string')).slice(
          0,
          MAX_TAGS_PER_TRACK
        )
      : [];
    const warning = finiteNumber(item.warningRadiusNm, 0, 0, 500);
    const threat = finiteNumber(item.threatRadiusNm, 0, 0, 500);
    out.push({
      id: item.id.slice(0, 80),
      name: item.name.trim().slice(0, 60),
      tags,
      ...(warning > 0 ? { warningRadiusNm: warning } : {}),
      ...(threat > 0 ? { threatRadiusNm: threat } : {}),
    });
  }
  return out;
}

export function emptyOperatorState(defaults: ScopeSettings): OperatorState {
  return {
    restored: false,
    settings: { ...defaults },
    watchZonesByTheater: {},
    annotationsByTheater: {},
    trackRadiiByTheater: {},
    trackTagsByTheater: {},
    typeTags: {},
    profiles: [],
    watchedIds: [],
    groundVisibilityByServer: {},
  };
}

export function loadOperatorState(
  defaults: ScopeSettings,
  storage?: StorageLike | null
): OperatorState {
  const store = storage ?? safeLocalStorage();
  if (!store) return emptyOperatorState(defaults);
  try {
    const raw = store.getItem(OPERATOR_STATE_STORAGE_KEY);
    if (!raw) return emptyOperatorState(defaults);
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return emptyOperatorState(defaults);
    return {
      restored: true,
      settings: sanitizeSettings(parsed.settings, defaults),
      watchZonesByTheater: sanitizeZonesByTheater(parsed.watchZonesByTheater),
      annotationsByTheater: sanitizeAnnotationsByTheater(parsed.annotationsByTheater),
      trackRadiiByTheater: sanitizeRadiiByTheater(parsed.trackRadiiByTheater),
      trackTagsByTheater: sanitizeTagsByTheater(parsed.trackTagsByTheater),
      typeTags: sanitizeTypeTags(parsed.typeTags),
      profiles: sanitizeTagProfiles(parsed.profiles),
      groundVisibilityByServer: sanitizeGroundVisibility(parsed.groundVisibilityByServer),
      watchedIds: Array.isArray(parsed.watchedIds)
        ? parsed.watchedIds
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
            .slice(0, MAX_WATCHED_IDS)
        : [],
    };
  } catch {
    return emptyOperatorState(defaults);
  }
}

/**
 * Serialise for storage. Breach state is stripped so live breach churn does
 * not rewrite localStorage on every telemetry update; callers compare the
 * returned string with the last written one and skip unchanged writes.
 */
export function serializeOperatorState(state: OperatorState): string {
  const zones: Record<string, WatchZone[]> = {};
  for (const [theaterId, list] of Object.entries(state.watchZonesByTheater)) {
    zones[theaterId] = list.map((z) => ({ ...z, breachedIds: [] }));
  }
  return JSON.stringify({
    version: 1,
    settings: state.settings,
    watchZonesByTheater: zones,
    annotationsByTheater: state.annotationsByTheater,
    trackRadiiByTheater: state.trackRadiiByTheater,
    trackTagsByTheater: state.trackTagsByTheater,
    typeTags: state.typeTags,
    profiles: state.profiles.slice(0, MAX_PROFILES),
    watchedIds: state.watchedIds.slice(0, MAX_WATCHED_IDS),
    groundVisibilityByServer: state.groundVisibilityByServer,
  });
}

export function saveOperatorState(state: OperatorState, storage?: StorageLike | null): string {
  const serialized = serializeOperatorState(state);
  const store = storage ?? safeLocalStorage();
  try {
    store?.setItem(OPERATOR_STATE_STORAGE_KEY, serialized);
  } catch {
    // Quota / privacy-mode failures must not break the scope.
  }
  return serialized;
}

export function safeLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Merge the operator's watched set onto freshly received tracks. Track
 * objects are replaced wholesale by live/playback updates, so the watched
 * flag must live outside them; this is the single merge point.
 */
export function applyWatchedIds(tracks: RadarTrack[], watchedIds: ReadonlySet<string>): RadarTrack[] {
  return tracks.map((t) => {
    const watched = watchedIds.has(t.id);
    return t.watched === watched ? t : { ...t, watched };
  });
}

export function sanitizeGroundVisibility(raw: unknown): Record<string, GroundVisibilityMode> {
  if (!isRecord(raw)) return {};
  const out: Record<string, GroundVisibilityMode> = {};
  for (const [serverId, mode] of Object.entries(raw).slice(0, 100)) {
    if (mode === 'all' || mode === 'friendly' || mode === 'enemy' || mode === 'none') {
      out[serverId.slice(0, 80)] = mode;
    }
  }
  return out;
}

/** Clamp a stored/selected mode to a server's allowed modes (max allowed). */
export function clampGroundMode(
  mode: GroundVisibilityMode | undefined,
  allowed: readonly GroundVisibilityMode[] | undefined
): GroundVisibilityMode {
  const modes = allowed && allowed.length > 0 ? allowed : (['all', 'friendly', 'enemy', 'none'] as const);
  if (mode && modes.includes(mode)) return mode;
  // No stored choice, or stored 'all' on a restricted server: take the
  // most permissive allowed mode. A stored single-side choice that the
  // server no longer allows falls to 'none' rather than silently
  // flipping to the other side.
  if (!mode || mode === 'all') {
    for (const candidate of ['all', 'friendly', 'enemy', 'none'] as const) {
      if (modes.includes(candidate)) return candidate;
    }
  }
  return 'none';
}
