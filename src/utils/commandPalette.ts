import type { RadarTrack } from '../types/gci';

/**
 * Pure search/scoring helpers for the command palette. Kept free of React
 * and DOM so ranking, grouping and track-search behaviour can be unit
 * tested, and so per-keystroke work over ~1,100 tracks stays cheap:
 * callers precompute a lowercase index once per track update and each
 * keystroke is a linear scan of simple string scoring.
 */

export type PaletteGroup =
  | 'Tracks'
  | 'Actions'
  | 'Views'
  | 'Theatres'
  | 'Servers'
  | 'Operator profiles'
  | 'Layers & settings'
  | 'Keyboard shortcuts';

/** Display order of result groups when searching. */
export const PALETTE_GROUP_ORDER: PaletteGroup[] = [
  'Tracks',
  'Actions',
  'Views',
  'Theatres',
  'Servers',
  'Operator profiles',
  'Layers & settings',
  'Keyboard shortcuts',
];

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  title: string;
  subtitle?: string;
  /** Extra searchable text (aliases, tags, ids). Lowercase not required. */
  keywords?: string;
  /** Right-aligned hint, e.g. a keyboard shortcut or current state. */
  hint?: string;
}

export interface ScoredPaletteItem<T extends PaletteItem = PaletteItem> {
  item: T;
  score: number;
}

export interface PaletteGroupResults<T extends PaletteItem = PaletteItem> {
  group: PaletteGroup;
  items: T[];
  /** Best item score in the group (1 in browse mode). */
  maxScore: number;
}

function normalize(text: string): string {
  return text.toLowerCase().trim();
}

/**
 * Score a query against one text field. Returns 0 for no match.
 * Exact > prefix > word-prefix > substring > fuzzy subsequence, with
 * earlier/shorter matches preferred. Query and text are normalised by
 * the caller for hot paths; this function lowercases defensively.
 */
export function scoreText(query: string, text: string): number {
  const q = normalize(query);
  const t = normalize(text);
  if (!q) return 1;
  if (!t) return 0;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 800 - Math.min(100, t.length - q.length);
  const wordIndex = t.search(new RegExp(`(^|[\\s\\-_/·])${escapeRegExp(q)}`));
  if (wordIndex >= 0) return 650 - Math.min(100, wordIndex);
  const subIndex = t.indexOf(q);
  if (subIndex >= 0) return 500 - Math.min(150, subIndex * 2) - Math.min(50, t.length / 4);
  // Fuzzy subsequence: every query char in order, penalising gaps and
  // a late start so "vpr" finds "Viper" but ranks below substring hits.
  let ti = 0;
  let gaps = 0;
  let firstMatch = -1;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    if (ch === ' ') continue;
    let found = -1;
    for (let i = ti; i < t.length; i++) {
      if (t[i] === ch) {
        found = i;
        break;
      }
    }
    if (found < 0) return 0;
    if (firstMatch < 0) firstMatch = found;
    gaps += found - ti;
    ti = found + 1;
  }
  return Math.max(1, 300 - gaps * 4 - Math.max(0, firstMatch) * 2);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Score an item: title weighted highest, then keywords, then subtitle. */
export function scorePaletteItem(query: string, item: PaletteItem): number {
  const q = normalize(query);
  if (!q) return 1;
  const title = scoreText(q, item.title);
  const keywords = item.keywords ? scoreText(q, item.keywords) * 0.7 : 0;
  const subtitle = item.subtitle ? scoreText(q, item.subtitle) * 0.4 : 0;
  return Math.max(title, keywords, subtitle);
}

/**
 * Search non-track palette items and group the survivors in display
 * order, best score first within each group. Empty query returns every
 * item in its authored order (the palette's browse mode).
 */
export function searchPaletteItems<T extends PaletteItem>(
  items: readonly T[],
  query: string
): PaletteGroupResults<T>[] {
  const q = normalize(query);
  const byGroup = new Map<PaletteGroup, ScoredPaletteItem<T>[]>();
  items.forEach((item, index) => {
    const score = q ? scorePaletteItem(q, item) : 1;
    if (score <= 0) return;
    const list = byGroup.get(item.group) ?? [];
    // Authored order breaks score ties deterministically.
    list.push({ item, score: score - index / 100000 });
    byGroup.set(item.group, list);
  });
  const groups: PaletteGroupResults<T>[] = [];
  for (const group of PALETTE_GROUP_ORDER) {
    const list = byGroup.get(group);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => b.score - a.score);
    groups.push({ group, items: list.map((entry) => entry.item), maxScore: list[0].score });
  }
  return groups;
}

/** One precomputed track-search record; build once per track update. */
export interface TrackSearchEntry {
  track: RadarTrack;
  /** Lowercase callsign for prefix/exact scoring. */
  callsign: string;
  /** Lowercase searchable text: callsign, type, pilot, coalition, domain. */
  haystack: string;
  /** Lowercase effective tags (track + type tags), without the @ prefix. */
  tags: string[];
}

export function buildTrackSearchIndex(
  tracks: readonly RadarTrack[],
  tagsForTrack: (track: RadarTrack) => readonly string[]
): TrackSearchEntry[] {
  return tracks.map((track) => ({
    track,
    callsign: track.callsign.toLowerCase(),
    haystack: [track.callsign, track.type, track.pilot ?? '', track.coalition, track.domain]
      .join(' ')
      .toLowerCase(),
    tags: tagsForTrack(track).map((tag) => tag.toLowerCase()),
  }));
}

export interface TrackSearchResult {
  /** Capped, best-first matches. */
  entries: TrackSearchEntry[];
  /** Total matches before capping. */
  total: number;
  /** Score of the best match, for ordering against command results. */
  bestScore: number;
}

/**
 * Search the precomputed track index. A leading @ restricts matching to
 * tags (same convention as contacts/roster search). Empty query returns
 * watched tracks first, then the rest in feed order, still capped.
 */
export function searchTrackIndex(
  index: readonly TrackSearchEntry[],
  query: string,
  cap = 30
): TrackSearchResult {
  const q = normalize(query);
  if (!q) {
    const ordered = [...index].sort(
      (a, b) => Number(b.track.watched ?? false) - Number(a.track.watched ?? false)
    );
    return { entries: ordered.slice(0, cap), total: index.length, bestScore: 1 };
  }

  const tagQuery = q.startsWith('@') ? q.slice(1).trim() : null;
  const scored: { entry: TrackSearchEntry; score: number }[] = [];
  for (const entry of index) {
    let score = 0;
    if (tagQuery !== null) {
      if (!tagQuery) {
        score = entry.tags.length > 0 ? 100 : 0;
      } else {
        for (const tag of entry.tags) {
          score = Math.max(score, scoreText(tagQuery, tag));
        }
      }
    } else {
      score = Math.max(
        scoreText(q, entry.callsign),
        scoreText(q, entry.haystack) * 0.8,
        ...entry.tags.map((tag) => scoreText(q, tag) * 0.7)
      );
      // Watched/selected-interest tracks float slightly within a tier.
      if (score > 0 && entry.track.watched) score += 5;
    }
    if (score > 0) scored.push({ entry, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score || a.entry.track.callsign.localeCompare(b.entry.track.callsign)
  );
  return {
    entries: scored.slice(0, cap).map((s) => s.entry),
    total: scored.length,
    bestScore: scored[0]?.score ?? 0,
  };
}
