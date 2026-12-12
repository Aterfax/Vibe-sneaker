import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Crosshair,
  Globe2,
  Keyboard,
  Layers,
  LayoutGrid,
  Plane,
  Radio,
  Search,
  Server,
  Zap,
} from 'lucide-react';
import { EXPLORER_THEATERS, THEATERS } from '../data/theaters/index';
import type {
  OperatorProfile,
  RadarTrack,
  ScopeSettings,
  TargetServerProfile,
} from '../types/gci';
import {
  buildTrackSearchIndex,
  PaletteGroup,
  PaletteGroupResults,
  PaletteItem,
  searchPaletteItems,
  searchTrackIndex,
} from '../utils/commandPalette';
import { formatAltitude } from '../utils/geo';
import { MAP_LAYERS } from '../utils/mapLayers';
import { effectiveTags } from '../utils/profiles';
import type { ActiveWorkspaceView } from './HeaderBar';
import { useModalA11y } from './useModalA11y';

export interface CommandPaletteProps {
  open: boolean;
  /** Query to seed when opened (e.g. '?' for the shortcuts list). */
  initialQuery: string;
  onClose: () => void;
  tracks: RadarTrack[];
  trackTags: Record<string, string[]>;
  typeTags: Record<string, string[]>;
  servers: TargetServerProfile[];
  activeServerId: string;
  settings: ScopeSettings;
  activeView: ActiveWorkspaceView;
  onJumpToTrack: (trackId: string) => void;
  onOpenTheatreInExplorer: (theaterId: string) => void;
  onSelectView: (view: ActiveWorkspaceView) => void;
  onSelectServer: (serverId: string) => void;
  onUpdateSettings: (patch: Partial<ScopeSettings>) => void;
  onPictureCall: () => void;
  onToggleScratchPad: () => void;
  onOpenTour: () => void;
  onClearSelection: () => void;
  onCentreBullseye: () => void;
  onZoomFitTheatre: () => void;
  operatorProfiles: OperatorProfile[];
  activeOperatorProfileId: string | null;
  onLoadOperatorProfile: (profileId: string) => void;
  onSaveOperatorProfile: () => void;
}

interface PaletteCommand extends PaletteItem {
  run: () => void;
  /** Shortcut rows are reference material; Enter keeps the palette open. */
  keepOpen?: boolean;
}

const GROUP_ICONS: Record<PaletteGroup, React.ReactNode> = {
  Tracks: <Plane className="w-4 h-4" aria-hidden="true" />,
  Actions: <Zap className="w-4 h-4" aria-hidden="true" />,
  Views: <LayoutGrid className="w-4 h-4" aria-hidden="true" />,
  Theatres: <Globe2 className="w-4 h-4" aria-hidden="true" />,
  Servers: <Server className="w-4 h-4" aria-hidden="true" />,
  'Operator profiles': <Bookmark className="w-4 h-4" aria-hidden="true" />,
  'Layers & settings': <Layers className="w-4 h-4" aria-hidden="true" />,
  'Keyboard shortcuts': <Keyboard className="w-4 h-4" aria-hidden="true" />,
};

const COALITION_DOT: Record<RadarTrack['coalition'], string> = {
  BLUE: 'bg-sky-400',
  RED: 'bg-red-400',
  NEUTRAL: 'bg-emerald-400',
};

const TRACK_RESULT_CAP = 30;

