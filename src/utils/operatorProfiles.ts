import type {
  OperatorProfile,
  OperatorProfileSnapshot,
  OperatorViewport,
  ScopeSettings,
} from '../types/gci';
import {
  safeLocalStorage,
  sanitizeAnnotationsByTheater,
  sanitizeGroundVisibility,
  sanitizeRadiiByTheater,
  sanitizeSettings,
  sanitizeTagProfiles,
  sanitizeTagsByTheater,
  sanitizeTypeTags,
  sanitizeZonesByTheater,
  StorageLike,
} from './operatorState';
import { clampScaleNm } from './scopePerf';

/**
 * Saved operator profiles: named snapshots of the whole console setup
 * (settings, feed, scope + explorer viewports, watch zones, annotations,
 * WR/TR rings, track/type tags, tag profiles and per-server ground
 * visibility), stored client-side only under their own localStorage key,
 * separate from the live operator state.
 *
 * Deliberately excluded from snapshots:
 * - the scratch pad — free-form notes that should not be cloned into
 *   profiles an operator might export/share, and
 * - watched-track ids — live track ids are meaningless in another
 *   session or feed.
 * Watch-zone breach state is derived live and stripped, as in operator
 * state persistence.
 *
 * Everything read back (storage or an imported file) is treated as
 * untrusted and sanitised with the operator-state sanitisers: unknown
 * fields are ignored, missing/invalid fields fall back to defaults, and
 * corrupt storage yields an empty store rather than a crash.
 */

// Separate from the operator-state key: profiles are named snapshots,
// the operator state is the single live setup.
export const OPERATOR_PROFILES_STORAGE_KEY = 'linesman_operator_profiles_v1';

export const MAX_OPERATOR_PROFILES = 30;
export const MAX_OPERATOR_PROFILE_NAME = 60;
/**
 * Total serialised-size guard for the stored profile set. Well under
 * typical localStorage quotas (~5 MB) so profiles cannot crowd out the
 * live operator state or scratch pad; saving beyond it fails with a
 * clear error instead of a silent quota drop.
 */
export const MAX_OPERATOR_PROFILES_SERIALIZED_BYTES = 1_500_000;
/** Import files larger than this are rejected before parsing. */
export const MAX_OPERATOR_PROFILE_IMPORT_BYTES = 2 * 1024 * 1024;

export const OPERATOR_PROFILES_EXPORT_KIND = 'linesman-operator-profiles';

const SERVER_ID_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_ID_LENGTH = 80;
const MAX_THEATER_ID_LENGTH = 80;

export interface OperatorProfilesStore {
  version: 1;
  profiles: OperatorProfile[];
  /** Profile most recently loaded/saved, if any. */
  activeProfileId: string | null;
  /** Profile auto-loaded once on startup (after the roster loads). */
  defaultProfileId: string | null;
}

/** Fallbacks for sanitising a snapshot with missing/invalid fields. */
export interface OperatorProfileSnapshotDefaults {
  settings: ScopeSettings;
  serverId: string | null;
  scopeViewport: OperatorViewport;
  explorer: {
    theaterId: string;
    viewport: OperatorViewport;
  };
}

export function emptyOperatorProfilesStore(): OperatorProfilesStore {
  return { version: 1, profiles: [], activeProfileId: null, defaultProfileId: null };
}

