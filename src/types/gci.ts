export type Coalition = 'BLUE' | 'RED' | 'NEUTRAL';

export type TrackDomain = 'AIR' | 'SEA' | 'GROUND';

export type TrackRole =
  | 'FIGHTER'
  | 'ATTACK'
  | 'AWACS'
  | 'TANKER'
  | 'BOMBER'
  | 'HELO'
  | 'SAM'
  | 'EWR'
  | 'SHIP'
  | 'UNKNOWN';

export interface HistoryPoint {
  lat: number;
  lon: number;
  altFt: number;
  t: number;
}

export interface RadarTrack {
  id: string;
  callsign: string;
  pilot?: string;
  type: string;
  coalition: Coalition;
  domain: TrackDomain;
  role: TrackRole;
  lat: number;
  lon: number;
  altitudeFt: number;
  speedKt: number;
  headingDeg: number;
  verticalFpm: number;
  fuelPct?: number;
  radarActive?: boolean;
  watched?: boolean;
  warningRadiusNm?: number;
  threatRadiusNm?: number;
  groupSize?: number;
  squawk?: string;
  history: HistoryPoint[];
  patrolCenter?: { lat: number; lon: number };
  patrolRadiusNm?: number;
  targetHeadingDeg?: number;
  targetAltFt?: number;
  targetSpeedKt?: number;
}

export interface TrackRadiusConfig {
  warningRadiusNm?: number;
  threatRadiusNm?: number;
}

/** Named tag set with default WR/TR radii applied to tagged tracks. */
export interface TagProfile {
  id: string;
  name: string;
  tags: string[];
  warningRadiusNm?: number;
  threatRadiusNm?: number;
}

export interface TrackProximityAlert {
  id: string;
  protectedTrackId: string;
  protectedCallsign: string;
  intruderTrackId: string;
  intruderCallsign: string;
  intruderType: string;
  severity: 'WARNING' | 'THREAT';
  rangeNm: number;
  bearingDeg: number;
}

export interface Airbase {
  id: string;
  name: string;
  icao: string;
  coalition: Coalition;
  lat: number;
  lon: number;
  elevationFt: number;
  runwayHdg: number;
  tacan?: string;
  /** Home theatre, set only on the fused All-theatres explorer copies
   * (whose ids are namespaced `theaterId:airbaseId` because overlapping
   * theatres share airbase ids). */
  theaterId?: string;
  theaterName?: string;
}

export type WatchZoneShape = 'CIRCLE' | 'RECTANGLE';

export interface WatchZone {
  id: string;
  label: string;
  shape: WatchZoneShape;
  lat: number;
  lon: number;
  radiusNm: number;
  widthNm: number;
  heightNm: number;
  angleDeg: number;
  watchCoalition: Coalition | 'ALL';
  enabled: boolean;
  breachedIds: string[];
}

export type AnnotationKind = 'MARKPOINT' | 'CIRCLE_ZONE' | 'POLYGON_ZONE' | 'ROUTE';

/**
 * Operator-drawn annotation, persisted per theatre in operator state and
 * never sent to the server. Geometry by kind:
 * - MARKPOINT: points[0] is the mark.
 * - CIRCLE_ZONE: points[0] is the centre, radiusNm the radius.
 * - POLYGON_ZONE: points are the vertices (not closed; closing edge implied).
 * - ROUTE: points are the waypoints in course order.
 * Annotation zones are inert (no breach alerts) unlike watch zones.
 */
export interface Annotation {
  id: string;
  kind: AnnotationKind;
  name: string;
  points: GeoPoint[];
  radiusNm?: number;
}

export interface BraaPin {
  id: string;
  fromTrackId?: string;
  fromLat: number;
  fromLon: number;
  fromLabel: string;
  toTrackId?: string;
  toLat: number;
  toLon: number;
  toLabel: string;
}

export interface BraaTelemetry {
  bearingTrueDeg: number;
  bearingMagDeg: number;
  rangeNm: number;
  altitudeFt: number;
  angels: number;
  aspectLabel: 'HOT' | 'FLANKING' | 'BEAM' | 'DRAG' | 'STATIC';
  aspectAngleDeg: number;
  closureKt: number | null;
  interceptHeadingDeg: number | null;
  /** False when no constant-velocity intercept exists at source speed. */
  interceptPossible: boolean;
  ttgSeconds: number | null;
  trackDirCardinal: string;
}

export interface HackTimer {
  id: string;
  label: string;
  mode: 'COUNTDOWN' | 'COUNTUP';
  initialSec: number;
  elapsedOrRemainingSec: number;
  running: boolean;
}

export interface TacticalEvent {
  id: string;
  zuluTime: string;
  severity: 'INFO' | 'WARN' | 'CRITICAL';
  message: string;
  lat?: number;
  lon?: number;
  trackId?: string;
}

export type ScopeTheme = 'dark-radar' | 'night-amber' | 'daylight';
export type MapLayerId =
  | 'esri-dark-gray'
  | 'esri-imagery'
  | 'esri-topo'
  | 'esri-light-gray'
  | 'esri-streets'
  | 'esri-relief'
  | 'vector-radar'
  | 'maplibre-3d';
export type UnitSystem = 'IMPERIAL' | 'METRIC';
export type DataBlockDensity = 'FULL' | 'COMPACT' | 'MINIMAL';
export type CoordinateFormat = 'DDM' | 'DMS' | 'MGRS';