export const CommandPalette: React.FC<CommandPaletteProps> = (props) => {
  const { open, initialQuery, onClose } = props;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useModalA11y<HTMLDivElement>(open, onClose);

  // Seed the query each time the palette opens ('?' for shortcuts).
  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setActiveIndex(0);
    }
  }, [open, initialQuery]);

  const {
    tracks,
    trackTags,
    typeTags,
    servers,
    activeServerId,
    settings,
    activeView,
    onJumpToTrack,
    onOpenTheatreInExplorer,
    onSelectView,
    onSelectServer,
    onUpdateSettings,
    onPictureCall,
    onToggleScratchPad,
    onOpenTour,
    onClearSelection,
    onCentreBullseye,
    onZoomFitTheatre,
    operatorProfiles,
    activeOperatorProfileId,
    onLoadOperatorProfile,
    onSaveOperatorProfile,
  } = props;

  // Precomputed lowercase index: rebuilt only when tracks/tags change,
  // so each keystroke is a cheap linear scan even at GAW scale.
  const trackIndex = useMemo(
    () =>
      buildTrackSearchIndex(tracks, (track) =>
        effectiveTags(trackTags[track.id] ?? [], track.type, typeTags)
      ),
    [tracks, trackTags, typeTags]
  );

  const commands = useMemo<PaletteCommand[]>(() => {
    const items: PaletteCommand[] = [];

    // Actions
    items.push(
      {
        id: 'action-picture',
        group: 'Actions',
        title: 'Picture call',
        subtitle: 'Grouped hostile picture and bogey-dope calls',
        keywords: 'picture call bogey dope brief radio',
        run: onPictureCall,
      },
      {
        id: 'action-scratch',
        group: 'Actions',
        title: 'Toggle scratch pad',
        keywords: 'scratch pad notes notepad frequencies',
        run: onToggleScratchPad,
      },
      {
        id: 'action-tour',
        group: 'Actions',
        title: 'Start interface tour',
        keywords: 'tour guide help walkthrough',
        run: onOpenTour,
      },
      {
        id: 'action-clear-selection',
        group: 'Actions',
        title: 'Clear selection',
        keywords: 'clear deselect selection escape',
        run: onClearSelection,
      },
      {
        id: 'action-centre-bullseye',
        group: 'Actions',
        title: 'Centre on bullseye',
        keywords: 'centre center bullseye home reset view',
        run: onCentreBullseye,
      },
      {
        id: 'action-zoom-fit',
        group: 'Actions',
        title: 'Zoom to fit theatre',
        keywords: 'zoom fit theatre theater whole map reset scale',
        run: onZoomFitTheatre,
      },
      {
        id: 'action-shortcuts',
        group: 'Actions',
        title: 'Keyboard shortcuts',
        subtitle: 'List every keyboard shortcut',
        keywords: '? shortcut help keys keyboard',
        hint: '?',
        keepOpen: true,
        run: () => setQuery('?'),
      }
    );

    // Views
    const views: { view: ActiveWorkspaceView; title: string; keywords: string }[] = [
      { view: 'SCOPE', title: 'Radar Scope', keywords: 'scope radar map view' },
      { view: 'ROSTER', title: 'Airspace Roster', keywords: 'roster contacts list board view' },
      { view: 'THREATS', title: 'Threat Matrix', keywords: 'threat matrix hostiles view' },
      { view: 'EXPLORER', title: 'Map Explorer', keywords: 'explorer map theatres airbases view' },
    ];
    for (const { view, title, keywords } of views) {
      items.push({
        id: `view-${view}`,
        group: 'Views',
        title: `Go to ${title}`,
        keywords,
        hint: activeView === view ? 'current' : undefined,
        run: () => onSelectView(view),
      });
    }

    // Theatres open in Map Explorer: the scope theatre is driven by the
    // feed, so browsing another theatre must not disturb the picture.
    // Includes the fused All-theatres explorer view.
    for (const theater of EXPLORER_THEATERS) {
      items.push({
        id: `theatre-${theater.id}`,
        group: 'Theatres',
        title: theater.name,
        subtitle: `Open in Map Explorer · ${theater.regionLabel} · ${theater.airbases.length} airbases`,
        keywords: `theatre theater map explorer ${theater.regionLabel}`,
        run: () => onOpenTheatreInExplorer(theater.id),
      });
    }

    // Servers / feeds
    for (const server of servers) {
      const theater = THEATERS.find((t) => t.id === server.theaterId);
      items.push({
        id: `server-${server.id}`,
        group: 'Servers',
        title: server.name,
        subtitle: [theater?.name, server.notes].filter(Boolean).join(' · '),
        keywords: `server feed connect switch ${server.kind === 'LOCAL_SIM' ? 'local simulation sim' : 'tacview live'}`,
        hint: server.id === activeServerId ? 'current' : undefined,
        run: () => onSelectServer(server.id),
      });
    }

    // Saved operator profiles: load one, or open the manager to save
    // the current setup as a new profile.
    items.push({
      id: 'operator-profile-save',
      group: 'Operator profiles',
      title: 'Save operator profile…',
      subtitle: 'Save the current console setup as a named profile',
      keywords: 'save operator profile setup snapshot bookmark',
      run: onSaveOperatorProfile,
    });
    for (const profile of operatorProfiles) {
      const server = servers.find((s) => s.id === profile.snapshot.serverId);
      items.push({
        id: `operator-profile-${profile.id}`,
        group: 'Operator profiles',
        title: `Load profile: ${profile.name}`,
        subtitle: server
          ? `Operator profile · ${server.name}`
          : 'Operator profile',
        keywords: `operator profile load ${profile.name}`,
        hint: profile.id === activeOperatorProfileId ? 'active' : undefined,
        run: () => onLoadOperatorProfile(profile.id),
      });
    }

    // Map layers (including 3D)
    for (const layer of MAP_LAYERS) {
      items.push({
        id: `layer-${layer.id}`,
        group: 'Layers & settings',
        title: `Map layer: ${layer.label}`,
        subtitle: layer.description,
        keywords: `map layer basemap ${layer.shortLabel} ${layer.id === 'maplibre-3d' ? '3d terrain maplibre' : ''}`,
        hint: settings.mapLayer === layer.id ? 'current' : undefined,
        run: () => onUpdateSettings({ mapLayer: layer.id }),
      });
    }

    // Overlay toggles
    const toggles: {
      key: 'showAirbases' | 'showRangeRings' | 'showTrails' | 'showTrackLabels' | 'showTrackIcons' | 'showBullseyeGrid' | 'showThreatRings' | 'showTerrain';
      title: string;
      keywords: string;
    }[] = [
      { key: 'showAirbases', title: 'Airbases & runway headings', keywords: 'airbases airfields runways toggle layer' },
      { key: 'showRangeRings', title: 'Concentric range rings', keywords: 'range rings bullseye toggle layer' },
      { key: 'showTrails', title: 'Track breadcrumb trails', keywords: 'trails breadcrumbs history toggle layer' },
      { key: 'showTrackLabels', title: 'Track labels', keywords: 'labels data blocks callsigns toggle layer' },
      { key: 'showTrackIcons', title: 'Track icons', keywords: 'icons symbols chevrons toggle layer' },
      { key: 'showBullseyeGrid', title: 'Bullseye grid', keywords: 'bullseye grid radials spokes toggle layer' },
      { key: 'showThreatRings', title: 'Threat rings', keywords: 'threat warning rings wez toggle layer' },
      { key: 'showTerrain', title: 'Terrain shading', keywords: 'terrain ridges shading toggle layer' },
    ];
    for (const toggle of toggles) {
      const on = settings[toggle.key];
      items.push({
        id: `toggle-${toggle.key}`,
        group: 'Layers & settings',
        title: `${on ? 'Hide' : 'Show'} ${toggle.title.toLowerCase()}`,
        keywords: toggle.keywords,
        hint: on ? 'on' : 'off',
        run: () => onUpdateSettings({ [toggle.key]: !on } as Partial<ScopeSettings>),
      });
    }

    // Theme, units, coordinate format
    const themes: { id: ScopeSettings['theme']; title: string }[] = [
      { id: 'dark-radar', title: 'Dark radar' },
      { id: 'night-amber', title: 'Night amber' },
      { id: 'daylight', title: 'Daylight' },
    ];
    for (const theme of themes) {
      items.push({
        id: `theme-${theme.id}`,
        group: 'Layers & settings',
        title: `Theme: ${theme.title}`,
        keywords: 'theme colour color appearance dark light amber',
        hint: settings.theme === theme.id ? 'current' : undefined,
        run: () => onUpdateSettings({ theme: theme.id }),
      });
    }
    items.push({
      id: 'units-toggle',
      group: 'Layers & settings',
      title: settings.units === 'IMPERIAL' ? 'Units: metric (km / m)' : 'Units: imperial (NM / ft)',
      keywords: 'units metric imperial nm ft km metres feet toggle',
      hint: settings.units === 'IMPERIAL' ? 'NM / FT' : 'KM / M',
      run: () =>
        onUpdateSettings({ units: settings.units === 'IMPERIAL' ? 'METRIC' : 'IMPERIAL' }),
    });
    for (const format of ['DDM', 'DMS', 'MGRS'] as const) {
      items.push({
        id: `coords-${format}`,
        group: 'Layers & settings',
        title: `Coordinate format: ${format}`,
        keywords: 'coordinates format ddm dms mgrs lat lon grid',
        hint: settings.coordinateFormat === format ? 'current' : undefined,
        run: () => onUpdateSettings({ coordinateFormat: format }),
      });
    }

    // Keyboard shortcut reference (also the '?' listing)
    const shortcuts: { keys: string; title: string }[] = [
      { keys: 'Ctrl/⌘ K', title: 'Open command palette' },
      { keys: '/', title: 'Open command palette (when not typing)' },
      { keys: '?', title: 'Keyboard shortcuts (this list)' },
      { keys: '↑ ↓ + Enter', title: 'Move and run in the palette' },
      { keys: 'Esc', title: 'Close palette / clear selection' },
      { keys: 'Arrow keys', title: 'Pan the scope (Shift for larger steps)' },
      { keys: '+ / −', title: 'Zoom the scope in / out' },
      { keys: '0', title: 'Recentres the scope on bullseye' },
      { keys: 'Ctrl/⌘/Shift-click', title: 'Add tracks to the multi-selection' },
    ];
    for (const shortcut of shortcuts) {
      items.push({
        id: `shortcut-${shortcut.keys}`,
        group: 'Keyboard shortcuts',
        title: shortcut.title,
        keywords: '? shortcut help keys keyboard',
        hint: shortcut.keys,
        keepOpen: true,
        run: () => {},
      });
    }

    return items;
  }, [
    servers,
    activeServerId,
    settings,
    activeView,
    onPictureCall,
    onToggleScratchPad,
    onOpenTour,
    onClearSelection,
    onCentreBullseye,
    onZoomFitTheatre,
    onSelectView,
    onOpenTheatreInExplorer,
    onSelectServer,
    onUpdateSettings,
    operatorProfiles,
    activeOperatorProfileId,
    onLoadOperatorProfile,
    onSaveOperatorProfile,
  ]);

  const trackResults = useMemo(
    () => searchTrackIndex(trackIndex, query, TRACK_RESULT_CAP),
    [trackIndex, query]
  );

  const groups = useMemo<PaletteGroupResults<PaletteCommand>[]>(() => {
    const commandGroups = searchPaletteItems(commands, query);
    const trackItems: PaletteCommand[] = trackResults.entries.map((entry) => {
      const t = entry.track;
      const tags = entry.tags.map((tag) => `@${tag}`).join(' ');
      return {
        id: `track-${t.id}`,
        group: 'Tracks',
        title: t.callsign,
        subtitle: [
          `${t.coalition} ${t.domain}`,
          t.type,
          t.domain === 'AIR' ? formatAltitude(t.altitudeFt, settings.units) : null,
          t.speedKt > 0 ? `${Math.round(t.speedKt)} kt` : null,
          tags || null,
        ]
          .filter(Boolean)
          .join(' · '),
        keywords: entry.haystack,
        hint: t.watched ? 'watched' : undefined,
        run: () => onJumpToTrack(t.id),
      };
    });
    if (trackItems.length === 0) return commandGroups;
    const trackGroup = {
      group: 'Tracks' as PaletteGroup,
      items: trackItems,
      maxScore: trackResults.bestScore,
    };
    if (!query.trim()) {
      // Browse mode: commands first, contacts after, so the palette
      // opens on actions/views rather than a wall of tracks.
      return [...commandGroups, trackGroup];
    }
    // Searching: tracks lead only when they match at least as well as
    // the best command — a fuzzy track hit (USS Normandy for "syria")
    // must not outrank an exact theatre/command match on Enter.
    const bestCommandScore = Math.max(0, ...commandGroups.map((g) => g.maxScore));
    return trackResults.bestScore >= bestCommandScore
      ? [trackGroup, ...commandGroups]
      : [...commandGroups, trackGroup];
  }, [commands, query, trackResults, settings.units, onJumpToTrack]);

  const flatItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  // Keep the active row valid as results change under the query.
  useEffect(() => {
    setActiveIndex((prev) => Math.min(prev, Math.max(0, flatItems.length - 1)));
  }, [flatItems.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-palette-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (!open) return null;

  const runItem = (item: PaletteCommand) => {
    if (item.keepOpen) {
      item.run();
      return;
    }
    onClose();
    item.run();
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault();
      setActiveIndex((i) => Math.min(flatItems.length - 1, i + 1));
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(flatItems.length - 1, i + 10));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 10));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = flatItems[activeIndex];
      if (item) runItem(item);
    }
    // Escape is handled by useModalA11y (capture phase, stops the
    // app-level Escape-clears-selection handler).
  };

  let flatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/60 px-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-[#0B1018]"
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 dark:border-slate-800">
          <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onInputKeyDown}
            placeholder="Jump to track, theatre, view, server, layer… (@tag, ? for shortcuts)"
            aria-label="Command palette search"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={
              flatItems[activeIndex] ? `palette-option-${flatItems[activeIndex].id}` : undefined
            }
            autoComplete="off"
            spellCheck={false}
            className="h-12 w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
          />
          <kbd className="shrink-0 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400">
            ESC
          </kbd>
        </div>

        <div
          ref={listRef}
          id="command-palette-listbox"
          role="listbox"
          aria-label="Commands"
          className="max-h-[55vh] overflow-y-auto py-2"
        >
          {flatItems.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
              No matches for “{query}”.
            </p>
          )}
          {groups.map((group) => (
            <div key={group.group} role="group" aria-label={group.group}>
              <p className="flex items-center gap-2 px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                {GROUP_ICONS[group.group]}
                {group.group}
                {group.group === 'Tracks' && trackResults.total > group.items.length && (
                  <span className="font-normal normal-case tracking-normal">
                    showing {group.items.length} of {trackResults.total}
                  </span>
                )}
              </p>
              {group.items.map((item) => {
                flatIndex += 1;
                const index = flatIndex;
                const isActive = index === activeIndex;
                const trackId = item.id.startsWith('track-') ? item.id.slice(6) : null;
                const track = trackId ? tracks.find((t) => t.id === trackId) : undefined;
                return (
                  <button
                    key={item.id}
                    type="button"
                    id={`palette-option-${item.id}`}
                    data-palette-index={index}
                    role="option"
                    aria-selected={isActive}
                    tabIndex={-1}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => runItem(item)}
                    className={`flex w-full items-center gap-3 px-4 py-2 text-left ${
                      isActive
                        ? 'bg-cyan-50 dark:bg-cyan-950/60'
                        : 'bg-transparent'
                    }`}
                  >
                    {track ? (
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${COALITION_DOT[track.coalition]}`}
                        aria-hidden="true"
                      />
                    ) : (
                      <span className="w-2 shrink-0" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                        {item.title}
                      </span>
                      {item.subtitle && (
                        <span className="block truncate text-xs text-slate-500 dark:text-slate-400">
                          {item.subtitle}
                        </span>
                      )}
                    </span>
                    {item.hint && (
                      <span className="shrink-0 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                        {item.hint}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="flex items-center gap-4 border-t border-slate-200 px-4 py-2 text-[11px] text-slate-400 dark:border-slate-800 dark:text-slate-500">
          <span className="flex items-center gap-1">
            <Crosshair className="h-3 w-3" aria-hidden="true" /> ↑↓ navigate
          </span>
          <span>↵ run</span>
          <span>esc close</span>
          <span className="ml-auto flex items-center gap-1">
            <Radio className="h-3 w-3" aria-hidden="true" />
            {tracks.length} tracks indexed
          </span>
        </div>
      </div>
    </div>
  );
};