export function newOperatorProfileId(): string {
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
  return `op-${Date.now().toString(36)}-${random}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeServerId(raw: unknown): string | null {
  return typeof raw === 'string' && SERVER_ID_PATTERN.test(raw) ? raw : null;
}

function sanitizeViewport(raw: unknown, fallback: OperatorViewport): OperatorViewport {
  if (!isRecord(raw)) return { ...fallback };
  const clamp = (value: unknown, fb: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : fb;
  return {
    centerLat: clamp(raw.centerLat, fallback.centerLat, -90, 90),
    centerLon: clamp(raw.centerLon, fallback.centerLon, -180, 180),
    scaleNm:
      typeof raw.scaleNm === 'number' && Number.isFinite(raw.scaleNm)
        ? clampScaleNm(raw.scaleNm)
        : fallback.scaleNm,
  };
}

/**
 * Sanitise an untrusted snapshot (storage, import file, or live state
 * being saved). Always returns a complete, deep-copied snapshot;
 * unknown fields are ignored and missing/invalid ones default.
 */
export function sanitizeOperatorProfileSnapshot(
  raw: unknown,
  defaults: OperatorProfileSnapshotDefaults
): OperatorProfileSnapshot {
  const record = isRecord(raw) ? raw : {};
  const explorer = isRecord(record.explorer) ? record.explorer : {};
  return {
    settings: sanitizeSettings(record.settings, defaults.settings),
    // An unknown-but-well-formed server id is kept: the roster may gain
    // it later, and loading warns if it is still missing. A malformed
    // id falls back to the default.
    serverId:
      record.serverId === null
        ? null
        : (sanitizeServerId(record.serverId) ?? defaults.serverId),
    scopeViewport: sanitizeViewport(record.scopeViewport, defaults.scopeViewport),
    explorer: {
      theaterId:
        typeof explorer.theaterId === 'string' && explorer.theaterId.trim()
          ? explorer.theaterId.trim().slice(0, MAX_THEATER_ID_LENGTH)
          : defaults.explorer.theaterId,
      viewport: sanitizeViewport(explorer.viewport, defaults.explorer.viewport),
    },
    watchZonesByTheater: sanitizeZonesByTheater(record.watchZonesByTheater),
    annotationsByTheater: sanitizeAnnotationsByTheater(record.annotationsByTheater),
    trackRadiiByTheater: sanitizeRadiiByTheater(record.trackRadiiByTheater),
    trackTagsByTheater: sanitizeTagsByTheater(record.trackTagsByTheater),
    typeTags: sanitizeTypeTags(record.typeTags),
    tagProfiles: sanitizeTagProfiles(record.tagProfiles),
    groundVisibilityByServer: sanitizeGroundVisibility(record.groundVisibilityByServer),
  };
}

/**
 * Build a snapshot from the live console state. Goes through the same
 * sanitiser as storage/import, so the result is a deep copy with caps
 * applied and watch-zone breach state stripped; later edits to live
 * state cannot mutate a saved profile (and vice versa).
 */
export function createOperatorProfileSnapshot(
  input: OperatorProfileSnapshot
): OperatorProfileSnapshot {
  return sanitizeOperatorProfileSnapshot(input, {
    settings: input.settings,
    serverId: input.serverId,
    scopeViewport: input.scopeViewport,
    explorer: input.explorer,
  });
}

function sanitizeTimestamp(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function sanitizeOperatorProfileName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, MAX_OPERATOR_PROFILE_NAME) : '';
}

/**
 * Sanitise one untrusted profile. Returns null only for non-objects;
 * a missing id is regenerated and a missing name defaults, so a
 * hand-edited import does not silently lose entries.
 */
export function sanitizeOperatorProfile(
  raw: unknown,
  defaults: OperatorProfileSnapshotDefaults,
  now: number = Date.now(),
  idFactory: () => string = newOperatorProfileId
): OperatorProfile | null {
  if (!isRecord(raw)) return null;
  const createdAt = sanitizeTimestamp(raw.createdAt, now);
  return {
    id:
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, MAX_ID_LENGTH)
        : idFactory(),
    name: sanitizeOperatorProfileName(raw.name) || 'Operator profile',
    createdAt,
    updatedAt: sanitizeTimestamp(raw.updatedAt, createdAt),
    autoLoadForServerId: sanitizeServerId(raw.autoLoadForServerId),
    snapshot: sanitizeOperatorProfileSnapshot(raw.snapshot, defaults),
  };
}

function sanitizeProfileList(
  raw: unknown,
  defaults: OperatorProfileSnapshotDefaults,
  now: number,
  idFactory: () => string
): OperatorProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: OperatorProfile[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.slice(0, MAX_OPERATOR_PROFILES)) {
    const profile = sanitizeOperatorProfile(item, defaults, now, idFactory);
    if (!profile) continue;
    // Duplicate ids would make active/default references ambiguous.
    if (seenIds.has(profile.id)) profile.id = idFactory();
    seenIds.add(profile.id);
    out.push(profile);
  }
  return out;
}

export function sanitizeOperatorProfilesStore(
  raw: unknown,
  defaults: OperatorProfileSnapshotDefaults,
  now: number = Date.now(),
  idFactory: () => string = newOperatorProfileId
): OperatorProfilesStore {
  if (!isRecord(raw)) return emptyOperatorProfilesStore();
  const profiles = sanitizeProfileList(raw.profiles, defaults, now, idFactory);
  const known = (id: unknown): string | null =>
    typeof id === 'string' && profiles.some((p) => p.id === id) ? id : null;
  return {
    version: 1,
    profiles,
    activeProfileId: known(raw.activeProfileId),
    defaultProfileId: known(raw.defaultProfileId),
  };
}

/** Load the profile store; corrupt or missing storage yields an empty store. */
export function loadOperatorProfiles(
  defaults: OperatorProfileSnapshotDefaults,
  storage?: StorageLike | null
): OperatorProfilesStore {
  const store = storage ?? safeLocalStorage();
  if (!store) return emptyOperatorProfilesStore();
  try {
    const raw = store.getItem(OPERATOR_PROFILES_STORAGE_KEY);
    if (!raw) return emptyOperatorProfilesStore();
    return sanitizeOperatorProfilesStore(JSON.parse(raw) as unknown, defaults);
  } catch {
    return emptyOperatorProfilesStore();
  }
}

/** Serialise the store, stripping live breach state defensively. */
export function serializeOperatorProfilesStore(store: OperatorProfilesStore): string {
  return JSON.stringify({
    version: 1,
    profiles: store.profiles.slice(0, MAX_OPERATOR_PROFILES).map((profile) => ({
      ...profile,
      snapshot: stripBreachState(profile.snapshot),
    })),
    activeProfileId: store.activeProfileId,
    defaultProfileId: store.defaultProfileId,
  });
}

function stripBreachState(snapshot: OperatorProfileSnapshot): OperatorProfileSnapshot {
  const zones: OperatorProfileSnapshot['watchZonesByTheater'] = {};
  for (const [theaterId, list] of Object.entries(snapshot.watchZonesByTheater)) {
    zones[theaterId] = list.map((z) => ({ ...z, breachedIds: [] }));
  }
  return { ...snapshot, watchZonesByTheater: zones };
}

export function utf8ByteLength(text: string): number {
  return typeof TextEncoder !== 'undefined'
    ? new TextEncoder().encode(text).length
    : text.length;
}

export function operatorProfilesSizeError(serializedBytes: number): string {
  const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(2)} MB`;
  return (
    `Operator profiles are too large to save (${mb(serializedBytes)}; ` +
    `limit ${mb(MAX_OPERATOR_PROFILES_SERIALIZED_BYTES)}). ` +
    'Delete a profile, or reduce annotations and watch zones, then try again.'
  );
}

