import React, { useState } from 'react';
import {
  Check,
  Copy,
  Crosshair,
  Fuel,
  Navigation,
  Trash2,
  X,
} from 'lucide-react';
import {
  BraaPin,
  RadarTrack,
  ScopeSettings,
  TacticalEvent,
  TrackProximityAlert,
  TrackRadiusConfig,
  TagProfile,
} from '../types/gci';
import {
  computeBraa,
  computeBullseye,
  distanceNm,
  formatAltitude,
  formatBearing,
  formatBrevityCall,
  formatDistance,
  formatDuration,
  formatSpeed,
} from '../utils/geo';
import { formatCoordinates, formatDDM, formatDMS, formatMGRS } from '../utils/coords';
import { normalizeTag, normalizeTags, profileRadiiForTags } from '../utils/profiles';
import { BulkTagBar } from './BulkTagBar';

interface RightInspectorPanelProps {
  tracks: RadarTrack[];
  selectedTrack: RadarTrack | null;
  bullseye: { lat: number; lon: number };
  magneticVarDeg: number;
  settings: ScopeSettings;
  braaPins: BraaPin[];
  events: TacticalEvent[];
  trackAlerts: TrackProximityAlert[];
  onAddBraaPin: (pin: Omit<BraaPin, 'id'>) => void;
  onRemoveBraaPin: (id: string) => void;
  onClearBraaPins: () => void;
  onClearEvents: () => void;
  onSelectTrack: (id: string) => void;
  onUpdateTrackRadii: (trackId: string, radii: TrackRadiusConfig) => void;
  selectedTrackTags: string[];
  selectedTypeTags: string[];
  typeTrackCount: number;
  onSetTypeTags: (type: string, tags: string[]) => void;
  selectedCount: number;
  commonSelectedTags: string[];
  onBulkAddTag: (tag: string) => void;
  onBulkRemoveTag: (tag: string) => void;
  onApplyProfileToSelected: (profile: TagProfile) => void;
  onClearSelection: () => void;
  profiles: TagProfile[];
  manualRadii?: TrackRadiusConfig;
  onSetTrackTags: (trackId: string, tags: string[]) => void;
}

