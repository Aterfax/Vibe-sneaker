import { TagProfile, TrackRadiusConfig } from '../types/gci';

/**
 * Entity tags and tag profiles (Sneaker parity): tagging a track lets
 * profiles apply default warning/threat radii by tag. Precedence is
 * manual per-track WR/TR > profile default > none, resolved per radius
 * so a manual warning radius does not suppress a profile threat radius.
 */
export const MAX_TAG_LENGTH = 32;

export function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '-').slice(0, MAX_TAG_LENGTH);
}

export function normalizeTags(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of raw) {
    const tag = normalizeTag(item);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/**
 * Profile radii for a tag set. Profiles are considered in list order;
 * for each radius the first matching profile that defines it wins.
 */
export function profileRadiiForTags(
  tags: readonly string[],
  profiles: readonly TagProfile[]
): TrackRadiusConfig {
  if (tags.length === 0) return {};
  const tagSet = new Set(tags.map(normalizeTag));
  const out: TrackRadiusConfig = {};
  for (const profile of profiles) {
    if (!profile.tags.some((t) => tagSet.has(normalizeTag(t)))) continue;
    if (out.warningRadiusNm === undefined && profile.warningRadiusNm) {
      out.warningRadiusNm = profile.warningRadiusNm;
    }
    if (out.threatRadiusNm === undefined && profile.threatRadiusNm) {
      out.threatRadiusNm = profile.threatRadiusNm;
    }
    if (out.warningRadiusNm !== undefined && out.threatRadiusNm !== undefined) break;
  }
  return out;
}

export function effectiveRadii(
  manual: TrackRadiusConfig | undefined,
  tags: readonly string[],
  profiles: readonly TagProfile[]
): TrackRadiusConfig {
  const fromProfile = profileRadiiForTags(tags, profiles);
  const warning = manual?.warningRadiusNm ?? fromProfile.warningRadiusNm;
  const threat = manual?.threatRadiusNm ?? fromProfile.threatRadiusNm;
  return {
    ...(warning ? { warningRadiusNm: warning } : {}),
    ...(threat ? { threatRadiusNm: threat } : {}),
  };
}

/** `@tag` search: returns the tag queried, or null for a normal search. */
export function tagSearchQuery(search: string): string | null {
  const q = search.trim().toLowerCase();
  if (!q.startsWith('@')) return null;
  const tag = normalizeTag(q.slice(1));
  return tag || null;
}

export function matchesTagSearch(tags: readonly string[], queryTag: string): boolean {
  return tags.some((t) => normalizeTag(t) === queryTag);
}

/**
 * Type tags: tagging a whole aircraft/vehicle type (e.g. every
 * F-16CM) rather than individual tracks. Keys are normalised type
 * names; the map is global (not per theatre) because a type means
 * the same thing on every map.
 */
export const MAX_TYPE_KEY_LENGTH = 80;
export const MAX_TAGS_PER_ENTRY = 20;

export function normalizeTypeKey(type: string): string {
  return type.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_TYPE_KEY_LENGTH);
}

export function typeTagsFor(
  type: string,
  typeTags: Readonly<Record<string, readonly string[]>>
): string[] {
  return [...(typeTags[normalizeTypeKey(type)] ?? [])];
}

/** Effective tags = per-track tags union type tags for the track's type. */
export function effectiveTags(
  trackTags: readonly string[],
  type: string,
  typeTags: Readonly<Record<string, readonly string[]>>
): string[] {
  return normalizeTags([...trackTags, ...typeTagsFor(type, typeTags)]);
}

/**
 * Bulk tag-map edits, shared by per-track tags (keyed by track id) and
 * type tags (keyed by normalised type). Pure: returns a new map,
 * dropping entries that end up empty.
 */
export function addTagsToTagMap(
  map: Readonly<Record<string, readonly string[]>>,
  keys: readonly string[],
  tags: readonly string[]
): Record<string, string[]> {
  const add = normalizeTags(tags);
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(map)) out[key] = [...value];
  if (add.length === 0) return out;
  for (const key of keys) {
    if (!key) continue;
    out[key] = normalizeTags([...(out[key] ?? []), ...add]).slice(0, MAX_TAGS_PER_ENTRY);
  }
  return out;
}

export function removeTagsFromTagMap(
  map: Readonly<Record<string, readonly string[]>>,
  keys: readonly string[],
  tags: readonly string[]
): Record<string, string[]> {
  const remove = new Set(normalizeTags(tags));
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(map)) out[key] = [...value];
  if (remove.size === 0) return out;
  for (const key of keys) {
    if (!out[key]) continue;
    const next = out[key].filter((t) => !remove.has(normalizeTag(t)));
    if (next.length === 0) delete out[key];
    else out[key] = next;
  }
  return out;
}

/** Tags present on every one of the given tag lists (bulk-remove chips). */
export function commonTags(tagLists: readonly (readonly string[])[]): string[] {
  if (tagLists.length === 0) return [];
  const [first, ...rest] = tagLists;
  return normalizeTags(first).filter((tag) =>
    rest.every((list) => list.some((t) => normalizeTag(t) === tag))
  );
}