export type SaveOperatorProfilesResult = { ok: true } | { ok: false; error: string };

/**
 * Persist the store. Fails (without writing) when the serialised size
 * guard is exceeded or storage throws (quota/privacy mode), returning a
 * message the UI can show inline.
 */
export function saveOperatorProfiles(
  store: OperatorProfilesStore,
  storage?: StorageLike | null
): SaveOperatorProfilesResult {
  const serialized = serializeOperatorProfilesStore(store);
  const bytes = utf8ByteLength(serialized);
  if (bytes > MAX_OPERATOR_PROFILES_SERIALIZED_BYTES) {
    return { ok: false, error: operatorProfilesSizeError(bytes) };
  }
  const target = storage ?? safeLocalStorage();
  if (!target) {
    return { ok: false, error: 'Browser storage is unavailable; profiles cannot be saved.' };
  }
  try {
    target.setItem(OPERATOR_PROFILES_STORAGE_KEY, serialized);
  } catch {
    return {
      ok: false,
      error:
        'Browser storage rejected the operator profiles (quota or privacy mode). ' +
        'Delete a profile or free up site storage, then try again.',
    };
  }
  return { ok: true };
}

// --- Dirty detection -------------------------------------------------------

/**
 * Canonical form of a snapshot for equality checks: object keys sorted,
 * watch-zone breach state removed, floats rounded to 6dp (viewport pan
 * jitter must not read as an edit), and empty per-theatre containers
 * dropped where empty and absent mean the same thing. Watch-zone lists
 * are the exception: an explicitly empty list means "defaults deleted"
 * and stays distinct from an absent theatre.
 */