export const RightInspectorPanel: React.FC<RightInspectorPanelProps> = ({
  tracks,
  selectedTrack,
  bullseye,
  magneticVarDeg,
  settings,
  braaPins,
  events,
  trackAlerts,
  onAddBraaPin,
  onRemoveBraaPin,
  onClearBraaPins,
  onClearEvents,
  onSelectTrack,
  onUpdateTrackRadii,
  selectedTrackTags,
  selectedTypeTags,
  typeTrackCount,
  onSetTypeTags,
  selectedCount,
  commonSelectedTags,
  onBulkAddTag,
  onBulkRemoveTag,
  onApplyProfileToSelected,
  onClearSelection,
  profiles,
  manualRadii,
  onSetTrackTags,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [typeTagInput, setTypeTagInput] = useState('');

  const copyText = (id: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    });
  };

  const handleBogeyDope = () => {
    if (!selectedTrack) return;
    const hostiles = tracks.filter(
      (t) => t.coalition !== selectedTrack.coalition && t.coalition !== 'NEUTRAL' && t.domain === 'AIR'
    );
    if (hostiles.length === 0) return;

    let closest = hostiles[0];
    let minD = distanceNm(selectedTrack.lat, selectedTrack.lon, closest.lat, closest.lon);
    for (let i = 1; i < hostiles.length; i++) {
      const d = distanceNm(selectedTrack.lat, selectedTrack.lon, hostiles[i].lat, hostiles[i].lon);
      if (d < minD) {
        minD = d;
        closest = hostiles[i];
      }
    }

    onAddBraaPin({
      fromTrackId: selectedTrack.id,
      fromLat: selectedTrack.lat,
      fromLon: selectedTrack.lon,
      fromLabel: selectedTrack.callsign,
      toTrackId: closest.id,
      toLat: closest.lat,
      toLon: closest.lon,
      toLabel: closest.callsign,
    });
  };

  const handleTankerVector = () => {
    if (!selectedTrack) return;
    const tankers = tracks.filter(
      (t) => t.coalition === selectedTrack.coalition && t.role === 'TANKER' && t.id !== selectedTrack.id
    );
    if (tankers.length === 0) return;

    let closest = tankers[0];
    let minD = distanceNm(selectedTrack.lat, selectedTrack.lon, closest.lat, closest.lon);
    for (let i = 1; i < tankers.length; i++) {
      const d = distanceNm(selectedTrack.lat, selectedTrack.lon, tankers[i].lat, tankers[i].lon);
      if (d < minD) {
        minD = d;
        closest = tankers[i];
      }
    }

    onAddBraaPin({
      fromTrackId: selectedTrack.id,
      fromLat: selectedTrack.lat,
      fromLon: selectedTrack.lon,
      fromLabel: selectedTrack.callsign,
      toTrackId: closest.id,
      toLat: closest.lat,
      toLon: closest.lon,
      toLabel: closest.callsign,
    });
  };

  const airTracks = tracks.filter((t) => t.domain === 'AIR');
  const maxChartAlt = 45000;

  return (
    <aside data-tour="inspector" className="flex w-72 xl:w-[340px] max-w-[85vw] h-full flex-col border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shrink-0 overflow-y-auto">
      {/* Bulk tagging for a multi-selection */}
      {selectedCount > 1 && (
        <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 bg-cyan-50/60 dark:bg-cyan-950/20">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
            Bulk tag selection
          </div>
          <BulkTagBar
            selectedCount={selectedCount}
            commonTags={commonSelectedTags}
            profiles={profiles}
            onAddTag={onBulkAddTag}
            onRemoveTag={onBulkRemoveTag}
            onApplyProfile={onApplyProfileToSelected}
            onClearSelection={onClearSelection}
          />
          <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1.5">
            Inspector below shows the primary (last clicked) track.
          </p>
        </div>
      )}

      {/* Section 1: Selected Contact Telemetry */}
      <div className="p-3.5 border-b border-slate-200 dark:border-slate-800">
        {selectedTrack ? (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h2
                    className={`text-sm font-bold ${
                      selectedTrack.coalition === 'BLUE'
                        ? 'text-[#005BBB] dark:text-[#38BDF8]'
                        : selectedTrack.coalition === 'RED'
                        ? 'text-[#C8102E] dark:text-[#FF4D4D]'
                        : 'text-[#15803D] dark:text-[#34D399]'
                    }`}
                  >
                    {selectedTrack.callsign}
                  </h2>
                  <span className="text-xs text-slate-400 dark:text-slate-500">·</span>
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    {selectedTrack.coalition === 'BLUE'
                      ? 'BLUFOR'
                      : selectedTrack.coalition === 'RED'
                      ? 'REDFOR'
                      : 'NEUTRAL'}{' '}
                    {selectedTrack.role}
                  </span>
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedTrack.type}
                  {selectedTrack.pilot ? ` · ${selectedTrack.pilot}` : ''}
                </div>
              </div>
              {selectedTrack.squawk && (
                <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  SQK {selectedTrack.squawk}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 pt-1 font-mono tabular-nums">
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] font-sans uppercase text-slate-500 dark:text-slate-400">
                  Altitude
                </div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatAltitude(selectedTrack.altitudeFt, settings.units)}
                </div>
              </div>
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] font-sans uppercase text-slate-500 dark:text-slate-400">
                  Speed
                </div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatSpeed(selectedTrack.speedKt, settings.units)}
                </div>
              </div>
              <div className="p-2 rounded bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] font-sans uppercase text-slate-500 dark:text-slate-400">
                  Heading
                </div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatBearing(
                    settings.useMagnetic
                      ? selectedTrack.headingDeg - magneticVarDeg
                      : selectedTrack.headingDeg
                  )}
                  ° {settings.useMagnetic ? 'M' : 'T'}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>
                BE{' '}
                {
                  computeBullseye(
                    bullseye.lat,
                    bullseye.lon,
                    selectedTrack.lat,
                    selectedTrack.lon,
                    settings.useMagnetic ? magneticVarDeg : 0
                  ).formatted
                }
              </span>
              {selectedTrack.fuelPct !== undefined && (
                <span>FUEL {Math.round(selectedTrack.fuelPct)}%</span>
              )}
              <span>{formatCoordinates(selectedTrack.lat, selectedTrack.lon, settings.coordinateFormat)}</span>
            </div>

            {/* Detailed coordinates in every format */}
            <div className="grid grid-cols-[3rem_1fr] gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span className="font-semibold">DDM</span>
              <span className="select-text">{formatDDM(selectedTrack.lat, selectedTrack.lon)}</span>
              <span className="font-semibold">DMS</span>
              <span className="select-text">{formatDMS(selectedTrack.lat, selectedTrack.lon)}</span>
              <span className="font-semibold">MGRS</span>
              <span className="select-text">{formatMGRS(selectedTrack.lat, selectedTrack.lon)}</span>
            </div>

            {/* GCI Quick Actions */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleBogeyDope}
                className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-semibold rounded bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors whitespace-nowrap"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>Bogey Dope</span>
              </button>
              {selectedTrack.coalition === 'BLUE' && selectedTrack.role !== 'TANKER' && (
                <button
                  type="button"
                  onClick={handleTankerVector}
                  className="flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                >
                  <Fuel className="w-3.5 h-3.5" />
                  <span>Tanker</span>
                </button>
              )}
            </div>

            {/* Entity tags (drive tag-profile radii; search with @tag) */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Tags
              </span>
              <div className="flex flex-wrap gap-1">
                {selectedTrackTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950 border border-cyan-200 dark:border-cyan-800 text-[11px] font-mono text-cyan-700 dark:text-cyan-300"
                  >
                    @{tag}
                    <button
                      type="button"
                      onClick={() =>
                        onSetTrackTags(
                          selectedTrack.id,
                          selectedTrackTags.filter((t) => t !== tag)
                        )
                      }
                      aria-label={`Remove tag ${tag}`}
                      className="text-cyan-400 hover:text-rose-500"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const tag = normalizeTag(tagInput);
                      if (tag) onSetTrackTags(selectedTrack.id, [...selectedTrackTags, tag]);
                      setTagInput('');
                    }
                  }}
                  placeholder="add tag + Enter"
                  aria-label="Add tag"
                  className="w-28 px-1.5 py-0.5 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              {profiles.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    Apply profile:
                  </span>
                  {profiles.map((profile) => (
                    <button
                      key={profile.id}
                      type="button"
                      onClick={() =>
                        onSetTrackTags(selectedTrack.id, [
                          ...selectedTrackTags,
                          ...profile.tags,
                        ])
                      }
                      aria-label={`Apply profile ${profile.name} to ${selectedTrack.callsign}`}
                      title={`Add ${profile.tags.map((t) => `@${t}`).join(' ') || 'no tags'}`}
                      className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      {profile.name}
                    </button>
                  ))}
                </div>
              )}
              {(() => {
                const fromProfile = profileRadiiForTags(
                  normalizeTags([...selectedTrackTags, ...selectedTypeTags]),
                  profiles
                );
                if (!fromProfile.warningRadiusNm && !fromProfile.threatRadiusNm) return null;
                return (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    Profile rings:
                    {fromProfile.warningRadiusNm ? ` WR ${fromProfile.warningRadiusNm} NM` : ''}
                    {fromProfile.threatRadiusNm ? ` TR ${fromProfile.threatRadiusNm} NM` : ''}
                    {' '}(manual rings below override)
                  </div>
                );
              })()}
            </div>

            {/* Type tags: apply to every track of this type, present and future */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Type tags — all {selectedTrack.type}
                {typeTrackCount > 0 ? ` (${typeTrackCount} present)` : ''}
              </span>
              <div className="flex flex-wrap gap-1">
                {selectedTypeTags.map((tag) => (
                  <span
                    key={tag}
                    title={`Type tag: every ${selectedTrack.type} carries @${tag}`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-dashed border-cyan-300 dark:border-cyan-700 text-[11px] font-mono text-cyan-700 dark:text-cyan-300"
                  >
                    @{tag}
                    <button
                      type="button"
                      onClick={() =>
                        onSetTypeTags(
                          selectedTrack.type,
                          selectedTypeTags.filter((t) => t !== tag)
                        )
                      }
                      aria-label={`Remove type tag ${tag}`}
                      className="text-cyan-400 hover:text-rose-500"
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  value={typeTagInput}
                  onChange={(e) => setTypeTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const tag = normalizeTag(typeTagInput);
                      if (tag) onSetTypeTags(selectedTrack.type, [...selectedTypeTags, tag]);
                      setTypeTagInput('');
                    }
                  }}
                  placeholder="tag type + Enter"
                  aria-label="Add type tag"
                  className="w-32 px-1.5 py-0.5 text-[11px] font-mono rounded border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Dashed tags come from the type rule and drive profile rings and @tag search
                for every {selectedTrack.type}.
              </p>
            </div>

            {/* Per-Track Warning / Threat Rings (WR / TR) */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  Proximity Rings (WR / TR)
                </span>
                {(manualRadii?.warningRadiusNm || manualRadii?.threatRadiusNm) && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateTrackRadii(selectedTrack.id, {
                        warningRadiusNm: undefined,
                        threatRadiusNm: undefined,
                      })
                    }
                    className="text-[11px] text-slate-500 hover:text-rose-500"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="block text-[10px] font-mono text-amber-600 dark:text-amber-400 mb-0.5">
                    WR Warning (NM)
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={300}
                    step={1}
                    value={manualRadii?.warningRadiusNm ?? ''}
                    placeholder="0"
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      onUpdateTrackRadii(selectedTrack.id, {
                        warningRadiusNm: Number.isFinite(val) && val > 0 ? Math.min(300, val) : undefined,
                        threatRadiusNm: manualRadii?.threatRadiusNm,
                      });
                    }}
                    className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
                  />
                </label>
                <label className="block">
                  <span className="block text-[10px] font-mono text-rose-600 dark:text-rose-400 mb-0.5">
                    TR Threat (NM)
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={300}
                    step={1}
                    value={manualRadii?.threatRadiusNm ?? ''}
                    placeholder="0"
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      onUpdateTrackRadii(selectedTrack.id, {
                        warningRadiusNm: manualRadii?.warningRadiusNm,
                        threatRadiusNm: Number.isFinite(val) && val > 0 ? Math.min(300, val) : undefined,
                      });
                    }}
                    className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </label>
              </div>

              {(() => {
                const related = trackAlerts.filter(
                  (a) =>
                    a.protectedTrackId === selectedTrack.id || a.intruderTrackId === selectedTrack.id
                );
                if (related.length === 0) return null;
                return (
                  <div className="space-y-1 pt-0.5">
                    {related.map((al) => {
                      const targetId =
                        al.protectedTrackId === selectedTrack.id
                          ? al.intruderTrackId
                          : al.protectedTrackId;
                      const otherCallsign =
                        al.protectedTrackId === selectedTrack.id
                          ? al.intruderCallsign
                          : al.protectedCallsign;
                      return (
                        <button
                          key={al.id}
                          type="button"
                          onClick={() => onSelectTrack(targetId)}
                          className={`w-full text-left px-2 py-1 rounded border text-[11px] font-mono flex items-center justify-between gap-2 transition-colors ${
                            al.severity === 'THREAT'
                              ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                              : 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <span className="truncate font-semibold">
                            {al.severity}: {otherCallsign}
                          </span>
                          <span className="shrink-0">
                            {formatBearing(al.bearingDeg)}° / {al.rangeNm.toFixed(1)} NM
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </div>
        ) : (
          <div className="py-3 text-xs text-slate-500 dark:text-slate-400">
            Select any radar contact on the scope or roster to inspect telemetry and request Bogey Dope vectors.
          </div>
        )}
      </div>

      {/* Section 2: Active BRAA Vectors & Intercepts */}
      <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <Navigation className="w-3.5 h-3.5 text-amber-500" />
            <span>Active BRAA Vectors ({braaPins.length})</span>
          </h3>
          {braaPins.length > 0 && (
            <button
              type="button"
              onClick={onClearBraaPins}
              className="text-[11px] text-slate-500 hover:text-rose-500 transition-colors"
            >
              Clear All
            </button>
          )}
        </div>

        {braaPins.length === 0 ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Right-click and drag between any two flights or points on the scope to compute live BRAA, aspect, closure, and intercept heading.
          </p>
        ) : (
          <div className="space-y-2">
            {braaPins.map((pin) => {
              const fromT = pin.fromTrackId ? tracks.find((t) => t.id === pin.fromTrackId) : undefined;
              const toT = pin.toTrackId ? tracks.find((t) => t.id === pin.toTrackId) : undefined;
              const fromLat = fromT ? fromT.lat : pin.fromLat;
              const fromLon = fromT ? fromT.lon : pin.fromLon;
              const toLat = toT ? toT.lat : pin.toLat;
              const toLon = toT ? toT.lon : pin.toLon;

              const braa = computeBraa(fromLat, fromLon, toLat, toLon, toT, fromT, magneticVarDeg);
              const brg = formatBearing(settings.useMagnetic ? braa.bearingMagDeg : braa.bearingTrueDeg);
              const brevity = toT
                ? formatBrevityCall(pin.fromLabel, braa, toT, settings.useMagnetic)
                : `${pin.fromLabel}, BRAA ${brg} / ${Math.round(braa.rangeNm)} NM`;

              return (
                <div
                  key={pin.id}
                  className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {pin.fromLabel} → {pin.toLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveBraaPin(pin.id)}
                      className="text-slate-400 hover:text-rose-500"
                      aria-label="Remove BRAA vector"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <div>BRG {brg}° / {formatDistance(braa.rangeNm, settings.units)}</div>
                    <div>
                      ALT {toT ? formatAltitude(toT.altitudeFt, settings.units) : 'GND'}
                    </div>
                    <div>
                      ASP{' '}
                      <span
                        className={
                          braa.aspectLabel === 'HOT'
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {braa.aspectLabel}
                      </span>
                    </div>
                    <div>
                      Vc {braa.closureKt !== null ? `${braa.closureKt > 0 ? '+' : ''}${braa.closureKt} kt` : '—'}
                    </div>
                    {braa.interceptHeadingDeg !== null ? (
                      <div>CUT {formatBearing(braa.interceptHeadingDeg)}°</div>
                    ) : (
                      fromT && <div className="text-rose-500 font-semibold">NO INTERCEPT</div>
                    )}
                    {braa.ttgSeconds !== null && (
                      <div>TTG {formatDuration(braa.ttgSeconds)}</div>
                    )}
                  </div>

                  <div className="pt-1 flex items-center justify-between gap-2 border-t border-slate-200 dark:border-slate-800">
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {brevity}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText(pin.id, brevity)}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-800 dark:text-slate-200 shrink-0"
                    >
                      {copiedId === pin.id ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-500" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy Call</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 3: Vertical Altitude Separation Profile */}
      <div className="p-3.5 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Vertical Airspace Stack
          </h3>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            0 – FL450
          </span>
        </div>
        <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#070B11] p-2">
          <svg viewBox="0 0 280 110" className="w-full h-28 overflow-visible">
            {[40000, 30000, 20000, 10000].map((alt) => {
              const y = 100 - (alt / maxChartAlt) * 90;
              return (
                <g key={alt}>
                  <line
                    x1={32}
                    y1={y}
                    x2={274}
                    y2={y}
                    stroke="currentColor"
                    className="text-slate-200 dark:text-slate-800"
                    strokeDasharray="2 3"
                  />
                  <text
                    x={0}
                    y={y + 3}
                    className="fill-slate-400 dark:fill-slate-500 text-[8px] font-mono"
                  >
                    FL{alt / 100}
                  </text>
                </g>
              );
            })}

            {airTracks.map((trk, idx) => {
              const y = Math.max(8, Math.min(102, 100 - (trk.altitudeFt / maxChartAlt) * 90));
              const x = 42 + ((idx * 37) % 218);
              const isSelected = trk.id === selectedTrack?.id;
              const fill =
                trk.coalition === 'BLUE'
                  ? '#38BDF8'
                  : trk.coalition === 'RED'
                  ? '#FF4D4D'
                  : '#34D399';
              return (
                <g
                  key={trk.id}
                  onClick={() => onSelectTrack(trk.id)}
                  className="cursor-pointer"
                >
                  {isSelected && (
                    <circle cx={x} cy={y} r={6} fill="none" stroke="#FBBF24" strokeWidth={1.5} />
                  )}
                  <circle cx={x} cy={y} r={3} fill={fill} />
                  <text
                    x={x + 5}
                    y={y + 3}
                    className="fill-slate-600 dark:fill-slate-300 text-[8px] font-mono"
                  >
                    {trk.callsign.split(' ')[0]}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Section 4: Tactical Event Log */}
      <div className="p-3.5 flex-1 flex flex-col min-h-[160px]">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Tactical Event Log
          </h3>
          {events.length > 0 && (
            <button
              type="button"
              onClick={onClearEvents}
              className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-500"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto space-y-1.5">
          {events.length === 0 ? (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              No watch-zone or WR/TR proximity alerts logged yet.
            </div>
          ) : (
            events.map((ev) => (
              <div
                key={ev.id}
                onClick={() => ev.trackId && onSelectTrack(ev.trackId)}
                className={`p-2 rounded border text-[11px] cursor-pointer transition-colors ${
                  ev.severity === 'CRITICAL'
                    ? 'border-rose-300 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200'
                    : ev.severity === 'WARN'
                    ? 'border-amber-300 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[10px] opacity-75 mb-0.5">
                  <span>{ev.severity}</span>
                  <span>{ev.zuluTime}</span>
                </div>
                <div>{ev.message}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </aside>
  );
};