export interface ScopeSettings {
  theme: ScopeTheme;
  mapLayer: MapLayerId;
  mapOpacity: number;
  units: UnitSystem;
  showBullseyeGrid: boolean;
  showRangeRings: boolean;
  showTerrain: boolean;
  showAirbases: boolean;
  showThreatRings: boolean;
  showTrails: boolean;
  showTrackIcons: boolean;
  showTrackLabels: boolean;
  trailLength: number;
  dataBlockDensity: DataBlockDensity;
  coordinateFormat: CoordinateFormat;
  audioAlerts: boolean;
  useMagnetic: boolean;
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

/** Geographic bounding rectangle of a DCS map, decimal degrees. Each
 * theatre declares one rectangle per extent region (currently one
 * apiece); the fused All-theatres view carries one per source theatre,
 * named for labelling. Ported from sneaker's map registry. */
export interface MapExtent {
  name?: string;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface TheaterData {
  id: string;
  name: string;
  regionLabel: string;
  centerLat: number;
  centerLon: number;
  defaultScaleNmPerScreen: number;
  magneticVarDeg: number;
  bullseye: {
    name: string;
    lat: number;
    lon: number;
  };
  extents: MapExtent[];
  coastlines: GeoPoint[][];
  ridges: GeoPoint[][];
  airways: { label: string; points: GeoPoint[] }[];
  airbases: Airbase[];
  initialTracks: RadarTrack[];
  initialWatchZones: WatchZone[];
}

/**
 * Static per-track metadata shared by every stored update of a track.
 * A new meta object is only created when one of these fields changes, so
 * a four-hour recording keeps a few hundred of these, not one per update.
 */
export interface AcmiTrackMeta {
  id: string;
  callsign: string;
  pilot?: string;
  type: string;
  coalition: Coalition;
  domain: TrackDomain;
  role: TrackRole;
  radarActive: boolean;
}

/** One stored track update: shared metadata plus the dynamic state. */
export interface AcmiStoredTrack {
  meta: AcmiTrackMeta;
  lat: number;
  lon: number;
  altitudeFt: number;
  speedKt: number;
  headingDeg: number;
  verticalFpm: number;
}

/**
 * One playback frame, stored as a delta against the previous frame:
 * `changes` holds only tracks that were created/updated at this frame
 * (or `null` for removals). Every KEYFRAME_INTERVAL-th frame also carries
 * a full `snapshot` of the state after that frame, so materialising any
 * frame only replays a bounded number of deltas. Storing a full track
 * map (and a copied history array) per frame cost hundreds of MB on a
 * full-length server recording; deltas plus on-demand materialisation
 * (see materializeAcmiFrame) keep the retained mission compact.
 */
export interface AcmiFrame {
  timeSec: number;
  changes: Map<string, AcmiStoredTrack | null>;
  snapshot?: Map<string, AcmiStoredTrack>;
}

export interface AcmiMission {
  title: string;
  referenceTimeIso: string;
  durationSec: number;
  frames: AcmiFrame[];
  centerLat: number;
  centerLon: number;
  bullseyeLat: number;
  bullseyeLon: number;
}

export type ServerConnectionKind = 'LOCAL_SIM' | 'TACVIEW_ACMI';

/**
 * Public roster entry as served to browsers. Endpoint host/port and any
 * password stay on the server; clients select by id only.
 */
export type GroundVisibilityMode = 'all' | 'friendly' | 'enemy' | 'none';

export interface GroundUnitPolicy {
  friendly: boolean;
  enemy: boolean;
}

export interface TargetServerProfile {
  id: string;
  name: string;
  kind: ServerConnectionKind;
  theaterId: string;
  notes?: string;
  /** Server-enforced ceiling for ground-unit visibility. */
  groundUnits?: GroundUnitPolicy;
  allowedGroundModes?: GroundVisibilityMode[];
}

export type ServerConnectionState = 'LOCAL' | 'CONNECTING' | 'CONNECTED' | 'ERROR';

/** Redacted relay policy safe to publish to browsers. */
export interface RelayPolicy {
  mode: 'strict' | 'open';
  allowPrivate: boolean;
}

/** A saved scope/explorer viewport: centre plus width in NM. */
export interface OperatorViewport {
  centerLat: number;
  centerLon: number;
  scaleNm: number;
}

/**
 * A saved operator profile snapshot: the whole console setup at save
 * time. Deliberately excludes the scratch pad (free-form notes the
 * operator may not want cloned into shared profiles) and watched-track
 * ids (live track ids are meaningless in a later session/feed).
 * Watch-zone breach state is derived live and never stored.
 */
export interface OperatorProfileSnapshot {
  settings: ScopeSettings;
  /** Feed the profile was saved on; null when saved with no feed. */
  serverId: string | null;
  scopeViewport: OperatorViewport;
  explorer: {
    theaterId: string;
    viewport: OperatorViewport;
  };
  watchZonesByTheater: Record<string, WatchZone[]>;
  annotationsByTheater: Record<string, Annotation[]>;
  trackRadiiByTheater: Record<string, Record<string, TrackRadiusConfig>>;
  trackTagsByTheater: Record<string, Record<string, string[]>>;
  typeTags: Record<string, string[]>;
  tagProfiles: TagProfile[];
  groundVisibilityByServer: Record<string, GroundVisibilityMode>;
}

/** A named, saved operator profile (client-side only). */
export interface OperatorProfile {
  id: string;
  name: string;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds; bumped when the snapshot or name changes. */
  updatedAt: number;
  /**
   * Opt-in: when the operator manually switches to this server, load
   * this profile. Null/absent means never auto-load (the default).
   */
  autoLoadForServerId?: string | null;
  snapshot: OperatorProfileSnapshot;
}