export function canonicalOperatorProfileSnapshot(snapshot: OperatorProfileSnapshot): string {
  const dropEmpty = <T>(record: Record<string, T>, isEmpty: (v: T) => boolean) =>
    Object.fromEntries(Object.entries(record).filter(([, v]) => !isEmpty(v)));
  const normalized: OperatorProfileSnapshot = {
    ...stripBreachState(snapshot),
    annotationsByTheater: dropEmpty(
      snapshot.annotationsByTheater,
      (list) => list.length === 0
    ),
    trackRadiiByTheater: dropEmpty(
      snapshot.trackRadiiByTheater,
      (byTrack) => Object.keys(byTrack).length === 0
    ),
    trackTagsByTheater: dropEmpty(
      snapshot.trackTagsByTheater,
      (byTrack) => Object.keys(byTrack).length === 0
    ),
  };
  return stableStringify(normalized);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number') {
      const rounded = Math.round(value * 1e6) / 1e6;
      return JSON.stringify(rounded === 0 ? 0 : rounded);
    }
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

/**
 * True when the live setup differs from the profile's snapshot. This is
 * computed by canonical comparison, never by change flags, so undoing
 * an edit (or breach churn) returns the profile to clean.
 */
export function isOperatorProfileDirty(
  profile: OperatorProfile,
  currentSnapshot: OperatorProfileSnapshot
): boolean {
  return (
    canonicalOperatorProfileSnapshot(profile.snapshot) !==
    canonicalOperatorProfileSnapshot(currentSnapshot)
  );
}

// --- Names and CRUD (pure; throw Error with a UI-ready message) ------------

/**
 * Make a name unique against existing names (case-insensitive) by
 * appending " 2", " 3", …, truncating the base to keep the 60-char cap.
 */
