import { SetStateAction, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AcmiImportModal } from './components/AcmiImportModal';
import { CommandPalette } from './components/CommandPalette';
import { AirspaceRosterView } from './components/AirspaceRosterView';
import { ActiveWorkspaceView, HeaderBar } from './components/HeaderBar';
import { GuidedTour, TourStepId } from './components/GuidedTour';
import { LeftControlPanel, LeftPanelTab } from './components/LeftControlPanel';
import { ExplorerViewport, MapExplorerView } from './components/MapExplorerView';
import { MissionRibbon } from './components/MissionRibbon';
import { PictureModal } from './components/PictureModal';
import { NewWatchZoneSpec, RadarCanvas, ScopeToolMode } from './components/RadarCanvas';
import { RightInspectorPanel } from './components/RightInspectorPanel';
import { ScratchPad } from './components/ScratchPad';
import { ServerManagerModal } from './components/ServerManagerModal';
import type { OperatorProfileActionResult } from './components/OperatorProfileManager';
import { ThreatMatrixView } from './components/ThreatMatrixView';

// MapLibre GL is ~800 KB; only load it when the 3D layer is selected.
const MapLibreScope = lazy(() => import('./components/MapLibreScope'));
import { THEATERS } from './data/theaters/index';
import {
  AcmiMission,
  Annotation,
  AnnotationKind,
  GeoPoint,
  BraaPin,
  HackTimer,
  RadarTrack,
  RelayPolicy,
  ScopeSettings,
  ServerConnectionState,
  TacticalEvent,
  TagProfile,
  TargetServerProfile,
  TheaterData,
  TrackProximityAlert,
  GroundVisibilityMode,
  OperatorProfile,
  OperatorViewport,
  TrackRadiusConfig,
  WatchZone,
  WatchZoneShape,
} from './types/gci';
import { StreamingAcmiSession } from './utils/acmiParser';
import { formatAcmiZulu, formatLocalTime, formatUtcZulu, nowUtcZulu } from './utils/clock';
import {
  applyWatchedIds,
  clampGroundMode,
  loadOperatorState,
  saveOperatorState,
  serializeOperatorState,
} from './utils/operatorState';
import {
  createOperatorProfile,
  createOperatorProfileSnapshot,
  deleteOperatorProfile,
  duplicateOperatorProfile,
  isOperatorProfileDirty,
  loadOperatorProfiles,
  mergeImportedOperatorProfiles,
  OperatorProfileSnapshotDefaults,
  OperatorProfilesStore,
  parseOperatorProfilesImport,
  renameOperatorProfile,
  replaceWithImportedOperatorProfiles,
  saveOperatorProfiles,
  setActiveOperatorProfile,
  setDefaultOperatorProfile,
  setOperatorProfileAutoLoadServer,
  updateOperatorProfileSnapshot,
} from './utils/operatorProfiles';
import { playGciChime } from './utils/audioAlerts';
import {
  addTagsToTagMap,
  commonTags,
  effectiveRadii,
  effectiveTags,
  normalizeTags,
  normalizeTypeKey,
  removeTagsFromTagMap,
} from './utils/profiles';
import { computeTrackAlerts, elapsedStepSec } from './utils/scopePerf';
import { evaluateWatchZones, formatSimZulu, stepSimulationTracks } from './utils/simEngine';
import {
  MAX_ANNOTATIONS_PER_THEATER,
  annotationCentroid,
  newAnnotationId,
  sanitizeAnnotations,
} from './utils/annotations';

// Legacy storage key retained across the Linesman rename so saved state survives.
const ACTIVE_SERVER_STORAGE_KEY = 'overlord_gci_active_server_v4';

// Initial placeholder list replaced on mount by GET /api/tacview/servers (config/servers.json)
const INITIAL_OPERATOR_SERVERS: TargetServerProfile[] = [
  {
    id: 'srv-hoggit-gaw',
    name: 'Hoggit · Georgia At War (GAW)',
    kind: 'TACVIEW_ACMI',
    theaterId: 'caucasus',
    notes: 'Tacview ACMI endpoint · Caucasus PvE',
  },
  {
    id: 'srv-local-sim',
    name: 'Local Simulation',
    kind: 'LOCAL_SIM',
    theaterId: 'caucasus',
    notes: 'Built-in client-side radar simulation',
  },
];

const DEFAULT_SETTINGS: ScopeSettings = {
  theme: 'dark-radar',
  mapLayer: 'esri-dark-gray',
  mapOpacity: 0.88,
  units: 'IMPERIAL',
  showBullseyeGrid: true,
  showRangeRings: true,
  showTerrain: true,
  showAirbases: true,
  showThreatRings: true,
  showTrails: true,
  showTrackIcons: true,
  showTrackLabels: true,
  trailLength: 25,
  dataBlockDensity: 'FULL',
  coordinateFormat: 'DDM',
  audioAlerts: false,
  useMagnetic: true,
};

const INITIAL_OPERATOR_STATE = loadOperatorState(DEFAULT_SETTINGS);

// Fallbacks for sanitising saved/imported operator profiles; only used
// when a stored snapshot is missing or has invalid fields.
const INITIAL_THEATER =
  THEATERS.find((t) => t.id === INITIAL_OPERATOR_SERVERS[0].theaterId) ?? THEATERS[0];
const OPERATOR_PROFILE_DEFAULTS: OperatorProfileSnapshotDefaults = {
  settings: DEFAULT_SETTINGS,
  serverId: null,
  scopeViewport: {
    centerLat: INITIAL_THEATER.centerLat,
    centerLon: INITIAL_THEATER.centerLon,
    scaleNm: INITIAL_THEATER.defaultScaleNmPerScreen,
  },
  explorer: {
    theaterId: INITIAL_THEATER.id,
    viewport: {
      centerLat: INITIAL_THEATER.centerLat,
      centerLon: INITIAL_THEATER.centerLon,
      scaleNm: INITIAL_THEATER.defaultScaleNmPerScreen,
    },
  },
};
const INITIAL_OPERATOR_PROFILES = loadOperatorProfiles(OPERATOR_PROFILE_DEFAULTS);

function initialZonesFor(theater: TheaterData): WatchZone[] {
  return theater.initialWatchZones.map((z) => ({ ...z, breachedIds: [] }));
}

function seededWatchedIds(): Set<string> {
  if (INITIAL_OPERATOR_STATE.restored) return new Set(INITIAL_OPERATOR_STATE.watchedIds);
  // First run: honour the theatres' built-in watched defaults.
  const ids = new Set<string>();
  for (const theater of THEATERS) {
    for (const track of theater.initialTracks) {
      if (track.watched) ids.add(track.id);
    }
  }
  return ids;
}

