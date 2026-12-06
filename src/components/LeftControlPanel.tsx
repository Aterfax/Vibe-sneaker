import React, { useMemo, useState } from 'react';
import { Eye, Layers, Map as MapIcon, Search, Shield, Trash2 } from 'lucide-react';
import {
  Coalition,
  DataBlockDensity,
  RadarTrack,
  ScopeSettings,
  TrackDomain,
  WatchZone,
} from '../types/gci';
import { computeBullseye, formatAltitude, formatSpeed } from '../utils/geo';
import { MAP_LAYERS } from '../utils/mapLayers';

interface LeftControlPanelProps {
  tracks: RadarTrack[];
  selectedTrackId: string | null;
  bullseye: { lat: number; lon: number };
  magneticVarDeg: number;
  settings: ScopeSettings;
  watchZones: WatchZone[];
  onSelectTrack: (id: string) => void;
  onToggleWatchTrack: (id: string) => void;
  onUpdateSettings: (patch: Partial<ScopeSettings>) => void;
  onToggleWatchZone: (id: string) => void;
  onDeleteWatchZone: (id: string) => void;
}

export const LeftControlPanel: React.FC<LeftControlPanelProps> = ({
  tracks,
  selectedTrackId,
  bullseye,
  magneticVarDeg,
  settings,
  watchZones,
  onSelectTrack,
  onToggleWatchTrack,
  onUpdateSettings,
  onToggleWatchZone,
  onDeleteWatchZone,
}) => {
  const [search, setSearch] = useState('');
  const [coalitionFilter, setCoalitionFilter] = useState<Coalition | 'ALL'>('ALL');
  const [domainFilter, setDomainFilter] = useState<TrackDomain | 'ALL'>('ALL');
  const [activeTab, setActiveTab] = useState<'TRACKS' | 'LAYERS'>('TRACKS');

  const filteredTracks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tracks
      .filter((t) => {
        if (coalitionFilter !== 'ALL' && t.coalition !== coalitionFilter) return false;
        if (domainFilter !== 'ALL' && t.domain !== domainFilter) return false;
        if (!q) return true;
        return (
          t.callsign.toLowerCase().includes(q) ||
          t.type.toLowerCase().includes(q) ||
          (t.pilot && t.pilot.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (a.watched && !b.watched) return -1;
        if (!a.watched && b.watched) return 1;
        if (a.coalition !== b.coalition) return a.coalition.localeCompare(b.coalition);
        return b.altitudeFt - a.altitudeFt;
      });
  }, [tracks, search, coalitionFilter, domainFilter]);

  const counts = useMemo(() => {
    let blue = 0;
    let red = 0;
    for (const t of tracks) {
      if (t.coalition === 'BLUE') blue++;
      else if (t.coalition === 'RED') red++;
    }
    return { total: tracks.length, blue, red };
  }, [tracks]);

  return (
    <aside className="hidden md:flex w-64 lg:w-72 h-full flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shrink-0 overflow-hidden">
      {/* Segmented Panel Tab */}
      <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('TRACKS')}
          className={`flex-1 py-1.5 px-3 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'TRACKS'
              ? 'bg-slate-900 text-white dark:bg-slate-800 dark:text-cyan-300'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          Contacts ({counts.total})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('LAYERS')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'LAYERS'
              ? 'bg-slate-900 text-white dark:bg-slate-800 dark:text-cyan-300'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Layers &amp; Zones</span>
        </button>
      </div>

      {activeTab === 'TRACKS' ? (
        <>
          {/* Search & Filters */}
          <div className="p-3 space-y-2.5 border-b border-slate-200 dark:border-slate-800">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter callsign, airframe..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center p-0.5 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                {(['ALL', 'BLUE', 'RED'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCoalitionFilter(c)}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      coalitionFilter === c
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {c === 'ALL' ? 'All' : c === 'BLUE' ? `BLU ${counts.blue}` : `RED ${counts.red}`}
                  </button>
                ))}
              </div>

              <div className="flex items-center p-0.5 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                {(['ALL', 'AIR', 'SEA'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDomainFilter(d)}
                    className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                      domainFilter === d
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {d === 'ALL' ? 'All' : d === 'AIR' ? 'Air' : 'Sea'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Track List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
            {filteredTracks.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No radar contacts match your current filter.
              </div>
            ) : (
              filteredTracks.map((trk) => {
                const isSelected = trk.id === selectedTrackId;
                const be = computeBullseye(
                  bullseye.lat,
                  bullseye.lon,
                  trk.lat,
                  trk.lon,
                  settings.useMagnetic ? magneticVarDeg : 0
                );
                const coalitionTone =
                  trk.coalition === 'BLUE'
                    ? 'text-[#005BBB] dark:text-[#38BDF8]'
                    : trk.coalition === 'RED'
                    ? 'text-[#C8102E] dark:text-[#FF4D4D]'
                    : 'text-[#15803D] dark:text-[#34D399]';

                return (
                  <div
                    key={trk.id}
                    onClick={() => onSelectTrack(trk.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectTrack(trk.id);
                      }
                    }}
                    className={`px-3 py-2.5 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-cyan-50/80 dark:bg-cyan-950/35'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`text-xs font-semibold truncate ${coalitionTone}`}>
                          {trk.callsign}
                        </span>
                        {(trk.groupSize ?? 1) > 1 && (
                          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            ×{trk.groupSize}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          BE {be.formatted}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleWatchTrack(trk.id);
                          }}
                          className={`p-1 rounded transition-colors ${
                            trk.watched
                              ? 'text-amber-500'
                              : 'text-slate-300 dark:text-slate-700 hover:text-slate-500 dark:hover:text-slate-400'
                          }`}
                          title={trk.watched ? 'Remove Watch Priority' : 'Watch Flight'}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      <span className="font-sans truncate max-w-[140px]">
                        {trk.type} · {trk.coalition === 'BLUE' ? 'BLUFOR' : trk.coalition === 'RED' ? 'REDFOR' : 'NEUTRAL'}
                      </span>
                      <span>
                        {trk.domain === 'GROUND'
                          ? `${trk.role} · GND`
                          : trk.domain === 'SEA'
                          ? `${Math.round(trk.speedKt)} kt`
                          : `${formatAltitude(trk.altitudeFt, settings.units)} · ${formatSpeed(
                              trk.speedKt,
                              settings.units
                            )}`}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        /* Layers & Watch Zones Tab */
        <div className="flex-1 overflow-y-auto p-3.5 space-y-5">
          {/* ESRI & Vector Map Layers */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <MapIcon className="w-3.5 h-3.5 text-cyan-500" />
                <span>Base Map Layer</span>
              </h3>
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                ESRI / Vector
              </span>
            </div>
            <div className="space-y-1">
              {MAP_LAYERS.map((layer) => {
                const active = settings.mapLayer === layer.id;
                return (
                  <button
                    key={layer.id}
                    type="button"
                    onClick={() => onUpdateSettings({ mapLayer: layer.id })}
                    className={`w-full text-left px-2.5 py-2 rounded border transition-colors flex items-center gap-2.5 ${
                      active
                        ? 'border-cyan-500 bg-cyan-50/70 dark:bg-cyan-950/30'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900/60'
                    }`}
                  >
                    <span
                      className="w-4 h-4 rounded-xs border border-slate-400/50 shrink-0"
                      style={{ backgroundColor: layer.swatchBg }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {layer.label}
                        </span>
                        <span className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400 shrink-0">
                          {layer.shade === 'theme' ? 'Auto' : layer.shade}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {layer.description}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {settings.mapLayer !== 'vector-radar' && (
              <div className="mt-2.5 px-1">
                <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                  <span>Basemap Opacity</span>
                  <span className="font-mono tabular-nums">{Math.round(settings.mapOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={25}
                  max={100}
                  step={5}
                  value={Math.round(settings.mapOpacity * 100)}
                  onChange={(e) => onUpdateSettings({ mapOpacity: Number(e.target.value) / 100 })}
                  className="w-full accent-cyan-500 cursor-pointer"
                  aria-label="Basemap Opacity"
                />
              </div>
            )}
          </div>

          {/* Force Symbology Reference */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
              DCS Force Color Key
            </h3>
            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              <div className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#005BBB] dark:bg-[#38BDF8] shrink-0" />
                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">BLUFOR</span>
              </div>
              <div className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rotate-45 bg-[#C8102E] dark:bg-[#FF4D4D] shrink-0" />
                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">REDFOR</span>
              </div>
              <div className="px-2 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 bg-[#15803D] dark:bg-[#34D399] shrink-0" />
                <span className="font-medium text-slate-800 dark:text-slate-200 truncate">Neutral</span>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2.5">
              Scope Overlays
            </h3>
            <div className="space-y-1.5">
              {(
                [
                  ['showBullseyeGrid', 'Bullseye Azimuth Radials'],
                  ['showRangeRings', 'Concentric Range Rings'],
                  ['showThreatRings', 'Track Warning / Threat Rings (WR/TR)'],
                  ['showAirbases', 'Airbases & Runway Headings'],
                  ['showTerrain', 'Coastlines, Ridges & Airways'],
                  ['showTrails', 'Track Breadcrumb Trails'],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center justify-between py-1.5 px-2 rounded hover:bg-slate-50 dark:hover:bg-slate-900/60 cursor-pointer text-xs text-slate-700 dark:text-slate-300"
                >
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={settings[key]}
                    onChange={(e) => onUpdateSettings({ [key]: e.target.checked })}
                    className="accent-cyan-500 rounded"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 mb-2">
              Data Block Density
            </h3>
            <div className="grid grid-cols-3 gap-1 p-1 rounded bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              {(['FULL', 'COMPACT', 'MINIMAL'] as DataBlockDensity[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onUpdateSettings({ dataBlockDensity: d })}
                  className={`py-1 text-[11px] font-medium rounded transition-colors ${
                    settings.dataBlockDensity === d
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {d === 'FULL' ? 'Full' : d === 'COMPACT' ? 'Compact' : 'Minimal'}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-amber-500" />
                <span>Watch Bubbles ({watchZones.length})</span>
              </h3>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-2.5">
              Use the Watch Bubble tool on the scope to place new perimeter warning rings.
            </p>
            <div className="space-y-2">
              {watchZones.length === 0 ? (
                <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
                  No active watch bubbles.
                </div>
              ) : (
                watchZones.map((wz) => (
                  <div
                    key={wz.id}
                    className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                        {wz.label}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {wz.radiusNm} NM · {wz.breachedIds.length > 0 ? `${wz.breachedIds.length} BREACH` : 'Clear'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <input
                        type="checkbox"
                        checked={wz.enabled}
                        onChange={() => onToggleWatchZone(wz.id)}
                        className="accent-amber-500"
                        title="Toggle Watch Bubble"
                      />
                      <button
                        type="button"
                        onClick={() => onDeleteWatchZone(wz.id)}
                        className="p-1 text-slate-400 hover:text-rose-500"
                        title="Delete Watch Bubble"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
