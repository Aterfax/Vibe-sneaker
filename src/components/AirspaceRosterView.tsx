import React, { useMemo, useRef, useState } from 'react';
import { ArrowUpDown, Download, Eye, LocateFixed } from 'lucide-react';
import { Coalition, RadarTrack, ScopeSettings, TagProfile, TrackDomain } from '../types/gci';
import {
  computeBullseye,
  formatAltitude,
  formatBearing,
  formatSpeed,
} from '../utils/geo';
import { formatCoordinates } from '../utils/coords';
import { buildCsv } from '../utils/csv';
import {
  commonTags,
  effectiveTags,
  matchesTagSearch,
  normalizeTypeKey,
  tagSearchQuery,
  typeTagsFor,
} from '../utils/profiles';
import { BulkTagBar } from './BulkTagBar';

interface AirspaceRosterViewProps {
  tracks: RadarTrack[];
  bullseye: { lat: number; lon: number };
  magneticVarDeg: number;
  settings: ScopeSettings;
  trackTags: Record<string, string[]>;
  typeTags: Record<string, string[]>;
  profiles: TagProfile[];
  selectedTrackIds: ReadonlySet<string>;
  selectedTrackId: string | null;
  onSelectTrack: (trackId: string | null, additive?: boolean) => void;
  onSelectTracks: (ids: string[], primaryId?: string) => void;
  onClearSelection: () => void;
  onBulkAddTag: (tag: string) => void;
  onBulkRemoveTag: (tag: string) => void;
  onApplyProfileToSelected: (profile: TagProfile) => void;
  onBulkAddTypeTag: (tag: string) => void;
  onWatchSelected: () => void;
  onUnwatchSelected: () => void;
  onFocusTrack: (trackId: string) => void;
  onToggleWatch: (trackId: string) => void;
}

type SortField = 'callsign' | 'coalition' | 'altitudeFt' | 'speedKt' | 'beRange';
type TagFilter = 'ALL' | 'TAGGED' | 'UNTAGGED';

const selectClass =
  'max-w-full px-2 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 focus:outline-none focus:border-cyan-500';

