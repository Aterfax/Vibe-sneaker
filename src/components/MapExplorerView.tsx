import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Map as MapIcon, Search, X } from 'lucide-react';
import { THEATERS } from '../data/theaters/index';
import type { Annotation, AnnotationKind, GeoPoint, ScopeSettings, WatchZone } from '../types/gci';
import { airbaseBullseyeBraa, filterAirbases } from '../utils/airbase';
import { formatCoordinates } from '../utils/coords';
import { formatBearing } from '../utils/geo';
import { RadarCanvas, ScopeToolMode } from './RadarCanvas';
import { AnnotationPanel } from './AnnotationPanel';
import { annotationCentroid } from '../utils/annotations';

const MapLibreScope = lazy(() => import('./MapLibreScope'));

export interface ExplorerViewport {
  centerLat: number;
  centerLon: number;
  scaleNm: number;
}

interface MapExplorerViewProps {
  /** Operator settings as the starting point; explorer tweaks stay local. */
  settings: ScopeSettings;
  theaterId: string;
  viewport: ExplorerViewport;
  selectedAirbaseId: string | null;
  /** Operator watch zones per theatre, shown read-only. */
  watchZonesByTheater: Record<string, WatchZone[]>;
  onTheaterChange: (theaterId: string) => void;
  onViewportChange: (viewport: ExplorerViewport) => void;
  onSelectAirbase: (airbaseId: string | null) => void;
  annotationsByTheater: Record<string, Annotation[]>;
  selectedAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  annotationHandlersFor: (theaterId: string) => {
    onAddAnnotation: (kind: AnnotationKind, points: GeoPoint[], radiusNm?: number) => void;
    onUpdateAnnotation: (id: string, patch: Partial<Annotation>) => void;
    onRenameAnnotation: (id: string, name: string) => void;
    onDeleteAnnotation: (id: string) => void;
    onImportAnnotations: (annotations: Annotation[], mode: 'merge' | 'replace') => void;
  };
  toolMode: ScopeToolMode;
  onToolModeChange: (mode: ScopeToolMode) => void;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const noop = () => {};

/**
 * Static theatre browser: the scope renderer with no tracks, no feed
 * connection and no editing. Theatre/viewport/selection state lives in
 * App (session-only) so leaving and returning keeps your place, while
 * the operational picture, feed and persisted operator state are never
 * touched. Layer toggles here adjust a local copy of the settings.
 */
export const MapExplorerView: React.FC<MapExplorerViewProps> = ({
  settings,
  theaterId,
  viewport,
  selectedAirbaseId,
  watchZonesByTheater,
  onTheaterChange,
  onViewportChange,
  onSelectAirbase,
  annotationsByTheater,
  selectedAnnotationId,
  onSelectAnnotation,
  annotationHandlersFor,
  toolMode,
  onToolModeChange,
}) => {
  const theater = THEATERS.find((t) => t.id === theaterId) ?? THEATERS[0];
  const [query, setQuery] = useState('');
  const [localSettings, setLocalSettings] = useState<ScopeSettings>(settings);

  // Follow operator settings until the explorer copy is first tweaked is
  // over-engineering; instead resync the non-layer fields that matter
  // (theme, units, coordinate format, magnetic) whenever they change.
  useEffect(() => {
    setLocalSettings((prev) => ({
      ...prev,
      theme: settings.theme,
      mapLayer: settings.mapLayer,
      mapOpacity: settings.mapOpacity,
      units: settings.units,
      coordinateFormat: settings.coordinateFormat,
      useMagnetic: settings.useMagnetic,
    }));
  }, [
    settings.theme,
    settings.mapLayer,
    settings.mapOpacity,
    settings.units,
    settings.coordinateFormat,
    settings.useMagnetic,
  ]);

  // Escape clears the airbase selection (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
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
      onSelectAirbase(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onSelectAirbase]);

  const airbases = useMemo(
    () => filterAirbases(theater.airbases, query),
    [theater, query]
  );
  const selected =
    theater.airbases.find((ab) => ab.id === selectedAirbaseId) ?? null;
  const braa = selected
    ? airbaseBullseyeBraa(
        theater.bullseye,
        selected,
        theater.magneticVarDeg,
        localSettings.useMagnetic
      )
    : null;

  const annotations = annotationsByTheater[theater.id] ?? [];
  const annHandlers = annotationHandlersFor(theater.id);
  const watchZones = useMemo<WatchZone[]>(
    () =>
      watchZonesByTheater[theater.id] ??
      theater.initialWatchZones.map((z) => ({ ...z, breachedIds: [] })),
    [watchZonesByTheater, theater]
  );