function loadInitialServerId(servers: TargetServerProfile[]): string {
  try {
    const saved = localStorage.getItem(ACTIVE_SERVER_STORAGE_KEY);
    // Honour the saved selection synchronously even if it is not in the
    // placeholder list; the authoritative roster validates it on load and
    // no connection is attempted until then. Previously a saved non-GAW
    // server briefly connected to GAW first.
    if (saved && /^[a-zA-Z0-9._-]{1,64}$/.test(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return servers[0]?.id ?? 'srv-hoggit-gaw';
}

// Legacy storage key retained across the Linesman rename so saved state survives.
const CLIENT_TAB_STORAGE_KEY = 'overlord_gci_tab_id';
let fallbackTabId: string | null = null;
function getClientTabId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_TAB_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) return existing;
    const next =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(CLIENT_TAB_STORAGE_KEY, next);
    return next;
  } catch {
    if (!fallbackTabId) {
      fallbackTabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return fallbackTabId;
  }
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveWorkspaceView>('SCOPE');
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [paletteInitialQuery, setPaletteInitialQuery] = useState<string>('');
  const [tourOpen, setTourOpen] = useState<boolean>(false);

  // Operator-defined preselected servers & read-only whitelist policy from server filesystem
  const [servers, setServers] = useState<TargetServerProfile[]>(INITIAL_OPERATOR_SERVERS);
  const [activeServerId, setActiveServerId] = useState<string>(() =>
    loadInitialServerId(INITIAL_OPERATOR_SERVERS)
  );
  const [relayPolicy, setRelayPolicy] = useState<RelayPolicy | null>(null);
  const [rosterLoaded, setRosterLoaded] = useState<boolean>(false);
  const activeServerIdRef = useRef(activeServerId);
  activeServerIdRef.current = activeServerId;
  const [connectionState, setConnectionState] = useState<ServerConnectionState>('LOCAL');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [reconnectNonce, setReconnectNonce] = useState<number>(0);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId) ?? servers[0] ?? INITIAL_OPERATOR_SERVERS[0],
    [servers, activeServerId]
  );

  const theater = useMemo(
    () => THEATERS.find((t) => t.id === activeServer.theaterId) ?? THEATERS[0],
    [activeServer.theaterId]
  );

  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(
    activeServer.kind === 'LOCAL_SIM' ? theater.initialTracks[2]?.id ?? null : null
  );
  // Multi-selection: the set of selected tracks plus the primary
  // (selectedTrackId, last clicked) which drives the inspector.
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(
    () =>
      new Set(
        activeServer.kind === 'LOCAL_SIM' && theater.initialTracks[2]
          ? [theater.initialTracks[2].id]
          : []
      )
  );

  const selectedTrackIdsRef = useRef(selectedTrackIds);
  selectedTrackIdsRef.current = selectedTrackIds;
  const selectedTrackIdRef = useRef(selectedTrackId);
  selectedTrackIdRef.current = selectedTrackId;

  const selectSingleTrack = useCallback((id: string | null) => {
    setSelectedTrackId(id);
    setSelectedTrackIds(id ? new Set([id]) : new Set());
  }, []);

  const clearSelection = useCallback(() => selectSingleTrack(null), [selectSingleTrack]);

  /**
   * Plain click replaces the selection; additive (Ctrl/Cmd/Shift)
   * toggles the track in/out. Toggling off the primary promotes the
   * most recently added remaining track.
   */
  const handleSelectTrack = useCallback(
    (id: string | null, additive = false) => {
      if (!id) {
        if (!additive) clearSelection();
        return;
      }
      if (!additive) {
        selectSingleTrack(id);
        return;
      }
      const next = new Set(selectedTrackIdsRef.current);
      if (next.has(id)) {
        next.delete(id);
        if (selectedTrackIdRef.current === id) {
          setSelectedTrackId([...next].pop() ?? null);
        }
      } else {
        next.add(id);
        setSelectedTrackId(id);
      }
      setSelectedTrackIds(next);
    },
    [clearSelection, selectSingleTrack]
  );

  /** Replace the selection with an explicit id list (select-filtered, range). */
  const handleSelectTracks = useCallback((ids: string[], primaryId?: string) => {
    setSelectedTrackIds(new Set(ids));
    setSelectedTrackId(primaryId ?? ids[ids.length - 1] ?? null);
  }, []);

  // Escape clears the selection (unless typing in a field). In the Map
  // Explorer, Escape clears only the airbase selection (handled there);
  // the operational selection must survive exploring.
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (activeViewRef.current === 'EXPLORER') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      clearSelection();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [clearSelection]);

  // Command palette shortcuts: Ctrl/Cmd+K toggles from anywhere
  // (including text fields); '/' and '?' open it only when not typing,
  // so canvas keys and form input are never hijacked. The tour owns the
  // keyboard while it is open.
  const paletteOpenRef = useRef(paletteOpen);
  paletteOpenRef.current = paletteOpen;
  const tourOpenRef = useRef(tourOpen);
  tourOpenRef.current = tourOpen;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (tourOpenRef.current) return;
        e.preventDefault();
        if (paletteOpenRef.current) {
          setPaletteOpen(false);
        } else {
          setPaletteInitialQuery('');
          setPaletteOpen(true);
        }
        return;
      }
      if (paletteOpenRef.current || tourOpenRef.current) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== '/' && e.key !== '?') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setPaletteInitialQuery(e.key === '?' ? '?' : '');
      setPaletteOpen(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Load authoritative preselected servers & filesystem whitelist policy from backend.
  // The live connection effect waits for rosterLoaded, so the placeholder
  // roster can never trigger a connection to the wrong server.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/tacview/servers')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data && Array.isArray(data.servers) && data.servers.length > 0) {
          const loadedServers = data.servers as TargetServerProfile[];
          setServers(loadedServers);
          const resolved =
            loadedServers.find((srv) => srv.id === activeServerIdRef.current) ??
            loadedServers[0];
          if (resolved.id !== activeServerIdRef.current) {
            // Saved selection is not in the roster: fall back and reset the
            // viewport/tracks to the resolved server's theatre.
            const resolvedTheater =
              THEATERS.find((t) => t.id === resolved.theaterId) ?? THEATERS[0];
            setActiveServerId(resolved.id);
            setCenterLat(resolvedTheater.centerLat);
            setCenterLon(resolvedTheater.centerLon);
            setScaleNm(resolvedTheater.defaultScaleNmPerScreen);
            setTracks(resolved.kind === 'LOCAL_SIM' ? resolvedTheater.initialTracks : []);
            selectSingleTrack(
              resolved.kind === 'LOCAL_SIM'
                ? resolvedTheater.initialTracks[2]?.id ?? null
                : null
            );
            setConnectionState(resolved.kind === 'LOCAL_SIM' ? 'LOCAL' : 'CONNECTING');
          }
        }
        if (
          data?.policy &&
          (data.policy.mode === 'strict' || data.policy.mode === 'open') &&
          typeof data.policy.allowPrivate === 'boolean'
        ) {
          setRelayPolicy(data.policy as RelayPolicy);
        }
      })
      .catch(() => {
        // Fallback to the placeholder roster if the endpoint is unreachable;
        // rosterLoaded still flips so local sim / retry remain usable.
      })
      .finally(() => {
        if (!cancelled) setRosterLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [selectSingleTrack]);

  useEffect(() => {
    if (!rosterLoaded) return;
    try {
      localStorage.setItem(ACTIVE_SERVER_STORAGE_KEY, activeServerId);
    } catch {
      // ignore
    }
  }, [activeServerId, rosterLoaded]);

  // Scope viewport state
  const [centerLat, setCenterLat] = useState<number>(theater.centerLat);
  const [centerLon, setCenterLon] = useState<number>(theater.centerLon);
  const [scaleNm, setScaleNm] = useState<number>(theater.defaultScaleNmPerScreen);

  // Map Explorer state: session-only, independent of the feed theatre and
  // viewport so exploring never disturbs the operational picture.
  const [explorerTheaterId, setExplorerTheaterId] = useState<string>(theater.id);
  const [explorerViewport, setExplorerViewport] = useState<ExplorerViewport>({
    centerLat: theater.centerLat,
    centerLon: theater.centerLon,
    scaleNm: theater.defaultScaleNmPerScreen,
  });
  const [explorerAirbaseId, setExplorerAirbaseId] = useState<string | null>(null);
  const handleExplorerTheaterChange = useCallback((theaterId: string) => {
    const next = THEATERS.find((th) => th.id === theaterId) ?? THEATERS[0];
    setExplorerTheaterId(next.id);
    setExplorerViewport({
      centerLat: next.centerLat,
      centerLon: next.centerLon,
      scaleNm: next.defaultScaleNmPerScreen,
    });
    setExplorerAirbaseId(null);
  }, []);

  // Simulation / Telemetry State
  const [tracks, setTracks] = useState<RadarTrack[]>(() =>
    activeServer.kind === 'LOCAL_SIM' ? theater.initialTracks : []
  );
  const [liveBullseye, setLiveBullseye] = useState<{ name: string; lat: number; lon: number } | null>(
    null
  );

  // Operator state, persisted per theatre so server switches and reloads do
  // not wipe watch zones, WR/TR rings, settings or watched tracks.
  const [zonesByTheater, setZonesByTheater] = useState(INITIAL_OPERATOR_STATE.watchZonesByTheater);
  const [annotationsByTheater, setAnnotationsByTheater] = useState(
    INITIAL_OPERATOR_STATE.annotationsByTheater
  );
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
  const [explorerToolMode, setExplorerToolMode] = useState<ScopeToolMode>('PAN');
  const [radiiByTheater, setRadiiByTheater] = useState(INITIAL_OPERATOR_STATE.trackRadiiByTheater);
  const [tagsByTheater, setTagsByTheater] = useState(INITIAL_OPERATOR_STATE.trackTagsByTheater);
  const [typeTags, setTypeTags] = useState<Record<string, string[]>>(
    INITIAL_OPERATOR_STATE.typeTags
  );
  const [profiles, setProfiles] = useState<TagProfile[]>(INITIAL_OPERATOR_STATE.profiles);
  const [groundVisibilityByServer, setGroundVisibilityByServer] = useState(
    INITIAL_OPERATOR_STATE.groundVisibilityByServer
  );
  const [watchedIds, setWatchedIds] = useState<Set<string>>(seededWatchedIds);

  // Saved operator profiles (named console-setup snapshots), persisted
  // separately from the live operator state. See utils/operatorProfiles.
  const [operatorProfilesStore, setOperatorProfilesStore] =
    useState<OperatorProfilesStore>(INITIAL_OPERATOR_PROFILES);
  const [operatorProfileNotice, setOperatorProfileNotice] = useState<string | null>(null);
  const [operatorProfileError, setOperatorProfileError] = useState<string | null>(null);
  // The live connection waits until the default profile (if any) has
  // been applied after the roster loads, so it never connects to the
  // previously saved server only to switch away immediately.
  const [defaultProfileResolved, setDefaultProfileResolved] = useState<boolean>(false);

  const watchZones = useMemo(
    () => zonesByTheater[theater.id] ?? initialZonesFor(theater),
    [zonesByTheater, theater]
  );
  const setWatchZones = useCallback(
    (action: SetStateAction<WatchZone[]>) => {
      setZonesByTheater((prev) => {
        const current = prev[theater.id] ?? initialZonesFor(theater);
        const next = typeof action === 'function' ? action(current) : action;
        return { ...prev, [theater.id]: next };
      });
    },
    [theater]
  );
  const annotations = useMemo(
    () => annotationsByTheater[theater.id] ?? [],
    [annotationsByTheater, theater.id]
  );
  const setAnnotationsFor = useCallback(
    (theaterId: string, action: SetStateAction<Annotation[]>) => {
      setAnnotationsByTheater((prev) => {
        const current = prev[theaterId] ?? [];
        const next = typeof action === 'function' ? action(current) : action;
        return { ...prev, [theaterId]: sanitizeAnnotations(next) };
      });
    },
    []
  );
  const annotationHandlersFor = useCallback(
    (theaterId: string) => ({
      onAddAnnotation: (kind: AnnotationKind, points: GeoPoint[], radiusNm?: number) => {
        const existing = annotationsByTheater[theaterId] ?? [];
        const count = existing.filter((a) => a.kind === kind).length + 1;
        const label =
          kind === 'MARKPOINT'
            ? `Markpoint ${count}`
            : kind === 'CIRCLE_ZONE'
            ? `Zone ${count}`
            : kind === 'POLYGON_ZONE'
            ? `Area ${count}`
            : `Route ${count}`;
        const ann: Annotation = {
          id: newAnnotationId(),
          kind,
          name: label,
          points,
          ...(kind === 'CIRCLE_ZONE' ? { radiusNm: radiusNm ?? 10 } : {}),
        };
        setAnnotationsFor(theaterId, (prev) =>
          prev.length >= MAX_ANNOTATIONS_PER_THEATER ? prev : [...prev, ann]
        );
        setSelectedAnnotationId(ann.id);
      },
      onUpdateAnnotation: (id: string, patch: Partial<Annotation>) =>
        setAnnotationsFor(theaterId, (prev) =>
          prev.map((a) => (a.id === id ? { ...a, ...patch, id: a.id, kind: a.kind } : a))
        ),
      onRenameAnnotation: (id: string, name: string) =>
        setAnnotationsFor(theaterId, (prev) =>
          prev.map((a) => (a.id === id ? { ...a, name: name.trim().slice(0, 60) || a.name } : a))
        ),
      onDeleteAnnotation: (id: string) => {
        setAnnotationsFor(theaterId, (prev) => prev.filter((a) => a.id !== id));
        setSelectedAnnotationId((prev) => (prev === id ? null : prev));
      },
      onImportAnnotations: (imported: Annotation[], mode: 'merge' | 'replace') => {
        setAnnotationsFor(theaterId, (prev) =>
          mode === 'replace' ? imported : [...prev, ...imported]
        );
        setSelectedAnnotationId(imported[0]?.id ?? null);
      },
    }),
    [annotationsByTheater, setAnnotationsFor]
  );
  const scopeAnnotationHandlers = annotationHandlersFor(theater.id);
  const trackRadii = useMemo(
    () => radiiByTheater[theater.id] ?? {},
    [radiiByTheater, theater.id]
  );
  const trackTags = useMemo(
    () => tagsByTheater[theater.id] ?? {},
    [tagsByTheater, theater.id]
  );
  const handleSetTrackTags = useCallback(
    (trackId: string, tags: string[]) => {
      const normalized = normalizeTags(tags).slice(0, 20);
      setTagsByTheater((prev) => {
        const current = { ...(prev[theater.id] ?? {}) };
        if (normalized.length === 0) delete current[trackId];
        else current[trackId] = normalized;
        return { ...prev, [theater.id]: current };
      });
    },
    [theater.id]
  );
  const setTrackRadii = useCallback(
    (action: SetStateAction<Record<string, TrackRadiusConfig>>) => {
      setRadiiByTheater((prev) => {
        const current = prev[theater.id] ?? {};
        const next = typeof action === 'function' ? action(current) : action;
        return { ...prev, [theater.id]: next };
      });
    },
    [theater.id]
  );
  const [braaPins, setBraaPins] = useState<BraaPin[]>(() =>
    activeServer.kind === 'LOCAL_SIM'
      ? [
          {
            id: 'initial-braa-1',
            fromTrackId: 'blue-viper1',
            fromLat: 42.32,
            fromLon: 41.72,
            fromLabel: 'Viper 1-1',
            toTrackId: 'red-flanker1',
            toLat: 43.02,
            toLon: 41.28,
            toLabel: 'Flanker 41',
          },
        ]
      : []
  );
  const [events, setEvents] = useState<TacticalEvent[]>(() => [
    {
      id: 'init-1',
      zuluTime: activeServer.kind === 'LOCAL_SIM' ? formatSimZulu(0) : nowUtcZulu(),
      severity: 'INFO',
      message: 'Linesman GCI initialized. Operator server roster active.',
    },
  ]);

  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [simSpeed, setSimSpeed] = useState<number>(1);
  const [simTimeSec, setSimTimeSec] = useState<number>(0);

  // ACMI playback state
  const [acmiMission, setAcmiMission] = useState<AcmiMission | null>(null);
  // Effective ground visibility: stored choice clamped to the active
  // server's server-enforced ceiling. ACMI imports are local files, so
  // all modes are available there (client-side filtering only).
  const groundMode: GroundVisibilityMode = clampGroundMode(
    groundVisibilityByServer[activeServerId],
    acmiMission ? undefined : activeServer.allowedGroundModes
  );
  const handleGroundModeChange = useCallback(
    (mode: GroundVisibilityMode) => {
      setGroundVisibilityByServer((prev) => ({ ...prev, [activeServerId]: mode }));
    },
    [activeServerId]
  );
  const [acmiTimeSec, setAcmiTimeSec] = useState<number>(0);

  // Hack Timers
  const [hackTimers, setHackTimers] = useState<HackTimer[]>([
    {
      id: 'ht-cap',
      label: 'CAP Vul',
      mode: 'COUNTDOWN',
      initialSec: 45 * 60,
      elapsedOrRemainingSec: 45 * 60,
      running: true,
    },
    {
      id: 'ht-tot',
      label: 'Strike TOT',
      mode: 'COUNTDOWN',
      initialSec: 12 * 60,
      elapsedOrRemainingSec: 12 * 60,
      running: false,
    },
  ]);

  const [settings, setSettings] = useState<ScopeSettings>(INITIAL_OPERATOR_STATE.settings);
  const [toolMode, setToolMode] = useState<ScopeToolMode>('PAN');
  const [watchBubbleShape, setWatchBubbleShape] = useState<WatchZoneShape>('CIRCLE');
  const [selectedWatchZoneId, setSelectedWatchZoneId] = useState<string | null>(null);
  const [pictureOpen, setPictureOpen] = useState<boolean>(false);
  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [scratchPadOpen, setScratchPadOpen] = useState<boolean>(false);
  const [serverManagerOpen, setServerManagerOpen] = useState<boolean>(false);
  const [mobilePanel, setMobilePanel] = useState<'left' | 'right' | null>(null);
  const [leftTab, setLeftTab] = useState<LeftPanelTab>('TRACKS');

  // Live console setup as a profile snapshot. Scratch pad notes and
  // watched-track ids are deliberately excluded (see operatorProfiles).
  const currentOperatorSnapshot = useMemo(
    () =>
      createOperatorProfileSnapshot({
        settings,
        serverId: activeServerId,
        scopeViewport: { centerLat, centerLon, scaleNm },
        explorer: { theaterId: explorerTheaterId, viewport: explorerViewport },
        watchZonesByTheater: zonesByTheater,
        annotationsByTheater,
        trackRadiiByTheater: radiiByTheater,
        trackTagsByTheater: tagsByTheater,
        typeTags,
        tagProfiles: profiles,
        groundVisibilityByServer,
      }),
    [
      settings,
      activeServerId,
      centerLat,
      centerLon,
      scaleNm,
      explorerTheaterId,
      explorerViewport,
      zonesByTheater,
      annotationsByTheater,
      radiiByTheater,
      tagsByTheater,
      typeTags,
      profiles,
      groundVisibilityByServer,
    ]
  );
  const activeOperatorProfile =
    operatorProfilesStore.profiles.find(
      (profile) => profile.id === operatorProfilesStore.activeProfileId
    ) ?? null;
  // Dirty is computed by canonical snapshot comparison, not change
  // flags: undoing an edit (or watch-zone breach churn) is clean again.
  const operatorProfileDirty = useMemo(
    () =>
      activeOperatorProfile
        ? isOperatorProfileDirty(activeOperatorProfile, currentOperatorSnapshot)
        : false,
    [activeOperatorProfile, currentOperatorSnapshot]
  );

  /** Persist a new profile store; returns an error message or null. */
  const commitOperatorProfiles = useCallback(
    (next: OperatorProfilesStore): string | null => {
      const result = saveOperatorProfiles(next);
      if (!result.ok) return result.error;
      setOperatorProfilesStore(next);
      return null;
    },
    []
  );

  const runOperatorProfileMutation = (
    mutate: () => { store: OperatorProfilesStore; notice: string }
  ): OperatorProfileActionResult => {
    try {
      const { store: next, notice } = mutate();
      const error = commitOperatorProfiles(next);
      if (error) return { error };
      setOperatorProfileNotice(null);
      setOperatorProfileError(null);
      return { notice };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Operator profile operation failed.',
      };
    }
  };

  const handleSaveOperatorProfile = (name: string): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const { store: next, profile } = createOperatorProfile(
        operatorProfilesStore,
        name,
        currentOperatorSnapshot
      );
      return { store: next, notice: `Saved operator profile "${profile.name}".` };
    });

  const handleUpdateOperatorProfile = (id: string): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const { store: next, profile } = updateOperatorProfileSnapshot(
        operatorProfilesStore,
        id,
        currentOperatorSnapshot
      );
      return { store: next, notice: `Updated operator profile "${profile.name}".` };
    });

  const handleRenameOperatorProfile = (
    id: string,
    name: string
  ): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const { store: next, profile } = renameOperatorProfile(operatorProfilesStore, id, name);
      return { store: next, notice: `Renamed operator profile to "${profile.name}".` };
    });

  const handleDuplicateOperatorProfile = (id: string): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const { store: next, profile } = duplicateOperatorProfile(operatorProfilesStore, id);
      return { store: next, notice: `Duplicated as "${profile.name}".` };
    });

  const handleDeleteOperatorProfile = (id: string): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const profile = operatorProfilesStore.profiles.find((p) => p.id === id);
      return {
        store: deleteOperatorProfile(operatorProfilesStore, id),
        notice: `Deleted operator profile "${profile?.name ?? id}".`,
      };
    });

  const handleSetDefaultOperatorProfile = (id: string | null): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const profile = operatorProfilesStore.profiles.find((p) => p.id === id);
      return {
        store: setDefaultOperatorProfile(operatorProfilesStore, id),
        notice: id
          ? `"${profile?.name ?? id}" will load automatically on startup.`
          : 'Default operator profile cleared.',
      };
    });

  const handleSetOperatorProfileAutoLoad = (
    id: string,
    serverId: string | null
  ): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const profile = operatorProfilesStore.profiles.find((p) => p.id === id);
      const displaced = serverId
        ? operatorProfilesStore.profiles.find(
            (p) => p.id !== id && p.autoLoadForServerId === serverId
          )
        : undefined;
      const server = servers.find((srv) => srv.id === serverId);
      return {
        store: setOperatorProfileAutoLoadServer(operatorProfilesStore, id, serverId),
        notice: serverId
          ? `"${profile?.name ?? id}" will auto-load when you switch to ${server?.name ?? serverId}.` +
            (displaced ? ` Auto-load removed from "${displaced.name}".` : '')
          : `Auto-load cleared for "${profile?.name ?? id}".`,
      };
    });

  const handleImportOperatorProfiles = (
    text: string,
    mode: 'merge' | 'replace'
  ): OperatorProfileActionResult =>
    runOperatorProfileMutation(() => {
      const imported = parseOperatorProfilesImport(text, OPERATOR_PROFILE_DEFAULTS);
      return {
        store:
          mode === 'merge'
            ? mergeImportedOperatorProfiles(operatorProfilesStore, imported)
            : replaceWithImportedOperatorProfiles(imported),
        notice:
          `Imported ${imported.length} operator profile${imported.length === 1 ? '' : 's'} ` +
          `(${mode === 'merge' ? 'merged with existing' : 'replaced existing'}).`,
      };
    });

  /** Open the Layers tab on the profile manager (header/palette entry). */
  const openOperatorProfiles = useCallback((focusSaveInput = false) => {
    setActiveView('SCOPE');
    setLeftTab('LAYERS');
    setMobilePanel(window.innerWidth < 768 ? 'left' : null);
    window.setTimeout(() => {
      document
        .querySelector('[data-tour="operator-profiles"]')
        ?.scrollIntoView({ block: 'start' });
      if (focusSaveInput) {
        document.getElementById('operator-profile-name-input')?.focus();
      }
    }, 60);
  }, []);
  // Interface state to restore when the tour ends, wherever it was opened.
  const tourReturnRef = useRef<{
    view: ActiveWorkspaceView;
    mobilePanel: 'left' | 'right' | null;
    leftTab: LeftPanelTab;
  } | null>(null);

  const handleOpenTour = useCallback(() => {
    tourReturnRef.current = { view: activeView, mobilePanel, leftTab };
    setPictureOpen(false);
    setImportOpen(false);
    setServerManagerOpen(false);
    setScratchPadOpen(false);
    setTourOpen(true);
  }, [activeView, mobilePanel, leftTab]);

  const handleCloseTour = useCallback(() => {
    setTourOpen(false);
    const restore = tourReturnRef.current;
    tourReturnRef.current = null;
    if (restore) {
      setActiveView(restore.view);
      setMobilePanel(restore.mobilePanel);
      setLeftTab(restore.leftTab);
    }
  }, []);

  // Bring the element each tour step describes into view: switch workspace
  // view or panel tab, and open the overlay drawer on small screens.
  const prepareTourStep = useCallback((stepId: TourStepId) => {
    switch (stepId) {
      case 'roster':
        setActiveView('ROSTER');
        setMobilePanel(null);
        break;
      case 'threats':
        setActiveView('THREATS');
        setMobilePanel(null);
        break;
      case 'explorer':
        setActiveView('EXPLORER');
        setMobilePanel(null);
        break;
      case 'contacts':
        setActiveView('SCOPE');
        setLeftTab('TRACKS');
        setMobilePanel(window.innerWidth < 768 ? 'left' : null);
        break;
      case 'layers':
      case 'ground-visibility':
        setActiveView('SCOPE');
        setLeftTab('LAYERS');
        setMobilePanel(window.innerWidth < 768 ? 'left' : null);
        break;
      case 'operator-profiles':
        setActiveView('SCOPE');
        setLeftTab('LAYERS');
        setMobilePanel(window.innerWidth < 768 ? 'left' : null);
        // The manager sits below the layer controls; scroll it into
        // view so the tour spotlight lands on it.
        window.setTimeout(() => {
          document
            .querySelector('[data-tour="operator-profiles"]')
            ?.scrollIntoView({ block: 'start' });
        }, 60);
        break;
      case 'inspector':
        setActiveView('SCOPE');
        setMobilePanel(window.innerWidth < 1024 ? 'right' : null);
        break;
      default:
        setActiveView('SCOPE');
        setLeftTab('TRACKS');
        setMobilePanel(null);
        break;
    }
  }, []);

  useEffect(() => {
    if (!mobilePanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobilePanel(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobilePanel]);

  // Sync Tailwind dark class with ScopeTheme
  useEffect(() => {
    const isLight = settings.theme === 'daylight';
    document.documentElement.classList.toggle('dark', !isLight);
  }, [settings.theme]);

  // Persist operator state; skip writes when only live breach churn changed.
  const lastSavedOperatorStateRef = useRef<string | null>(null);
  useEffect(() => {
    const state = {
      restored: true,
      settings,
      watchZonesByTheater: zonesByTheater,
      annotationsByTheater,
      trackRadiiByTheater: radiiByTheater,
      trackTagsByTheater: tagsByTheater,
      typeTags,
      profiles,
      watchedIds: [...watchedIds],
      groundVisibilityByServer,
    };
    const serialized = serializeOperatorState(state);
    if (serialized !== lastSavedOperatorStateRef.current) {
      lastSavedOperatorStateRef.current = serialized;
      saveOperatorState(state);
    }
  }, [settings, zonesByTheater, annotationsByTheater, radiiByTheater, tagsByTheater, typeTags, profiles, watchedIds, groundVisibilityByServer]);

  // Real wall clock, always ticking: drives the ZULU and LOCAL clocks in
  // every mode. The MISSION clock is separate (feed/sim/recording time).
  const [wallNow, setWallNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setWallNow(new Date()), 1000);
    return () => clearInterval(interval);
  }, []);

  // Mission clock from the live Tacview feed (reference time + frame
  // offset). Null until the first frame arrives or after disconnect.
  const [liveMissionClock, setLiveMissionClock] = useState<{
    referenceTimeIso: string;
    elapsedSec: number;
  } | null>(null);

  const currentEventZulu = useCallback((): string => {
    if (acmiMission) return formatAcmiZulu(acmiMission.referenceTimeIso, acmiTimeSec);
    if (activeServer.kind === 'LOCAL_SIM') return formatSimZulu(simTimeSec);
    return nowUtcZulu();
  }, [acmiMission, acmiTimeSec, activeServer.kind, simTimeSec]);

  /**
   * Switch feed, resetting tracks/selection to the target theatre.
   * The viewport resets to theatre defaults unless an explicit one is
   * given (operator profile load restores its saved viewport instead).
   * Internal: bypasses the operator-profile auto-load association, so
   * profile loading itself can never trigger another profile load.
   */
  const selectServerInternal = useCallback(
    (id: string, viewport?: OperatorViewport) => {
      const target = servers.find((s) => s.id === id);
      if (!target) return;
      const targetTheater = THEATERS.find((t) => t.id === target.theaterId) ?? THEATERS[0];

      setAcmiMission(null);
      setLiveBullseye(null);
      setLiveMissionClock(null);
      setActiveServerId(id);
      setCenterLat(viewport?.centerLat ?? targetTheater.centerLat);
      setCenterLon(viewport?.centerLon ?? targetTheater.centerLon);
      setScaleNm(viewport?.scaleNm ?? targetTheater.defaultScaleNmPerScreen);
      // Watch zones and WR/TR rings are kept per theatre, not reset.
      setSelectedWatchZoneId(null);
      setBraaPins([]);
      setSimTimeSec(0);

      if (target.kind === 'LOCAL_SIM') {
        setTracks(targetTheater.initialTracks);
        selectSingleTrack(
          targetTheater.initialTracks[2]?.id ?? targetTheater.initialTracks[0]?.id ?? null
        );
        setConnectionState('LOCAL');
        setConnectionError(null);
        setEvents((prev) => [
          {
            id: `srv-local-${Date.now()}`,
            zuluTime: formatSimZulu(0),
            severity: 'INFO',
            message: `Switched to "${target.name}" (${targetTheater.regionLabel}).`,
          },
          ...prev.slice(0, 29),
        ]);
      } else {
        setTracks([]);
        selectSingleTrack(null);
        setConnectionState('CONNECTING');
        setConnectionError(null);
        setReconnectNonce((n) => n + 1);
      }
    },
    [servers, selectSingleTrack]
  );

  /**
   * Load a saved operator profile: replace settings, zones, annotations,
   * rings, tags, tag profiles and ground visibility, restore scope and
   * explorer viewports, and switch feed if the snapshot's server is
   * still in the roster (re-applying the saved viewport after the
   * switch, which would otherwise reset it). A missing server warns and
   * keeps the current feed. Returns false when the operator cancels the
   * dirty-confirm.
   */
  const applyOperatorProfile = useCallback(
    (
      profile: OperatorProfile,
      options?: { confirmDirty?: boolean; keepServerId?: string }
    ): boolean => {
      if (
        options?.confirmDirty !== false &&
        activeOperatorProfile &&
        operatorProfileDirty &&
        !window.confirm(
          `Unsaved changes to operator profile "${activeOperatorProfile.name}" will be discarded. Load "${profile.name}"?`
        )
      ) {
        return false;
      }
      const snapshot = profile.snapshot;
      setSettings(snapshot.settings);
      setZonesByTheater(snapshot.watchZonesByTheater);
      setAnnotationsByTheater(snapshot.annotationsByTheater);
      setRadiiByTheater(snapshot.trackRadiiByTheater);
      setTagsByTheater(snapshot.trackTagsByTheater);
      setTypeTags(snapshot.typeTags);
      setProfiles(snapshot.tagProfiles);
      setGroundVisibilityByServer(snapshot.groundVisibilityByServer);
      setSelectedAnnotationId(null);
      setSelectedWatchZoneId(null);
      setExplorerTheaterId(snapshot.explorer.theaterId);
      setExplorerViewport(snapshot.explorer.viewport);
      setExplorerAirbaseId(null);

      let missingServerWarning: string | null = null;
      if (options?.keepServerId) {
        // Auto-load on manual server switch: stay on the server the
        // operator just chose, even if the snapshot was saved on a
        // different feed (the profile then reads as dirty until updated).
        selectServerInternal(options.keepServerId, snapshot.scopeViewport);
      } else if (snapshot.serverId && servers.some((srv) => srv.id === snapshot.serverId)) {
        if (snapshot.serverId !== activeServerId || acmiMission) {
          selectServerInternal(snapshot.serverId, snapshot.scopeViewport);
        } else {
          setCenterLat(snapshot.scopeViewport.centerLat);
          setCenterLon(snapshot.scopeViewport.centerLon);
          setScaleNm(snapshot.scopeViewport.scaleNm);
        }
      } else {
        setCenterLat(snapshot.scopeViewport.centerLat);
        setCenterLon(snapshot.scopeViewport.centerLon);
        setScaleNm(snapshot.scopeViewport.scaleNm);
        if (snapshot.serverId) {
          missingServerWarning =
            `Operator profile "${profile.name}" refers to server "${snapshot.serverId}", ` +
            'which is not in the roster; keeping the current feed.';
        }
      }

      const commitError = commitOperatorProfiles(
        setActiveOperatorProfile(operatorProfilesStore, profile.id)
      );
      setOperatorProfileError(commitError);
      setOperatorProfileNotice(missingServerWarning);
      setEvents((prev) =>
        [
          ...(missingServerWarning
            ? [
                {
                  id: `op-profile-warn-${Date.now()}`,
                  zuluTime: nowUtcZulu(),
                  severity: 'WARN' as const,
                  message: missingServerWarning,
                },
              ]
            : []),
          {
            id: `op-profile-load-${Date.now()}`,
            zuluTime: nowUtcZulu(),
            severity: 'INFO' as const,
            message: `Loaded operator profile "${profile.name}".`,
          },
          ...prev,
        ].slice(0, 40)
      );
      return true;
    },
    [
      activeOperatorProfile,
      operatorProfileDirty,
      servers,
      activeServerId,
      acmiMission,
      selectServerInternal,
      commitOperatorProfiles,
      operatorProfilesStore,
    ]
  );

  const loadOperatorProfileById = useCallback(
    (id: string): boolean => {
      const profile = operatorProfilesStore.profiles.find((p) => p.id === id);
      return profile ? applyOperatorProfile(profile) : false;
    },
    [operatorProfilesStore.profiles, applyOperatorProfile]
  );

  // Handle Preselected Server Selection. A profile with an opt-in
  // auto-load association for the target server loads instead of a
  // plain switch; cancelling its dirty-confirm falls through to the
  // plain switch. Profile loading uses selectServerInternal, so this
  // can never loop.
  const handleSelectServer = useCallback(
    (id: string) => {
      const associated = operatorProfilesStore.profiles.find(
        (profile) => profile.autoLoadForServerId === id
      );
      if (associated && applyOperatorProfile(associated, { keepServerId: id })) {
        return;
      }
      selectServerInternal(id);
    },
    [operatorProfilesStore.profiles, applyOperatorProfile, selectServerInternal]
  );

  // Auto-load the default profile once, after the authoritative roster
  // arrives so its server switch resolves against the real roster.
  const defaultOperatorProfileLoadedRef = useRef(false);
  useEffect(() => {
    if (!rosterLoaded || defaultOperatorProfileLoadedRef.current) return;
    defaultOperatorProfileLoadedRef.current = true;
    const defaultProfile = operatorProfilesStore.profiles.find(
      (profile) => profile.id === operatorProfilesStore.defaultProfileId
    );
    if (defaultProfile) {
      applyOperatorProfile(defaultProfile, { confirmDirty: false });
    }
    setDefaultProfileResolved(true);
  }, [rosterLoaded, operatorProfilesStore, applyOperatorProfile]);

  // Connect to Preselected Tacview ACMI Server via serverId-only Relay
  useEffect(() => {
    if (acmiMission) return;
    if (!rosterLoaded || !defaultProfileResolved) return;
    if (activeServer.kind === 'LOCAL_SIM') {
      setConnectionState('LOCAL');
      setConnectionError(null);
      return;
    }

    let cancelled = false;
    let hasCenteredLiveStream = false;
    const controller = new AbortController();
    const session = new StreamingAcmiSession();

    // Coalesce telemetry bursts: at most ~10 React updates/sec, always
    // applying the latest track state (trailing flush, never dropped).
    let pendingTracks: RadarTrack[] | null = null;
    let lastAppliedMs = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const LIVE_UPDATE_INTERVAL_MS = 100;

    const applyLiveSessionUpdate = (updatedTracks: RadarTrack[]) => {
      setTracks(updatedTracks);
      setLiveMissionClock(session.getMissionClock());
      const { nextWatchZones, newEvents } = evaluateWatchZones(
        updatedTracks,
        watchZonesRef.current,
        nowUtcZulu(),
        `live-${Date.now()}`
      );
      setWatchZones(nextWatchZones);
      if (newEvents.length > 0) {
        setEvents((prevEv) => [...newEvents, ...prevEv].slice(0, 40));
        if (audioAlertsRef.current) playGciChime('CRITICAL');
      }
      const be = session.getBullseye();
      if (be) {
        setLiveBullseye({ name: 'BULLSEYE', lat: be.lat, lon: be.lon });
      }
      if (!hasCenteredLiveStream && (be || updatedTracks.length > 0)) {
        hasCenteredLiveStream = true;
        if (be) {
          setCenterLat(be.lat);
          setCenterLon(be.lon);
        } else {
          const air = updatedTracks.filter((t) => t.domain === 'AIR');
          const sample = air.length > 0 ? air : updatedTracks;
          const avgLat = sample.reduce((acc, t) => acc + t.lat, 0) / sample.length;
          const avgLon = sample.reduce((acc, t) => acc + t.lon, 0) / sample.length;
          if (Number.isFinite(avgLat) && Number.isFinite(avgLon)) {
            setCenterLat(avgLat);
            setCenterLon(avgLon);
          }
        }
      }
    };

    setConnectionState('CONNECTING');
    setConnectionError(null);

    (async () => {
      try {
        const res = await fetch('/api/tacview/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serverId: activeServer.id,
            clientId: getClientTabId(),
            groundUnits: groundMode,
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const body = await res.json();
            if (body?.error) errMsg = body.error;
          } catch {
            // ignore JSON parse error
          }
          throw new Error(errMsg);
        }

        if (!res.body) {
          throw new Error('Server did not return a readable telemetry stream.');
        }

        setConnectionState('CONNECTED');
        setConnectionError(null);
        setEvents((prev) => [
          {
            id: `tacview-relay-${Date.now()}`,
            zuluTime: nowUtcZulu(),
            severity: 'INFO',
            message: `Connected to "${activeServer.name}" Tacview ACMI stream.`,
          },
          ...prev.slice(0, 29),
        ]);

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let sseBuffer = '';
        const MAX_SSE_BUFFER_CHARS = 2_000_000;

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
          if (sseBuffer.length > MAX_SSE_BUFFER_CHARS) {
            throw new Error('Telemetry stream sent an oversized frame; disconnecting.');
          }

          const frames = sseBuffer.split('\n\n');
          sseBuffer = frames.pop() ?? '';

          for (const frame of frames) {
            const lines = frame.split('\n');
            let eventType = 'message';
            let dataLine = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventType = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (!dataLine) continue;
            let payload: { chunk?: unknown; error?: unknown };
            try {
              payload = JSON.parse(dataLine) as { chunk?: unknown; error?: unknown };
            } catch {
              continue; // Ignore a malformed SSE frame; the stream itself is still usable.
            }
            if (eventType === 'error' && typeof payload.error === 'string') {
              throw new Error(payload.error);
            }
            if (typeof payload.chunk === 'string' && payload.chunk) {
              // Parser errors (e.g. oversized lines) propagate and end the
              // stream rather than being swallowed frame after frame.
              const updatedTracks = session.feedChunk(payload.chunk);
              if (updatedTracks) {
                pendingTracks = updatedTracks;
                const nowMs = performance.now();
                const sinceLast = nowMs - lastAppliedMs;
                if (sinceLast >= LIVE_UPDATE_INTERVAL_MS) {
                  lastAppliedMs = nowMs;
                  pendingTracks = null;
                  applyLiveSessionUpdate(updatedTracks);
                } else if (!flushTimer) {
                  flushTimer = setTimeout(() => {
                    flushTimer = null;
                    if (cancelled || !pendingTracks) return;
                    lastAppliedMs = performance.now();
                    const latest = pendingTracks;
                    pendingTracks = null;
                    applyLiveSessionUpdate(latest);
                  }, LIVE_UPDATE_INTERVAL_MS - sinceLast);
                }
              }
            }
          }
        }

        if (!cancelled) {
          setConnectionState('ERROR');
          setConnectionError(`Tacview stream from "${activeServer.name}" ended.`);
          setLiveMissionClock(null);
        }
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
        setLiveMissionClock(null);
        setConnectionState('ERROR');
        setConnectionError(
          err instanceof Error
            ? err.message
            : `Failed to connect to "${activeServer.name}".`
        );
      }
    })();

    return () => {
      cancelled = true;
      if (flushTimer) clearTimeout(flushTimer);
      controller.abort();
    };
  }, [activeServer.id, activeServer.kind, activeServer.name, acmiMission, reconnectNonce, theater.id, setWatchZones, rosterLoaded, defaultProfileResolved, groundMode]);

  // Load ACMI mission
  const handleLoadAcmi = useCallback((mission: AcmiMission) => {
    setAcmiMission(mission);
    setAcmiTimeSec(0);
    setCenterLat(mission.centerLat);
    setCenterLon(mission.centerLon);
    setScaleNm(140);
    setBraaPins([]);
    setIsPlaying(true);
    if (mission.frames.length > 0) {
      const initialTracks = Array.from(mission.frames[0].tracks.values());
      setTracks(initialTracks);
      selectSingleTrack(initialTracks[0]?.id ?? null);
    }
    setEvents((prev) => [
      {
        id: `acmi-load-${Date.now()}`,
        zuluTime: formatAcmiZulu(mission.referenceTimeIso, 0),
        severity: 'INFO',
        message: `Loaded Tacview ACMI "${mission.title}" (${mission.frames.length} frames).`,
      },
      ...prev.slice(0, 29),
    ]);
  }, [selectSingleTrack]);

  const handleExitAcmi = useCallback(() => {
    setAcmiMission(null);
    // Internal switch: returning from a recording is not a manual
    // server switch, so no auto-load profile fires.
    selectServerInternal(activeServer.id);
  }, [activeServer.id, selectServerInternal]);

  // Update ACMI tracks when acmiTimeSec changes
  const applyAcmiFrameAtTime = useCallback((timeSec: number, mission: AcmiMission) => {
    if (mission.frames.length === 0) return;
    // Binary search for the latest frame at or before timeSec.
    let lo = 0;
    let hi = mission.frames.length - 1;
    let chosen = mission.frames[0];
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (mission.frames[mid].timeSec <= timeSec) {
        chosen = mission.frames[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const frameTracks = Array.from(chosen.tracks.values());
    setTracks(frameTracks);
    const { nextWatchZones, newEvents } = evaluateWatchZones(
      frameTracks,
      watchZonesRef.current,
      formatAcmiZulu(mission.referenceTimeIso, timeSec),
      `acmi-${Math.round(timeSec)}`
    );
    setWatchZones(nextWatchZones);
    if (newEvents.length > 0) {
      setEvents((prevEv) => [...newEvents, ...prevEv].slice(0, 40));
      if (audioAlertsRef.current) playGciChime('CRITICAL');
    }
  }, [setWatchZones]);

  // Simulation & Hack Timer Loop. Driven by elapsed wall-clock time
  // (clamped) rather than assuming the interval period, so load and
  // background-tab throttling do not make timers/simulation drift. Next
  // state is computed from refs outside state updaters — updaters must be
  // pure, as React may double-invoke them in StrictMode.
  const watchZonesRef = useRef(watchZones);
  watchZonesRef.current = watchZones;
  const audioAlertsRef = useRef(settings.audioAlerts);
  audioAlertsRef.current = settings.audioAlerts;
  const tracksStateRef = useRef(tracks);
  tracksStateRef.current = tracks;
  const simTimeRef = useRef(simTimeSec);
  simTimeRef.current = simTimeSec;
  const acmiTimeRef = useRef(acmiTimeSec);
  acmiTimeRef.current = acmiTimeSec;
  const hackTimersRef = useRef(hackTimers);
  hackTimersRef.current = hackTimers;

  useEffect(() => {
    let lastTickMs = performance.now();
    const interval = setInterval(() => {
      const nowMs = performance.now();
      const elapsedSec = elapsedStepSec(lastTickMs, nowMs, 1);
      lastTickMs = nowMs;
      if (elapsedSec <= 0) return;

      // Hack timers run in real time regardless of simulation speed.
      let timerChime = false;
      const nextHackTimers = hackTimersRef.current.map((ht) => {
        if (!ht.running) return ht;
        if (ht.mode === 'COUNTDOWN') {
          const nextVal = Math.max(0, ht.elapsedOrRemainingSec - elapsedSec);
          if (nextVal === 0 && ht.elapsedOrRemainingSec > 0) timerChime = true;
          return { ...ht, elapsedOrRemainingSec: nextVal, running: nextVal > 0 };
        }
        return { ...ht, elapsedOrRemainingSec: ht.elapsedOrRemainingSec + elapsedSec };
      });
      hackTimersRef.current = nextHackTimers;
      setHackTimers(nextHackTimers);
      if (timerChime && audioAlertsRef.current) playGciChime('TIMER');

      if (!isPlaying) return;
      const dt = elapsedSec * simSpeed;

      if (acmiMission) {
        const nextT = acmiTimeRef.current + dt;
        const wrapped = nextT > acmiMission.durationSec ? 0 : nextT;
        acmiTimeRef.current = wrapped;
        setAcmiTimeSec(wrapped);
        applyAcmiFrameAtTime(wrapped, acmiMission);
        return;
      }

      if (activeServer.kind !== 'LOCAL_SIM') return;

      const nextTime = simTimeRef.current + dt;
      const { nextTracks, nextWatchZones, newEvents } = stepSimulationTracks(
        tracksStateRef.current,
        dt,
        nextTime,
        watchZonesRef.current
      );
      simTimeRef.current = nextTime;
      tracksStateRef.current = nextTracks;
      setSimTimeSec(nextTime);
      setTracks(nextTracks);
      setWatchZones(nextWatchZones);
      if (newEvents.length > 0) {
        setEvents((prevEv) => [...newEvents, ...prevEv].slice(0, 40));
        if (
          audioAlertsRef.current &&
          newEvents.some((e) => e.severity === 'CRITICAL' || e.severity === 'WARN')
        ) {
          playGciChime('CRITICAL');
        }
      }
    }, 250);

    return () => clearInterval(interval);
  }, [isPlaying, simSpeed, acmiMission, applyAcmiFrameAtTime, activeServer.kind, setWatchZones]);

  // Merge operator watched flags and WR / TR rings onto live/sim tracks.
  // Both live outside the track objects, which telemetry replaces wholesale.
  const tracksWithRadii = useMemo(
    () =>
      applyWatchedIds(tracks, watchedIds)
        .filter((t) => {
          if (t.domain !== 'GROUND' || groundMode === 'all') return true;
          if (groundMode === 'none') return false;
          if (t.coalition === 'BLUE') return groundMode === 'friendly';
          if (t.coalition === 'RED') return groundMode === 'enemy';
          return false; // neutral ground follows the stricter side
        })
        .map((t) => {
        const cfg = effectiveRadii(
          trackRadii[t.id],
          effectiveTags(trackTags[t.id] ?? [], t.type, typeTags),
          profiles
        );
        if (!cfg.warningRadiusNm && !cfg.threatRadiusNm) return t;
        return {
          ...t,
          warningRadiusNm: cfg.warningRadiusNm,
          threatRadiusNm: cfg.threatRadiusNm,
        };
      }),
    [tracks, trackRadii, trackTags, typeTags, profiles, watchedIds, groundMode]
  );

  // Evaluate Sneaker-aligned Warning Radius (WR) & Threat Radius (TR)
  // proximity alerts (bounding-box pre-filter; exact maths only for
  // plausible pairs, identical results).
  const trackAlerts = useMemo<TrackProximityAlert[]>(
    () => computeTrackAlerts(tracksWithRadii, settings.useMagnetic, theater.magneticVarDeg),
    [tracksWithRadii, settings.useMagnetic, theater.magneticVarDeg]
  );

  const prevAlertIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const nextIds = new Set(trackAlerts.map((a) => a.id));
    const newlyTriggered = trackAlerts.filter((a) => !prevAlertIdsRef.current.has(a.id));
    prevAlertIdsRef.current = nextIds;

    if (newlyTriggered.length > 0) {
      const zulu = currentEventZulu();
      const addedEvents: TacticalEvent[] = newlyTriggered.map((al) => ({
        id: `prox-${Date.now()}-${al.id}`,
        zuluTime: zulu,
        severity: al.severity === 'THREAT' ? 'CRITICAL' : 'WARN',
        message: `${al.intruderCallsign} (${al.intruderType}) entered ${al.protectedCallsign} ${
          al.severity === 'THREAT' ? 'TR Threat' : 'WR Warning'
        } ring (${al.rangeNm.toFixed(1)} NM)`,
        trackId: al.intruderTrackId,
      }));
      setEvents((prev) => [...addedEvents, ...prev].slice(0, 40));
      if (audioAlertsRef.current) {
        playGciChime('CRITICAL');
      }
    }
  }, [trackAlerts, currentEventZulu]);

  const handleUpdateTrackRadii = useCallback((trackId: string, radii: TrackRadiusConfig) => {
    setTrackRadii((prev) => {
      if (!radii.warningRadiusNm && !radii.threatRadiusNm) {
        const next = { ...prev };
        delete next[trackId];
        return next;
      }
      return { ...prev, [trackId]: radii };
    });
  }, [setTrackRadii]);

  const tracksRef = useRef(tracksWithRadii);
  tracksRef.current = tracksWithRadii;

  const selectedTrack = useMemo(
    () => tracksWithRadii.find((t) => t.id === selectedTrackId) ?? null,
    [tracksWithRadii, selectedTrackId]
  );

  const selectedTracks = useMemo(
    () => tracksWithRadii.filter((t) => selectedTrackIds.has(t.id)),
    [tracksWithRadii, selectedTrackIds]
  );

  const commonSelectedTags = useMemo(
    () =>
      commonTags(
        selectedTracks.map((t) => effectiveTags(trackTags[t.id] ?? [], t.type, typeTags))
      ),
    [selectedTracks, trackTags, typeTags]
  );

  // Prune selection entries whose tracks have disappeared.
  useEffect(() => {
    if (selectedTrackIds.size === 0 || tracks.length === 0) return;
    const present = new Set(tracks.map((t) => t.id));
    const next = new Set([...selectedTrackIds].filter((id) => present.has(id)));
    if (next.size !== selectedTrackIds.size) {
      setSelectedTrackIds(next);
      if (selectedTrackId && !next.has(selectedTrackId)) {
        setSelectedTrackId([...next].pop() ?? null);
      }
    }
  }, [tracks, selectedTrackIds, selectedTrackId]);

  const bulkAddTagToSelected = useCallback(
    (tag: string) => {
      const ids = [...selectedTrackIdsRef.current];
      setTagsByTheater((prev) => ({
        ...prev,
        [theater.id]: addTagsToTagMap(prev[theater.id] ?? {}, ids, [tag]),
      }));
    },
    [theater.id]
  );

  const bulkRemoveTagFromSelected = useCallback(
    (tag: string) => {
      const ids = [...selectedTrackIdsRef.current];
      setTagsByTheater((prev) => ({
        ...prev,
        [theater.id]: removeTagsFromTagMap(prev[theater.id] ?? {}, ids, [tag]),
      }));
      // Common tags may come from a type rule; removing must clear those
      // too or the chip would immediately reappear.
      const types = [
        ...new Set(
          tracksRef.current
            .filter((t) => selectedTrackIdsRef.current.has(t.id))
            .map((t) => normalizeTypeKey(t.type))
        ),
      ];
      setTypeTags((prev) => removeTagsFromTagMap(prev, types, [tag]));
    },
    [theater.id]
  );

  const applyProfileToSelected = useCallback(
    (profile: TagProfile) => {
      const ids = [...selectedTrackIdsRef.current];
      setTagsByTheater((prev) => ({
        ...prev,
        [theater.id]: addTagsToTagMap(prev[theater.id] ?? {}, ids, profile.tags),
      }));
    },
    [theater.id]
  );

  const bulkAddTypeTagForSelected = useCallback((tag: string) => {
    const types = [
      ...new Set(
        tracksRef.current
          .filter((t) => selectedTrackIdsRef.current.has(t.id))
          .map((t) => normalizeTypeKey(t.type))
      ),
    ];
    setTypeTags((prev) => addTagsToTagMap(prev, types, [tag]));
  }, []);

  const handleSetTypeTags = useCallback((type: string, tags: string[]) => {
    const key = normalizeTypeKey(type);
    const normalized = normalizeTags(tags).slice(0, 20);
    setTypeTags((prev) => {
      const next = { ...prev };
      if (normalized.length === 0) delete next[key];
      else next[key] = normalized;
      return next;
    });
  }, []);

  const handleRemoveTypeTag = useCallback((typeKey: string, tag: string) => {
    setTypeTags((prev) => removeTagsFromTagMap(prev, [typeKey], [tag]));
  }, []);

  const setWatchedForSelected = useCallback((watched: boolean) => {
    setWatchedIds((prev) => {
      const next = new Set(prev);
      for (const id of selectedTrackIdsRef.current) {
        if (watched) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const activeBullseye = acmiMission
    ? { name: 'ACMI BULLSEYE', lat: acmiMission.bullseyeLat, lon: acmiMission.bullseyeLon }
    : activeServer.kind !== 'LOCAL_SIM' && liveBullseye
    ? liveBullseye
    : theater.bullseye;

  const handleAddBraaPin = useCallback((pin: Omit<BraaPin, 'id'>) => {
    setBraaPins((prev) => [{ ...pin, id: `braa-${Date.now()}-${Math.random()}` }, ...prev].slice(0, 8));
  }, []);

  const handleAddWatchZone = useCallback(
    (spec: NewWatchZoneSpec) => {
      const idx = watchZones.length + 1;
      const newZone: WatchZone = {
        id: `wz-${Date.now()}`,
        label: `Watch Sector ${idx}`,
        shape: spec.shape,
        lat: spec.lat,
        lon: spec.lon,
        radiusNm: spec.radiusNm,
        widthNm: spec.widthNm,
        heightNm: spec.heightNm,
        angleDeg: spec.angleDeg,
        watchCoalition: 'RED',
        enabled: true,
        breachedIds: [],
      };
      const { nextWatchZones } = evaluateWatchZones(
        tracksRef.current,
        [newZone],
        currentEventZulu(),
        `wz-add-${Date.now()}`
      );
      setWatchZones((prev) => [...prev, nextWatchZones[0] ?? newZone]);
      setSelectedWatchZoneId(newZone.id);
    },
    [watchZones.length, currentEventZulu, setWatchZones]
  );

  const handleUpdateWatchZone = useCallback(
    (id: string, patch: Partial<WatchZone>) => {
      const next = watchZonesRef.current.map((w) => {
        if (w.id !== id) return w;
        const updated = { ...w, ...patch };
        if (!updated.enabled) return { ...updated, breachedIds: [] };
        const { nextWatchZones } = evaluateWatchZones(
          tracksRef.current,
          [updated],
          currentEventZulu(),
          `wz-upd-${Date.now()}`
        );
        return nextWatchZones[0] ?? updated;
      });
      setWatchZones(next);
    },
    [currentEventZulu, setWatchZones]
  );

  const handleToggleWatchTrack = useCallback((id: string) => {
    setWatchedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<ScopeSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  // Three clocks: real Zulu, browser-local, and mission time. Mission
  // time is the recording/sim clock, or the live feed's reference time
  // plus frame offset (which lags real time on a delayed feed).
  const zuluDisplay = formatUtcZulu(wallNow);
  const localDisplay = formatLocalTime(wallNow);
  const missionDisplay = acmiMission
    ? formatAcmiZulu(acmiMission.referenceTimeIso, acmiTimeSec)
    : activeServer.kind === 'LOCAL_SIM'
      ? formatSimZulu(simTimeSec)
      : liveMissionClock
        ? formatAcmiZulu(liveMissionClock.referenceTimeIso, liveMissionClock.elapsedSec)
        : '--:--:--';

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#070B11] text-slate-900 dark:text-slate-100">
      <HeaderBar
        activeView={activeView}
        onSelectView={setActiveView}
        onOpenImport={() => setImportOpen(true)}
        onOpenPictureCall={() => setPictureOpen(true)}
        scratchPadOpen={scratchPadOpen}
        onToggleScratchPad={() => setScratchPadOpen((open) => !open)}
        onOpenTour={handleOpenTour}
        onOpenPalette={() => {
          setPaletteInitialQuery('');
          setPaletteOpen(true);
        }}
        activeOperatorProfileName={activeOperatorProfile?.name ?? null}
        operatorProfileDirty={operatorProfileDirty}
        onOpenOperatorProfiles={() => openOperatorProfiles(false)}
      />
      <ScratchPad open={scratchPadOpen} onClose={() => setScratchPadOpen(false)} />

      <MissionRibbon
        servers={servers}
        activeServerId={activeServerId}
        connectionState={connectionState}
        connectionError={connectionError}
        onSelectServer={handleSelectServer}
        onOpenServerManager={() => setServerManagerOpen(true)}
        onRetryConnection={() => setReconnectNonce((n) => n + 1)}
        acmiMission={acmiMission}
        acmiTimeSec={acmiTimeSec}
        onSeekAcmi={(sec) => {
          setAcmiTimeSec(sec);
          if (acmiMission) applyAcmiFrameAtTime(sec, acmiMission);
        }}
        onExitAcmi={handleExitAcmi}
        zuluTime={zuluDisplay}
        localTime={localDisplay}
        missionTime={missionDisplay}
        isPlaying={isPlaying}
        simSpeed={simSpeed}
        onTogglePlay={() => setIsPlaying((p) => !p)}
        onCycleSpeed={() =>
          setSimSpeed((s) => (s === 1 ? 2 : s === 2 ? 5 : s === 5 ? 10 : 1))
        }
        hackTimers={hackTimers}
        onToggleHackTimer={(id) =>
          setHackTimers((prev) =>
            prev.map((h) => (h.id === id ? { ...h, running: !h.running } : h))
          )
        }
        onResetHackTimer={(id) =>
          setHackTimers((prev) =>
            prev.map((h) =>
              h.id === id
                ? {
                    ...h,
                    elapsedOrRemainingSec: h.mode === 'COUNTDOWN' ? h.initialSec : 0,
                    running: false,
                  }
                : h
            )
          )
        }
        onAddHackTimer={(label, minutes) =>
          setHackTimers((prev) => [
            ...prev,
            {
              id: `ht-${Date.now()}`,
              label,
              mode: 'COUNTDOWN',
              initialSec: minutes * 60,
              elapsedOrRemainingSec: minutes * 60,
              running: true,
            },
          ])
        }
        onRemoveHackTimer={(id) =>
          setHackTimers((prev) => prev.filter((h) => h.id !== id))
        }
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
      />

      {/* Remote Server Offline Helper Banner */}
      {!acmiMission && activeServer.kind !== 'LOCAL_SIM' && connectionState === 'ERROR' && (
        <div className="px-4 py-1.5 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-900/60 flex items-center justify-between gap-4 text-xs text-rose-800 dark:text-rose-200 shrink-0">
          <span className="truncate">
            {connectionError || `Unable to connect to ${activeServer.name}.`}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="px-2.5 py-0.5 rounded border border-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50 font-medium"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => setServerManagerOpen(true)}
              className="px-2.5 py-0.5 rounded border border-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50 font-medium"
            >
              Server Roster
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="px-2.5 py-0.5 rounded border border-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50 font-medium"
            >
              Import .acmi
            </button>
            {servers.some((s) => s.id === 'srv-local-sim') && (
              <button
                type="button"
                onClick={() => handleSelectServer('srv-local-sim')}
                className="px-2.5 py-0.5 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold"
              >
                Switch to Local Simulation
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Workspace */}
      {activeView === 'SCOPE' && (
        <div className="flex lg:hidden items-center gap-2 px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shrink-0">
          <button
            type="button"
            onClick={() => setMobilePanel(mobilePanel === 'left' ? null : 'left')}
            className="md:hidden px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700"
            aria-expanded={mobilePanel === 'left'}
          >
            Controls
          </button>
          <button
            type="button"
            onClick={() => setMobilePanel(mobilePanel === 'right' ? null : 'right')}
            className="px-2.5 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700"
            aria-expanded={mobilePanel === 'right'}
          >
            Inspector
          </button>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Panels open as overlays on small screens
          </span>
        </div>
      )}

      {activeView === 'SCOPE' && mobilePanel && (
        <button
          type="button"
          aria-label="Close panel"
          onClick={() => setMobilePanel(null)}
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
        />
      )}

      {activeView === 'SCOPE' && (
        <main className="relative flex-1 flex min-h-0 overflow-hidden">
          <div
            className={
              mobilePanel === 'left'
                ? 'fixed inset-y-0 left-0 z-40 flex shadow-xl md:static md:z-auto md:shadow-none'
                : 'hidden md:flex'
            }
          >
          <LeftControlPanel
            activeTab={leftTab}
            onActiveTabChange={setLeftTab}
            tracks={tracksWithRadii}
            selectedTrackId={selectedTrackId}
            selectedTrackIds={selectedTrackIds}
            selectedWatchZoneId={selectedWatchZoneId}
            watchBubbleShape={watchBubbleShape}
            bullseye={activeBullseye}
            magneticVarDeg={theater.magneticVarDeg}
            settings={settings}
            watchZones={watchZones}
            trackTags={trackTags}
            typeTags={typeTags}
            profiles={profiles}
            onProfilesChange={setProfiles}
            operatorProfiles={{
              profiles: operatorProfilesStore.profiles,
              activeProfileId: operatorProfilesStore.activeProfileId,
              defaultProfileId: operatorProfilesStore.defaultProfileId,
              activeProfileDirty: operatorProfileDirty,
              servers,
              notice: operatorProfileNotice,
              error: operatorProfileError,
              onSaveCurrent: handleSaveOperatorProfile,
              onLoadProfile: loadOperatorProfileById,
              onUpdateProfile: handleUpdateOperatorProfile,
              onRenameProfile: handleRenameOperatorProfile,
              onDuplicateProfile: handleDuplicateOperatorProfile,
              onDeleteProfile: handleDeleteOperatorProfile,
              onSetDefaultProfile: handleSetDefaultOperatorProfile,
              onSetAutoLoadServer: handleSetOperatorProfileAutoLoad,
              onImportProfiles: handleImportOperatorProfiles,
            }}
            onRemoveTypeTag={handleRemoveTypeTag}
            onSelectTracks={handleSelectTracks}
            onClearSelection={clearSelection}
            onSelectTrack={(id, additive) => {
              handleSelectTrack(id, additive);
              if (!additive) {
                const t = tracksWithRadii.find((tr) => tr.id === id);
                if (t) {
                  setCenterLat(t.lat);
                  setCenterLon(t.lon);
                }
              }
            }}
            onSelectWatchZone={(id) => {
              setSelectedWatchZoneId(id);
              if (id) {
                const wz = watchZones.find((w) => w.id === id);
                if (wz) {
                  setCenterLat(wz.lat);
                  setCenterLon(wz.lon);
                }
              }
            }}
            onWatchBubbleShapeChange={setWatchBubbleShape}
            onToggleWatchTrack={handleToggleWatchTrack}
            onUpdateSettings={handleUpdateSettings}
            groundMode={groundMode}
            allowedGroundModes={acmiMission ? undefined : activeServer.allowedGroundModes}
            onGroundModeChange={handleGroundModeChange}
            onToggleWatchZone={(id) =>
              setWatchZones((prev) =>
                prev.map((w) => (w.id === id ? { ...w, enabled: !w.enabled } : w))
              )
            }
            onUpdateWatchZone={handleUpdateWatchZone}
            onDeleteWatchZone={(id) => {
              setWatchZones((prev) => prev.filter((w) => w.id !== id));
              setSelectedWatchZoneId((prev) => (prev === id ? null : prev));
            }}
            annotations={annotations}
            selectedAnnotationId={selectedAnnotationId}
            theaterName={theater.name}
            onSelectAnnotation={setSelectedAnnotationId}
            onRenameAnnotation={scopeAnnotationHandlers.onRenameAnnotation}
            onDeleteAnnotation={scopeAnnotationHandlers.onDeleteAnnotation}
            onUpdateAnnotation={scopeAnnotationHandlers.onUpdateAnnotation}
            onImportAnnotations={scopeAnnotationHandlers.onImportAnnotations}
            onFocusAnnotation={(a) => {
              const c = annotationCentroid(a);
              setCenterLat(c.lat);
              setCenterLon(c.lon);
            }}
          />
          </div>

          {settings.mapLayer === 'maplibre-3d' ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center bg-slate-950 text-xs uppercase tracking-widest text-slate-300">
                  Loading 3D terrain…
                </div>
              }
            >
              <MapLibreScope
                centerLat={centerLat}
                centerLon={centerLon}
                scaleNmPerScreen={scaleNm}
                bullseye={activeBullseye}
                airbases={acmiMission ? [] : theater.airbases}
                watchZones={watchZones}
                annotations={annotations}
                selectedAnnotationId={selectedAnnotationId}
                tracks={tracksWithRadii}
                selectedTrackId={selectedTrackId}
                selectedTrackIds={selectedTrackIds}
                settings={settings}
                onSelectTrack={handleSelectTrack}
                onViewportChange={(lat, lon, scale) => {
                  setCenterLat(lat);
                  setCenterLon(lon);
                  setScaleNm(scale);
                }}
              />
            </Suspense>
          ) : (
          <RadarCanvas
            centerLat={centerLat}
            centerLon={centerLon}
            scaleNmPerScreen={scaleNm}
            magneticVarDeg={theater.magneticVarDeg}
            bullseye={activeBullseye}
            coastlines={acmiMission ? [] : theater.coastlines}
            ridges={acmiMission ? [] : theater.ridges}
            airways={acmiMission ? [] : theater.airways}
            airbases={acmiMission ? [] : theater.airbases}
            watchZones={watchZones}
            annotations={annotations}
            selectedAnnotationId={selectedAnnotationId}
            onSelectAnnotation={setSelectedAnnotationId}
            onAddAnnotation={scopeAnnotationHandlers.onAddAnnotation}
            onUpdateAnnotation={scopeAnnotationHandlers.onUpdateAnnotation}
            tracks={tracksWithRadii}
            selectedTrackId={selectedTrackId}
            selectedTrackIds={selectedTrackIds}
            selectedWatchZoneId={selectedWatchZoneId}
            watchBubbleShape={watchBubbleShape}
            braaPins={braaPins}
            settings={settings}
            toolMode={toolMode}
            onToolModeChange={setToolMode}
            onWatchBubbleShapeChange={setWatchBubbleShape}
            onSelectTrack={handleSelectTrack}
            onSelectWatchZone={setSelectedWatchZoneId}
            onAddBraaPin={handleAddBraaPin}
            onAddWatchZone={handleAddWatchZone}
            onUpdateWatchZone={handleUpdateWatchZone}
            onViewportChange={(lat, lon, scale) => {
              setCenterLat(lat);
              setCenterLon(lon);
              setScaleNm(scale);
            }}
            onResetView={() => {
              setCenterLat(activeBullseye.lat);
              setCenterLon(activeBullseye.lon);
              setScaleNm(theater.defaultScaleNmPerScreen);
            }}
          />
          )}

          <div
            className={
              mobilePanel === 'right'
                ? 'fixed inset-y-0 right-0 z-40 flex shadow-xl lg:static lg:z-auto lg:shadow-none'
                : 'hidden lg:flex'
            }
          >
          <RightInspectorPanel
            tracks={tracksWithRadii}
            selectedTrack={selectedTrack}
            bullseye={activeBullseye}
            magneticVarDeg={theater.magneticVarDeg}
            settings={settings}
            braaPins={braaPins}
            events={events}
            trackAlerts={trackAlerts}
            onAddBraaPin={handleAddBraaPin}
            onRemoveBraaPin={(id) =>
              setBraaPins((prev) => prev.filter((b) => b.id !== id))
            }
            onClearBraaPins={() => setBraaPins([])}
            onClearEvents={() => setEvents([])}
            onSelectTrack={(id) => handleSelectTrack(id)}
            onUpdateTrackRadii={handleUpdateTrackRadii}
            selectedTrackTags={selectedTrack ? trackTags[selectedTrack.id] ?? [] : []}
            selectedTypeTags={
              selectedTrack ? typeTags[normalizeTypeKey(selectedTrack.type)] ?? [] : []
            }
            typeTrackCount={
              selectedTrack
                ? tracksWithRadii.filter(
                    (t) => normalizeTypeKey(t.type) === normalizeTypeKey(selectedTrack.type)
                  ).length
                : 0
            }
            onSetTypeTags={handleSetTypeTags}
            selectedCount={selectedTracks.length}
            commonSelectedTags={commonSelectedTags}
            onBulkAddTag={bulkAddTagToSelected}
            onBulkRemoveTag={bulkRemoveTagFromSelected}
            onApplyProfileToSelected={applyProfileToSelected}
            onClearSelection={clearSelection}
            profiles={profiles}
            manualRadii={selectedTrack ? trackRadii[selectedTrack.id] : undefined}
            onSetTrackTags={handleSetTrackTags}
          />
          </div>
        </main>
      )}

      {activeView === 'ROSTER' && (
        <AirspaceRosterView
          tracks={tracksWithRadii}
          bullseye={activeBullseye}
          magneticVarDeg={theater.magneticVarDeg}
          settings={settings}
          trackTags={trackTags}
          typeTags={typeTags}
          profiles={profiles}
          selectedTrackIds={selectedTrackIds}
          selectedTrackId={selectedTrackId}
          onSelectTrack={handleSelectTrack}
          onSelectTracks={handleSelectTracks}
          onClearSelection={clearSelection}
          onBulkAddTag={bulkAddTagToSelected}
          onBulkRemoveTag={bulkRemoveTagFromSelected}
          onApplyProfileToSelected={applyProfileToSelected}
          onBulkAddTypeTag={bulkAddTypeTagForSelected}
          onWatchSelected={() => setWatchedForSelected(true)}
          onUnwatchSelected={() => setWatchedForSelected(false)}
          onToggleWatch={handleToggleWatchTrack}
          onFocusTrack={(id) => {
            const t = tracksWithRadii.find((tr) => tr.id === id);
            if (t) {
              selectSingleTrack(id);
              setCenterLat(t.lat);
              setCenterLon(t.lon);
              setActiveView('SCOPE');
            }
          }}
        />
      )}

      {activeView === 'THREATS' && (
        <ThreatMatrixView
          tracks={tracksWithRadii}
          trackAlerts={trackAlerts}
          watchZones={watchZones}
          magneticVarDeg={theater.magneticVarDeg}
          settings={settings}
          onFocusLocation={(lat, lon, trackId) => {
            setCenterLat(lat);
            setCenterLon(lon);
            if (trackId) selectSingleTrack(trackId);
            setActiveView('SCOPE');
          }}
        />
      )}

      {activeView === 'EXPLORER' && (
        <MapExplorerView
          settings={settings}
          theaterId={explorerTheaterId}
          viewport={explorerViewport}
          selectedAirbaseId={explorerAirbaseId}
          watchZonesByTheater={zonesByTheater}
          annotationsByTheater={annotationsByTheater}
          selectedAnnotationId={selectedAnnotationId}
          onSelectAnnotation={setSelectedAnnotationId}
          annotationHandlersFor={annotationHandlersFor}
          toolMode={explorerToolMode}
          onToolModeChange={setExplorerToolMode}
          onTheaterChange={handleExplorerTheaterChange}
          onViewportChange={setExplorerViewport}
          onSelectAirbase={setExplorerAirbaseId}
        />
      )}

      <PictureModal
        open={pictureOpen}
        onClose={() => setPictureOpen(false)}
        tracks={tracksWithRadii}
        bullseye={activeBullseye}
        magneticVarDeg={theater.magneticVarDeg}
        useMagnetic={settings.useMagnetic}
      />

      <AcmiImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onLoadAcmi={handleLoadAcmi}
        onOpenServerManager={() => setServerManagerOpen(true)}
      />

      <ServerManagerModal
        open={serverManagerOpen}
        onClose={() => setServerManagerOpen(false)}
        servers={servers}
        activeServerId={activeServerId}
        theaters={THEATERS}
        relayPolicy={relayPolicy}
        onSelectServer={handleSelectServer}
      />

      <CommandPalette
        open={paletteOpen}
        initialQuery={paletteInitialQuery}
        onClose={() => setPaletteOpen(false)}
        tracks={tracksWithRadii}
        trackTags={trackTags}
        typeTags={typeTags}
        servers={servers}
        activeServerId={activeServerId}
        settings={settings}
        activeView={activeView}
        onJumpToTrack={(id) => {
          const track = tracksRef.current.find((tr) => tr.id === id);
          if (!track) return;
          selectSingleTrack(id);
          setCenterLat(track.lat);
          setCenterLon(track.lon);
          setActiveView('SCOPE');
        }}
        onOpenTheatreInExplorer={(theaterId) => {
          handleExplorerTheaterChange(theaterId);
          setActiveView('EXPLORER');
        }}
        onSelectView={setActiveView}
        onSelectServer={(id) => {
          handleSelectServer(id);
          setActiveView('SCOPE');
        }}
        onUpdateSettings={handleUpdateSettings}
        onPictureCall={() => setPictureOpen(true)}
        onToggleScratchPad={() => setScratchPadOpen((open) => !open)}
        onOpenTour={handleOpenTour}
        onClearSelection={clearSelection}
        operatorProfiles={operatorProfilesStore.profiles}
        activeOperatorProfileId={operatorProfilesStore.activeProfileId}
        onLoadOperatorProfile={(id) => {
          if (loadOperatorProfileById(id)) setActiveView('SCOPE');
        }}
        onSaveOperatorProfile={() => openOperatorProfiles(true)}
        onCentreBullseye={() => {
          if (activeView === 'EXPLORER') {
            const explorerTheater =
              THEATERS.find((th) => th.id === explorerTheaterId) ?? THEATERS[0];
            setExplorerViewport((vp) => ({
              ...vp,
              centerLat: explorerTheater.bullseye.lat,
              centerLon: explorerTheater.bullseye.lon,
            }));
          } else {
            setCenterLat(activeBullseye.lat);
            setCenterLon(activeBullseye.lon);
            setActiveView('SCOPE');
          }
        }}
        onZoomFitTheatre={() => {
          if (activeView === 'EXPLORER') {
            const explorerTheater =
              THEATERS.find((th) => th.id === explorerTheaterId) ?? THEATERS[0];
            setExplorerViewport({
              centerLat: explorerTheater.centerLat,
              centerLon: explorerTheater.centerLon,
              scaleNm: explorerTheater.defaultScaleNmPerScreen,
            });
          } else {
            setCenterLat(theater.centerLat);
            setCenterLon(theater.centerLon);
            setScaleNm(theater.defaultScaleNmPerScreen);
            setActiveView('SCOPE');
          }
        }}
      />

      <GuidedTour open={tourOpen} onClose={handleCloseTour} onPrepareStep={prepareTourStep} />
    </div>
  );
}