export const AirspaceRosterView: React.FC<AirspaceRosterViewProps> = ({
  tracks,
  bullseye,
  magneticVarDeg,
  settings,
  trackTags,
  typeTags,
  profiles,
  selectedTrackIds,
  selectedTrackId,
  onSelectTrack,
  onSelectTracks,
  onClearSelection,
  onBulkAddTag,
  onBulkRemoveTag,
  onApplyProfileToSelected,
  onBulkAddTypeTag,
  onWatchSelected,
  onUnwatchSelected,
  onFocusTrack,
  onToggleWatch,
}) => {
  const [sortField, setSortField] = useState<SortField>('coalition');
  const [sortAsc, setSortAsc] = useState(true);
  const [coalitionFilter, setCoalitionFilter] = useState<Coalition | 'ALL'>('ALL');
  const [search, setSearch] = useState('');
  const [domainFilter, setDomainFilter] = useState<TrackDomain | 'ALL'>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [tagFilter, setTagFilter] = useState<TagFilter>('ALL');
  const [watchedOnly, setWatchedOnly] = useState(false);
  // Anchor row (index into the filtered rows) for shift-click ranges.
  const anchorIndexRef = useRef<number | null>(null);

  const typeOptions = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const t of tracks) {
      const key = normalizeTypeKey(t.type);
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { label: t.type, count: 1 });
    }
    return [...counts.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [tracks]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const tagQuery = tagSearchQuery(search);
    const mapped = tracks
      .map((t) => ({
        track: t,
        ownTags: trackTags[t.id] ?? [],
        fromType: typeTagsFor(t.type, typeTags),
        tags: effectiveTags(trackTags[t.id] ?? [], t.type, typeTags),
      }))
      .filter(({ track: t, tags }) => {
        if (coalitionFilter !== 'ALL' && t.coalition !== coalitionFilter) return false;
        if (domainFilter !== 'ALL' && t.domain !== domainFilter) return false;
        if (typeFilter !== 'ALL' && normalizeTypeKey(t.type) !== typeFilter) return false;
        if (tagFilter === 'TAGGED' && tags.length === 0) return false;
        if (tagFilter === 'UNTAGGED' && tags.length > 0) return false;
        if (watchedOnly && !t.watched) return false;
        if (!q) return true;
        if (tagQuery) return matchesTagSearch(tags, tagQuery);
        return (
          t.callsign.toLowerCase().includes(q) ||
          t.type.toLowerCase().includes(q) ||
          (t.pilot?.toLowerCase().includes(q) ?? false)
        );
      })
      .map((row) => ({
        ...row,
        be: computeBullseye(
          bullseye.lat,
          bullseye.lon,
          row.track.lat,
          row.track.lon,
          settings.useMagnetic ? magneticVarDeg : 0
        ),
      }));

    mapped.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'callsign') cmp = a.track.callsign.localeCompare(b.track.callsign);
      else if (sortField === 'coalition') cmp = a.track.coalition.localeCompare(b.track.coalition);
      else if (sortField === 'altitudeFt') cmp = a.track.altitudeFt - b.track.altitudeFt;
      else if (sortField === 'speedKt') cmp = a.track.speedKt - b.track.speedKt;
      else if (sortField === 'beRange') cmp = a.be.rangeNm - b.be.rangeNm;
      return sortAsc ? cmp : -cmp;
    });

    return mapped;
  }, [
    tracks,
    trackTags,
    typeTags,
    coalitionFilter,
    domainFilter,
    typeFilter,
    tagFilter,
    watchedOnly,
    search,
    bullseye,
    magneticVarDeg,
    settings.useMagnetic,
    sortField,
    sortAsc,
  ]);

  const selectedTracks = useMemo(
    () => tracks.filter((t) => selectedTrackIds.has(t.id)),
    [tracks, selectedTrackIds]
  );
  const commonSelectedTags = useMemo(
    () =>
      commonTags(
        selectedTracks.map((t) => effectiveTags(trackTags[t.id] ?? [], t.type, typeTags))
      ),
    [selectedTracks, trackTags, typeTags]
  );
  const selectedTypeCount = useMemo(
    () => new Set(selectedTracks.map((t) => normalizeTypeKey(t.type))).size,
    [selectedTracks]
  );

  const allFilteredSelected =
    rows.length > 0 && rows.every(({ track }) => selectedTrackIds.has(track.id));
  const someFilteredSelected = rows.some(({ track }) => selectedTrackIds.has(track.id));

  const handleSort = (field: SortField) => {
    if (sortField === field) setSortAsc(!sortAsc);
    else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  /** Shift-click: add the whole anchor..index range to the selection. */
  const selectRange = (index: number) => {
    const anchor = anchorIndexRef.current ?? index;
    const [from, to] = anchor <= index ? [anchor, index] : [index, anchor];
    const rangeIds = rows.slice(from, to + 1).map(({ track }) => track.id);
    const merged = [...new Set([...selectedTrackIds, ...rangeIds])];
    onSelectTracks(merged, rows[index]?.track.id);
  };

  const handleCheckboxClick = (e: React.MouseEvent, index: number, trackId: string) => {
    e.stopPropagation();
    if (e.shiftKey && anchorIndexRef.current !== null) {
      selectRange(index);
    } else {
      onSelectTrack(trackId, true);
      anchorIndexRef.current = index;
    }
  };

  const handleRowClick = (e: React.MouseEvent, index: number, trackId: string) => {
    if ((e.target as HTMLElement).closest('button, input, select, a')) return;
    if (e.shiftKey && anchorIndexRef.current !== null) {
      selectRange(index);
      return;
    }
    onSelectTrack(trackId, e.ctrlKey || e.metaKey);
    anchorIndexRef.current = index;
  };

  const handleExportCsv = () => {
    const header = ['Callsign', 'Coalition', 'Domain', 'Role', 'Airframe', 'Tags', 'Alt_ft', 'Speed_kt', 'Heading_deg', 'Bullseye', 'Lat', 'Lon'];
    const csv = buildCsv(
      header,
      rows.map(({ track, be, tags }) => [
        track.callsign,
        track.coalition,
        track.domain,
        track.role,
        track.type,
        tags.join(';'),
        Math.round(track.altitudeFt),
        Math.round(track.speedKt),
        Math.round(track.headingDeg) % 360,
        be.formatted,
        Number(track.lat.toFixed(4)),
        Number(track.lon.toFixed(4)),
      ])
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `linesman-airspace-roster.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div data-tour="roster" className="flex-1 overflow-auto p-6 bg-slate-50 dark:bg-[#070B11]">
      <div className="w-full max-w-[1600px] mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Airspace Contact Roster
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Live tactical flight board. Tick boxes or Ctrl/Shift-click to
              multi-select, then bulk-tag below. Showing {rows.length} of{' '}
              {tracks.length} contacts.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center p-0.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              {(['ALL', 'BLUE', 'RED', 'NEUTRAL'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCoalitionFilter(c)}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                    coalitionFilter === c
                      ? 'bg-slate-900 text-white dark:bg-slate-700'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {c === 'ALL' ? 'All Contacts' : c === 'BLUE' ? 'BLUFOR (Blue)' : c === 'RED' ? 'REDFOR (Red)' : 'Neutral'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search callsign, type, pilot, @tag..."
            aria-label="Roster search"
            className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-cyan-500 w-64 max-w-full"
          />
          <select
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value as TrackDomain | 'ALL')}
            aria-label="Domain filter"
            className={selectClass}
          >
            <option value="ALL">All domains</option>
            <option value="AIR">Air</option>
            <option value="SEA">Sea</option>
            <option value="GROUND">Ground</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Type filter"
            className={selectClass}
          >
            <option value="ALL">All types</option>
            {typeOptions.map(({ key, label, count }) => (
              <option key={key} value={key}>
                {label} ({count})
              </option>
            ))}
          </select>
          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value as TagFilter)}
            aria-label="Tag filter"
            className={selectClass}
          >
            <option value="ALL">Tagged + untagged</option>
            <option value="TAGGED">Tagged only</option>
            <option value="UNTAGGED">Untagged only</option>
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={watchedOnly}
              onChange={(e) => setWatchedOnly(e.target.checked)}
              aria-label="Watched only"
              className="accent-amber-500"
            />
            Watched only
          </label>
        </div>

        {/* Bulk bar */}
        {selectedTrackIds.size >= 1 && (
          <div className="rounded-lg border border-cyan-200 dark:border-cyan-900 bg-cyan-50/70 dark:bg-cyan-950/25 px-3 py-2">
            <BulkTagBar
              selectedCount={selectedTracks.length}
              commonTags={commonSelectedTags}
              profiles={profiles}
              onAddTag={onBulkAddTag}
              onRemoveTag={onBulkRemoveTag}
              onApplyProfile={onApplyProfileToSelected}
              onClearSelection={onClearSelection}
              onAddTypeTag={onBulkAddTypeTag}
              typeCount={selectedTypeCount}
              onWatchSelected={onWatchSelected}
              onUnwatchSelected={onUnwatchSelected}
            />
          </div>
        )}

        <div data-testid="roster-table-scroll" className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] overflow-x-auto">
          <table className="w-full text-left border-collapse table-fixed">
            <colgroup>
              <col className="w-9" />
              <col style={{ width: '13%' }} />
              <col style={{ width: '11%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '7%' }} />
              <col style={{ width: '6%' }} />
              <col style={{ width: '8%' }} />
              <col style={{ width: '13%' }} />
              <col className="w-[7.5rem]" />
            </colgroup>
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50">
                <th className="py-2.5 px-3 w-8">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someFilteredSelected && !allFilteredSelected;
                    }}
                    onChange={() => {
                      if (allFilteredSelected) {
                        const filtered = new Set(rows.map(({ track }) => track.id));
                        const remaining = [...selectedTrackIds].filter(
                          (id) => !filtered.has(id)
                        );
                        onSelectTracks(remaining, remaining[remaining.length - 1]);
                      } else {
                        const merged = [
                          ...new Set([
                            ...selectedTrackIds,
                            ...rows.map(({ track }) => track.id),
                          ]),
                        ];
                        onSelectTracks(merged, rows[0]?.track.id);
                      }
                    }}
                    aria-label="Select all filtered"
                    className="accent-cyan-500"
                  />
                </th>
                <th className="py-2.5 px-3 overflow-hidden">
                  <button type="button" onClick={() => handleSort('callsign')} className="flex max-w-full items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Callsign</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2 overflow-hidden">
                  <button type="button" onClick={() => handleSort('coalition')} className="flex max-w-full items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span className="truncate">Coalition · Role</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2 overflow-hidden"><span className="block truncate" title="Airframe / Platform">Airframe / Platform</span></th>
                <th className="py-2.5 px-2 overflow-hidden"><span className="block truncate">Tags</span></th>
                <th className="py-2.5 px-2 text-right overflow-hidden">
                  <button type="button" onClick={() => handleSort('altitudeFt')} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Altitude</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-right overflow-hidden">
                  <button type="button" onClick={() => handleSort('speedKt')} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Speed</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-right overflow-hidden"><span className="block truncate">Heading</span></th>
                <th className="py-2.5 px-2 text-right overflow-hidden">
                  <button type="button" onClick={() => handleSort('beRange')} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Bullseye</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-2 overflow-hidden"><span className="block truncate">Coordinates</span></th>
                <th className="py-2.5 px-3 text-right overflow-hidden">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
              {rows.length === 0 && (
                <tr>
                  <td colSpan={11} className="py-6 px-4 text-center text-slate-500 dark:text-slate-400">
                    No contacts match the current filters.
                  </td>
                </tr>
              )}
              {rows.map(({ track, be, ownTags, fromType, tags }, index) => {
                const isSelected = selectedTrackIds.has(track.id);
                const isPrimary = track.id === selectedTrackId;
                return (
                <tr
                  key={track.id}
                  onClick={(e) => handleRowClick(e, index, track.id)}
                  className={`cursor-pointer transition-colors ${
                    isPrimary
                      ? 'bg-cyan-100/80 dark:bg-cyan-950/50'
                      : isSelected
                        ? 'bg-cyan-50/80 dark:bg-cyan-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                  }`}
                >
                  <td className="py-2.5 px-3">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onClick={(e) => handleCheckboxClick(e, index, track.id)}
                      onChange={() => undefined}
                      aria-label={`Select ${track.callsign}`}
                      className="accent-cyan-500"
                    />
                  </td>
                  <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 overflow-hidden">
                    <span className="block truncate" title={track.pilot ? `${track.callsign} (${track.pilot})` : track.callsign}>
                      {track.callsign}
                    </span>
                  </td>
                  <td className="py-2.5 px-2 overflow-hidden">
                    <span className="flex min-w-0 items-baseline">
                    <span
                      className={`shrink-0 font-medium ${
                        track.coalition === 'BLUE'
                          ? 'text-[#005BBB] dark:text-[#38BDF8]'
                          : track.coalition === 'RED'
                          ? 'text-[#C8102E] dark:text-[#FF4D4D]'
                          : 'text-[#15803D] dark:text-[#34D399]'
                      }`}
                    >
                      {track.coalition === 'BLUE'
                        ? 'BLUFOR'
                        : track.coalition === 'RED'
                        ? 'REDFOR'
                        : 'NEUTRAL'}
                    </span>
                    <span className="text-slate-400 mx-1.5 shrink-0">·</span>
                    <span className="truncate text-slate-600 dark:text-slate-400" title={track.role}>{track.role}</span>
                    </span>
                  </td>
                  <td className="py-2.5 px-2 text-slate-700 dark:text-slate-300 overflow-hidden"><span className="block truncate" title={track.type}>{track.type}</span></td>
                  <td className="py-2.5 px-2 overflow-hidden">
                    <div className="flex flex-wrap gap-1 min-w-0">
                      {tags.map((tag) => {
                        const typeDerived = !ownTags.includes(tag) && fromType.includes(tag);
                        return (
                          <span
                            key={tag}
                            title={
                              typeDerived
                                ? `Type tag: every ${track.type} carries @${tag}`
                                : `Tag on this track`
                            }
                            className={
                              typeDerived
                                ? 'max-w-full truncate px-1.5 py-0.5 rounded border border-dashed border-cyan-300 dark:border-cyan-700 text-[11px] font-mono text-cyan-700 dark:text-cyan-300'
                                : 'max-w-full truncate px-1.5 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950 border border-cyan-200 dark:border-cyan-800 text-[11px] font-mono text-cyan-700 dark:text-cyan-300'
                            }
                          >
                            @{tag}
                          </span>
                        );
                      })}
                    </div>
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap overflow-hidden text-ellipsis tabular-nums text-slate-800 dark:text-slate-200">
                    {track.domain === 'SEA'
                      ? 'SURF'
                      : track.domain === 'GROUND'
                      ? 'GND'
                      : formatAltitude(track.altitudeFt, settings.units)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap overflow-hidden text-ellipsis tabular-nums text-slate-800 dark:text-slate-200">
                    {formatSpeed(track.speedKt, settings.units)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap overflow-hidden text-ellipsis tabular-nums text-slate-700 dark:text-slate-300">
                    {formatBearing(
                      settings.useMagnetic ? track.headingDeg - magneticVarDeg : track.headingDeg
                    )}
                    °
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap overflow-hidden text-ellipsis tabular-nums text-cyan-700 dark:text-cyan-400">
                    {be.formatted}
                  </td>
                  <td className="py-2.5 px-2 font-mono tabular-nums text-slate-500 dark:text-slate-400 overflow-hidden">
                    <span className="block truncate" title={formatCoordinates(track.lat, track.lon, settings.coordinateFormat)}>
                      {formatCoordinates(track.lat, track.lon, settings.coordinateFormat)}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right overflow-hidden">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleWatch(track.id)}
                        className={`p-1 rounded border transition-colors ${
                          track.watched
                            ? 'border-amber-400/50 bg-amber-500/10 text-amber-500'
                            : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                        title="Toggle Watch"
                        aria-label={`Toggle watch ${track.callsign}`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onFocusTrack(track.id)}
                        className="flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium"
                      >
                        <LocateFixed className="w-3 h-3" />
                        <span>Scope</span>
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