  const jumpToAirbase = (id: string) => {
    const ab = theater.airbases.find((a) => a.id === id);
    if (!ab) return;
    onSelectAirbase(id);
    onViewportChange({
      centerLat: ab.lat,
      centerLon: ab.lon,
      // 12 NM: airfield and immediate surroundings fill the view
      // without losing orientation; zoom further manually to 4 NM.
      scaleNm: Math.min(viewport.scaleNm, 12),
    });
  };

  const toggle = (key: 'showAirbases' | 'showBullseyeGrid' | 'showRangeRings' | 'showTerrain') =>
    setLocalSettings((prev) => ({ ...prev, [key]: !prev[key] }));

  const coalitionClass =
    selected?.coalition === 'BLUE'
      ? 'text-blue-600 dark:text-blue-400'
      : selected?.coalition === 'RED'
        ? 'text-red-600 dark:text-red-400'
        : 'text-emerald-600 dark:text-emerald-400';

  return (
    <main className="relative flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
      <aside className="flex w-full md:w-80 max-h-[45%] md:max-h-none flex-col border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shrink-0 overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center gap-2">
            <MapIcon className="w-4 h-4 text-cyan-600 dark:text-cyan-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold">Map Explorer</h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              static theatre data, no live objects
            </span>
          </div>

          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Theatre
            <select
              aria-label="Explorer theatre"
              value={theater.id}
              onChange={(e) => {
                setQuery('');
                onTheaterChange(e.target.value);
              }}
              className="mt-1 w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm"
            >
              {THEATERS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.airbases.length} airbases)
                </option>
              ))}
            </select>
          </label>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {theater.regionLabel} · magnetic variation{' '}
            {theater.magneticVarDeg >= 0 ? '+' : ''}
            {theater.magneticVarDeg.toFixed(1)}°
          </p>

          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
            {(
              [
                ['showAirbases', 'Airbases'],
                ['showBullseyeGrid', 'Bullseye grid'],
                ['showRangeRings', 'Range rings'],
                ['showTerrain', 'Terrain'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={localSettings[key]}
                  onChange={() => toggle(key)}
                  className="accent-cyan-500"
                />
                {label}
              </label>
            ))}
          </div>

          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Airbases ({airbases.length} of {theater.airbases.length})
            <span className="relative mt-1 block">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search airbases"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Name or ICAO…"
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-7 pr-2 py-1.5 text-sm"
              />
            </span>
          </label>
        </div>

        <ul
          aria-label="Airbase list"
          className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 min-h-0"
        >
          {airbases.map((ab) => (
            <li key={ab.id}>
              <button
                type="button"
                aria-pressed={ab.id === selectedAirbaseId}
                onClick={() => jumpToAirbase(ab.id)}
                className={`w-full text-left px-4 py-2 text-sm flex items-baseline justify-between gap-2 transition-colors ${
                  ab.id === selectedAirbaseId
                    ? 'bg-cyan-50 dark:bg-cyan-950/60 text-slate-900 dark:text-white'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">{ab.name}</span>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                  {ab.icao || '—'}
                </span>
              </button>
            </li>
          ))}
          {airbases.length === 0 && (
            <li className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
              No airbases match “{query}”.
            </li>
          )}
        </ul>

        <section
          aria-label="Theatre annotations"
          className="border-t border-slate-200 dark:border-slate-800 p-4 max-h-[45%] overflow-y-auto shrink-0"
        >
          <AnnotationPanel
            annotations={annotations}
            selectedAnnotationId={selectedAnnotationId}
            theaterName={theater.name}
            bullseye={theater.bullseye}
            magneticVarDeg={theater.magneticVarDeg}
            settings={localSettings}
            onSelectAnnotation={onSelectAnnotation}
            onRenameAnnotation={annHandlers.onRenameAnnotation}
            onDeleteAnnotation={annHandlers.onDeleteAnnotation}
            onUpdateAnnotation={annHandlers.onUpdateAnnotation}
            onImportAnnotations={annHandlers.onImportAnnotations}
            onFocusAnnotation={(a) => {
              const c = annotationCentroid(a);
              onViewportChange({ ...viewport, centerLat: c.lat, centerLon: c.lon });
            }}
          />
        </section>

        {selected && braa && (
          <section
            aria-label="Airbase details"
            className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-2 shrink-0"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-base font-semibold leading-tight">{selected.name}</h3>
              <button
                type="button"
                aria-label="Clear airbase selection"
                onClick={() => onSelectAirbase(null)}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">ICAO</dt>
                <dd className="font-mono">{selected.icao || '—'}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">Coalition</dt>
                <dd className={`font-semibold ${coalitionClass}`}>{selected.coalition}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">Elevation</dt>
                <dd className="font-mono tabular-nums">
                  {selected.elevationFt.toLocaleString()} ft
                  {localSettings.units === 'METRIC' &&
                    ` (${Math.round(selected.elevationFt * 0.3048)} m)`}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">Runway heading</dt>
                <dd className="font-mono tabular-nums">{formatBearing(selected.runwayHdg)}°</dd>
              </div>
              {selected.tacan && (
                <div>
                  <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">TACAN</dt>
                  <dd className="font-mono">{selected.tacan}</dd>
                </div>
              )}
              <div className="col-span-2">
                <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Coordinates ({localSettings.coordinateFormat})
                </dt>
                <dd className="font-mono tabular-nums">
                  {formatCoordinates(selected.lat, selected.lon, localSettings.coordinateFormat)}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[11px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Bullseye BRAA ({localSettings.useMagnetic ? 'MAG' : 'TRUE'})
                </dt>
                <dd className="font-mono tabular-nums">
                  {formatBearing(braa.bearingDeg)} /{' '}
                  {localSettings.units === 'METRIC'
                    ? `${Math.round(braa.rangeNm * 1.852)} km`
                    : `${Math.round(braa.rangeNm)} NM`}
                </dd>
              </div>
            </dl>
          </section>
        )}
      </aside>

      {localSettings.mapLayer === 'maplibre-3d' ? (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center bg-slate-950 text-xs uppercase tracking-widest text-slate-300">
              Loading 3D terrain…
            </div>
          }
        >
          <MapLibreScope
            centerLat={viewport.centerLat}
            centerLon={viewport.centerLon}
            scaleNmPerScreen={viewport.scaleNm}
            bullseye={theater.bullseye}
            airbases={theater.airbases}
            watchZones={watchZones}
            annotations={annotations}
            selectedAnnotationId={selectedAnnotationId}
            tracks={[]}
            selectedTrackId={null}
            selectedTrackIds={EMPTY_SET}
            settings={localSettings}
            explorerMode
            selectedAirbaseId={selectedAirbaseId}
            onSelectTrack={noop}
            onSelectAirbase={onSelectAirbase}
            onViewportChange={(lat, lon, scale) =>
              onViewportChange({ centerLat: lat, centerLon: lon, scaleNm: scale })
            }
          />
        </Suspense>
      ) : (
      <RadarCanvas
        centerLat={viewport.centerLat}
        centerLon={viewport.centerLon}
        scaleNmPerScreen={viewport.scaleNm}
        magneticVarDeg={theater.magneticVarDeg}
        bullseye={theater.bullseye}
        coastlines={theater.coastlines}
        ridges={theater.ridges}
        airways={theater.airways}
        airbases={theater.airbases}
        watchZones={watchZones}
        annotations={annotations}
        selectedAnnotationId={selectedAnnotationId}
        onSelectAnnotation={onSelectAnnotation}
        onAddAnnotation={annHandlers.onAddAnnotation}
        onUpdateAnnotation={annHandlers.onUpdateAnnotation}
        tracks={[]}
        selectedTrackId={null}
        selectedTrackIds={EMPTY_SET}
        selectedWatchZoneId={null}
        watchBubbleShape="CIRCLE"
        braaPins={[]}
        settings={localSettings}
        toolMode={toolMode}
        onToolModeChange={onToolModeChange}
        onWatchBubbleShapeChange={noop}
        onSelectTrack={noop}
        onSelectWatchZone={noop}
        onAddBraaPin={noop}
        onAddWatchZone={noop}
        onUpdateWatchZone={noop}
        onViewportChange={(lat, lon, scale) =>
          onViewportChange({ centerLat: lat, centerLon: lon, scaleNm: scale })
        }
        onResetView={() =>
          onViewportChange({
            centerLat: theater.bullseye.lat,
            centerLon: theater.bullseye.lon,
            scaleNm: theater.defaultScaleNmPerScreen,
          })
        }
        explorerMode
        selectedAirbaseId={selectedAirbaseId}
        onSelectAirbase={onSelectAirbase}
      />
      )}
    </main>
  );
};
