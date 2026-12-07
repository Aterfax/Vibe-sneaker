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