export function uniqueOperatorProfileName(
  base: string,
  existingNames: readonly string[]
): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const clean = sanitizeOperatorProfileName(base) || 'Operator profile';
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = `${clean.slice(0, MAX_OPERATOR_PROFILE_NAME - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function assertProfileCapacity(store: OperatorProfilesStore, adding: number): void {
  if (store.profiles.length + adding > MAX_OPERATOR_PROFILES) {
    throw new Error(
      `Operator profile limit reached (${MAX_OPERATOR_PROFILES}). ` +
        'Delete a profile before saving another.'
    );
  }
}

function findProfile(store: OperatorProfilesStore, id: string): OperatorProfile {
  const profile = store.profiles.find((p) => p.id === id);
  if (!profile) throw new Error('That operator profile no longer exists.');
  return profile;
}

function replaceProfile(
  store: OperatorProfilesStore,
  updated: OperatorProfile
): OperatorProfilesStore {
  return {
    ...store,
    profiles: store.profiles.map((p) => (p.id === updated.id ? updated : p)),
  };
}

export interface OperatorProfileMutation {
  store: OperatorProfilesStore;
  profile: OperatorProfile;
}

/** Save the current snapshot as a new profile and mark it active. */
export function createOperatorProfile(
  store: OperatorProfilesStore,
  name: string,
  snapshot: OperatorProfileSnapshot,
  now: number = Date.now(),
  idFactory: () => string = newOperatorProfileId
): OperatorProfileMutation {
  assertProfileCapacity(store, 1);
  const profile: OperatorProfile = {
    id: idFactory(),
    name: uniqueOperatorProfileName(
      name,
      store.profiles.map((p) => p.name)
    ),
    createdAt: now,
    updatedAt: now,
    autoLoadForServerId: null,
    snapshot: createOperatorProfileSnapshot(snapshot),
  };
  return {
    store: { ...store, profiles: [...store.profiles, profile], activeProfileId: profile.id },
    profile,
  };
}

/** Overwrite a profile's snapshot with the current setup; marks it active. */
export function updateOperatorProfileSnapshot(
  store: OperatorProfilesStore,
  id: string,
  snapshot: OperatorProfileSnapshot,
  now: number = Date.now()
): OperatorProfileMutation {
  const existing = findProfile(store, id);
  const profile: OperatorProfile = {
    ...existing,
    updatedAt: now,
    snapshot: createOperatorProfileSnapshot(snapshot),
  };
  return {
    store: { ...replaceProfile(store, profile), activeProfileId: profile.id },
    profile,
  };
}

export function renameOperatorProfile(
  store: OperatorProfilesStore,
  id: string,
  name: string,
  now: number = Date.now()
): OperatorProfileMutation {
  const existing = findProfile(store, id);
  const clean = sanitizeOperatorProfileName(name);
  if (!clean) throw new Error('Operator profile name must not be empty.');
  const profile: OperatorProfile = {
    ...existing,
    name: uniqueOperatorProfileName(
      clean,
      store.profiles.filter((p) => p.id !== id).map((p) => p.name)
    ),
    updatedAt: now,
  };
  return { store: replaceProfile(store, profile), profile };
}

/**
 * Duplicate a profile. The copy does not inherit the default flag or
 * the auto-load server association (two profiles auto-loading on one
 * server would be ambiguous).
 */
export function duplicateOperatorProfile(
  store: OperatorProfilesStore,
  id: string,
  now: number = Date.now(),
  idFactory: () => string = newOperatorProfileId
): OperatorProfileMutation {
  assertProfileCapacity(store, 1);
  const existing = findProfile(store, id);
  const profile: OperatorProfile = {
    id: idFactory(),
    name: uniqueOperatorProfileName(
      `${existing.name} copy`,
      store.profiles.map((p) => p.name)
    ),
    createdAt: now,
    updatedAt: now,
    autoLoadForServerId: null,
    snapshot: createOperatorProfileSnapshot(existing.snapshot),
  };
  return { store: { ...store, profiles: [...store.profiles, profile] }, profile };
}

export function deleteOperatorProfile(
  store: OperatorProfilesStore,
  id: string
): OperatorProfilesStore {
  findProfile(store, id);
  return {
    ...store,
    profiles: store.profiles.filter((p) => p.id !== id),
    activeProfileId: store.activeProfileId === id ? null : store.activeProfileId,
    defaultProfileId: store.defaultProfileId === id ? null : store.defaultProfileId,
  };
}

export function setDefaultOperatorProfile(
  store: OperatorProfilesStore,
  id: string | null
): OperatorProfilesStore {
  if (id !== null) findProfile(store, id);
  return { ...store, defaultProfileId: id };
}

/**
 * Set (or clear) a profile's opt-in auto-load server. At most one
 * profile auto-loads per server: assigning a server clears it from any
 * other profile.
 */
export function setOperatorProfileAutoLoadServer(
  store: OperatorProfilesStore,
  id: string,
  serverId: string | null
): OperatorProfilesStore {
  findProfile(store, id);
  const clean = serverId === null ? null : sanitizeServerId(serverId);
  if (serverId !== null && clean === null) {
    throw new Error(`"${serverId}" is not a valid server id.`);
  }
  return {
    ...store,
    profiles: store.profiles.map((p) => {
      if (p.id === id) return { ...p, autoLoadForServerId: clean };
      if (clean !== null && p.autoLoadForServerId === clean) {
        return { ...p, autoLoadForServerId: null };
      }
      return p;
    }),
  };
}

export function setActiveOperatorProfile(
  store: OperatorProfilesStore,
  id: string | null
): OperatorProfilesStore {
  if (id !== null) findProfile(store, id);
  return { ...store, activeProfileId: id };
}

// --- Export / import ---------------------------------------------------------

export interface OperatorProfilesExport {
  kind: typeof OPERATOR_PROFILES_EXPORT_KIND;
  version: 1;
  exportedAt: string;
  profiles: OperatorProfile[];
}

/** Serialise one or all profiles as a portable JSON export. */
export function exportOperatorProfiles(
  profiles: readonly OperatorProfile[],
  exportedAt: Date = new Date()
): string {
  const payload: OperatorProfilesExport = {
    kind: OPERATOR_PROFILES_EXPORT_KIND,
    version: 1,
    exportedAt: exportedAt.toISOString(),
    profiles: profiles.map((profile) => ({
      ...profile,
      snapshot: stripBreachState(profile.snapshot),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Parse an export file. Throws an Error with a UI-ready message for
 * oversized files, invalid JSON, a wrong kind/version, or no usable
 * profiles. Returned profiles are fully sanitised.
 */
export function parseOperatorProfilesImport(
  text: string,
  defaults: OperatorProfileSnapshotDefaults,
  now: number = Date.now(),
  idFactory: () => string = newOperatorProfileId
): OperatorProfile[] {
  if (utf8ByteLength(text) > MAX_OPERATOR_PROFILE_IMPORT_BYTES) {
    throw new Error(
      `Import file is too large (limit ${MAX_OPERATOR_PROFILE_IMPORT_BYTES / (1024 * 1024)} MiB).`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('Import file is not valid JSON.');
  }
  if (!isRecord(parsed) || parsed.kind !== OPERATOR_PROFILES_EXPORT_KIND) {
    throw new Error('Import file is not a Linesman operator profiles export.');
  }
  if (parsed.version !== 1) {
    throw new Error(`Unsupported operator profiles export version: ${String(parsed.version)}.`);
  }
  if (!Array.isArray(parsed.profiles) || parsed.profiles.length === 0) {
    throw new Error('Import file contains no operator profiles.');
  }
  if (parsed.profiles.length > MAX_OPERATOR_PROFILES) {
    throw new Error(
      `Import file contains ${parsed.profiles.length} profiles; the limit is ${MAX_OPERATOR_PROFILES}.`
    );
  }
  const profiles = sanitizeProfileList(parsed.profiles, defaults, now, idFactory);
  if (profiles.length === 0) {
    throw new Error('Import file contains no usable operator profiles.');
  }
  return profiles;
}

/**
 * Merge imported profiles into the store: every import gets a fresh id
 * and is renamed on a name clash, so merging never overwrites an
 * existing profile. Active/default selections are untouched.
 */
export function mergeImportedOperatorProfiles(
  store: OperatorProfilesStore,
  imported: readonly OperatorProfile[],
  idFactory: () => string = newOperatorProfileId
): OperatorProfilesStore {
  assertProfileCapacity(store, imported.length);
  const names = store.profiles.map((p) => p.name);
  const added = imported.map((profile) => {
    const name = uniqueOperatorProfileName(profile.name, names);
    names.push(name);
    return {
      ...profile,
      id: idFactory(),
      name,
      snapshot: createOperatorProfileSnapshot(profile.snapshot),
    };
  });
  // One auto-load profile per server: an imported association wins over
  // an existing one for the same server only if the existing profile
  // does not already claim it — first claim wins, imports yield.
  const claimed = new Set(
    store.profiles
      .map((p) => p.autoLoadForServerId)
      .filter((id): id is string => Boolean(id))
  );
  for (const profile of added) {
    if (profile.autoLoadForServerId) {
      if (claimed.has(profile.autoLoadForServerId)) {
        profile.autoLoadForServerId = null;
      } else {
        claimed.add(profile.autoLoadForServerId);
      }
    }
  }
  return { ...store, profiles: [...store.profiles, ...added] };
}

/**
 * Replace the whole store with imported profiles. Active/default
 * selections are cleared (the export format does not carry them);
 * profile ids from the file are kept, deduplicated at parse time.
 */
export function replaceWithImportedOperatorProfiles(
  imported: readonly OperatorProfile[]
): OperatorProfilesStore {
  if (imported.length > MAX_OPERATOR_PROFILES) {
    throw new Error(
      `Import contains ${imported.length} profiles; the limit is ${MAX_OPERATOR_PROFILES}.`
    );
  }
  return {
    version: 1,
    profiles: imported.map((profile) => ({
      ...profile,
      snapshot: createOperatorProfileSnapshot(profile.snapshot),
    })),
    activeProfileId: null,
    defaultProfileId: null,
  };
}
