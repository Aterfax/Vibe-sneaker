import React, { useMemo, useState } from 'react';
import { LocateFixed, ShieldAlert } from 'lucide-react';
import { RadarTrack, ScopeSettings, TrackProximityAlert, WatchZone } from '../types/gci';
import { computeBraa, formatAltitude, formatBearing, formatDistance } from '../utils/geo';

interface ThreatMatrixViewProps {
  tracks: RadarTrack[];
  trackAlerts: TrackProximityAlert[];
  watchZones: WatchZone[];
  magneticVarDeg: number;
  settings: ScopeSettings;
  onFocusLocation: (lat: number, lon: number, trackId?: string) => void;
}

type HostileDomainFilter = 'ALL' | 'AIR' | 'SURFACE';

export const ThreatMatrixView: React.FC<ThreatMatrixViewProps> = ({
  tracks,
  trackAlerts,
  watchZones,
  magneticVarDeg,
  settings,
  onFocusLocation,
}) => {
  const [domainFilter, setDomainFilter] = useState<HostileDomainFilter>('ALL');

  const hostileTracks = useMemo(() => {
    return tracks.filter((t) => {
      if (t.coalition !== 'RED') return false;
      if (domainFilter === 'AIR') return t.domain === 'AIR';
      if (domainFilter === 'SURFACE') return t.domain === 'GROUND' || t.domain === 'SEA';
      return true;
    });
  }, [tracks, domainFilter]);

  const blueAssets = useMemo(
    () =>
      tracks.filter(
        (t) =>
          t.coalition === 'BLUE' &&
          (t.domain === 'AIR' || t.role === 'SAM' || t.role === 'SHIP')
      ),
    [tracks]
  );

  // Build closest threat pairings for every hostile unit
  const interceptPairs = useMemo(() => {
    return hostileTracks
      .map((hostile) => {
        let closestFriendly: RadarTrack | null = null;
        let minRange = Infinity;
        for (const friendly of blueAssets) {
          const b = computeBraa(
            friendly.lat,
            friendly.lon,
            hostile.lat,
            hostile.lon,
            hostile,
            friendly,
            magneticVarDeg
          );
          if (b.rangeNm < minRange) {
            minRange = b.rangeNm;
            closestFriendly = friendly;
          }
        }
        const braa = closestFriendly
          ? computeBraa(
              closestFriendly.lat,
              closestFriendly.lon,
              hostile.lat,
              hostile.lon,
              hostile,
              closestFriendly,
              magneticVarDeg
            )
          : null;

        return { hostile, closestFriendly, braa };
      })
      .sort((a, b) => {
        const ra = a.braa?.rangeNm ?? Infinity;
        const rb = b.braa?.rangeNm ?? Infinity;
        return ra - rb;
      });
  }, [hostileTracks, blueAssets, magneticVarDeg]);

  return (
    <div className="flex-1 overflow-auto p-6 bg-slate-50 dark:bg-[#070B11]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Threat Matrix &amp; Proximity Ring Alerts (WR / TR)
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Hostile unit roster by unit name, per-track Warning/Threat Radius (WR/TR) alerts, and Watch Bubble breach monitoring.
            </p>
          </div>

          <div className="flex items-center p-0.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            {(
              [
                ['ALL', 'All Hostiles'],
                ['AIR', 'Airborne'],
                ['SURFACE', 'SAM / Ground / Sea'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDomainFilter(key)}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                  domainFilter === key
                    ? 'bg-slate-900 text-white dark:bg-slate-700'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Hostile Intercept Proximity */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              REDFOR Unit Proximity Matrix
            </h2>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {hostileTracks.length} Hostile Units
            </span>
          </div>

          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50">
                <th className="py-2.5 px-4">Unit Name</th>
                <th className="py-2.5 px-3">Platform / Role</th>
                <th className="py-2.5 px-3">Nearest BLUFOR Unit</th>
                <th className="py-2.5 px-3 text-right">BRAA Bearing / Range</th>
                <th className="py-2.5 px-3 text-right">Altitude</th>
                <th className="py-2.5 px-3">Aspect</th>
                <th className="py-2.5 px-3 text-right">Closure Vc</th>
                <th className="py-2.5 px-4 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {interceptPairs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-500">
                    No active hostile units detected for this filter.
                  </td>
                </tr>
              ) : (
                interceptPairs.map(({ hostile, closestFriendly, braa }) => (
                  <tr key={hostile.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                    <td className="py-2.5 px-4 font-semibold text-[#C8102E] dark:text-[#FF4D4D]">
                      {hostile.callsign}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                      {hostile.type}
                      <span className="text-slate-400 mx-1">·</span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {hostile.role}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-medium text-[#005BBB] dark:text-[#38BDF8]">
                      {closestFriendly ? closestFriendly.callsign : 'None'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {braa
                        ? `${formatBearing(
                            settings.useMagnetic ? braa.bearingMagDeg : braa.bearingTrueDeg
                          )}° / ${formatDistance(braa.rangeNm, settings.units)}`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {hostile.domain === 'GROUND'
                        ? 'GND'
                        : hostile.domain === 'SEA'
                        ? 'SEA'
                        : formatAltitude(hostile.altitudeFt, settings.units)}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold">
                      {hostile.domain === 'AIR' && braa ? (
                        <span
                          className={
                            braa.aspectLabel === 'HOT'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }
                        >
                          {braa.aspectLabel}
                        </span>
                      ) : (
                        'STATIC'
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {braa && braa.closureKt !== null
                        ? `${braa.closureKt > 0 ? '+' : ''}${braa.closureKt} kt`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onFocusLocation(hostile.lat, hostile.lon, hostile.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                      >
                        <LocateFixed className="w-3 h-3" />
                        <span>Scope</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Track WR/TR Proximity Alerts + Watch Bubbles */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Track Warning &amp; Threat Alerts (WR / TR)
              </h2>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {trackAlerts.length} Active
              </span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {trackAlerts.length === 0 ? (
                <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                  {(() => {
                    const guarded = tracks.filter(
                      (t) => (t.warningRadiusNm ?? 0) > 0 || (t.threatRadiusNm ?? 0) > 0
                    );
                    if (guarded.length === 0) {
                      return 'No tracks currently have WR or TR rings assigned. Select any track on the scope to configure WR / TR rings in NM.';
                    }
                    return `All clear across ${guarded.length} guarded track(s) (${guarded
                      .map((g) => `${g.callsign}: WR ${g.warningRadiusNm ?? 0} / TR ${g.threatRadiusNm ?? 0} NM`)
                      .join(', ')}).`;
                  })()}
                </div>
              ) : (
                trackAlerts.map((alert) => {
                  const intruder = tracks.find((t) => t.id === alert.intruderTrackId);
                  return (
                    <div
                      key={alert.id}
                      className="px-4 py-3 flex items-center justify-between gap-4 text-xs"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono font-bold ${
                              alert.severity === 'THREAT'
                                ? 'text-[#C8102E] dark:text-[#FF4D4D]'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {alert.severity}
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {alert.intruderCallsign} → {alert.protectedCallsign}
                          </span>
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                          {alert.intruderType} inside {alert.severity === 'THREAT' ? 'Threat Radius (TR)' : 'Warning Radius (WR)'}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                        <div className="text-right">
                          <div className="text-slate-900 dark:text-slate-100 font-semibold">
                            {formatBearing(alert.bearingDeg)}° / {formatDistance(alert.rangeNm, settings.units)}
                          </div>
                        </div>
                        {intruder && (
                          <button
                            type="button"
                            onClick={() => onFocusLocation(intruder.lat, intruder.lon, intruder.id)}
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title="Focus Intruder on Scope"
                          >
                            <LocateFixed className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-500" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Active Watch Bubbles
              </h2>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {watchZones.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No watch bubbles configured. Switch to the Radar Scope and click &ldquo;Watch Bubble&rdquo; to place a Circle or Rectangle zone.
                </div>
              ) : (
                watchZones.map((wz) => {
                  const breachingUnits = wz.breachedIds
                    .map((id) => tracks.find((t) => t.id === id))
                    .filter((t): t is RadarTrack => Boolean(t));
                  const geomLabel =
                    wz.shape === 'RECTANGLE'
                      ? `Rect ${Math.round(wz.widthNm)}×${Math.round(wz.heightNm)} NM @ ${formatBearing(wz.angleDeg)}°`
                      : `Circle R ${Math.round(wz.radiusNm)} NM`;

                  return (
                    <div
                      key={wz.id}
                      className="px-4 py-3 flex items-start justify-between gap-4 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {wz.label}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                          {geomLabel} · Filter {wz.watchCoalition === 'BLUE' ? 'BLUFOR' : wz.watchCoalition === 'RED' ? 'REDFOR' : 'ALL'}
                        </div>
                        {breachingUnits.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {breachingUnits.map((u) => (
                              <button
                                key={u.id}
                                type="button"
                                onClick={() => onFocusLocation(u.lat, u.lon, u.id)}
                                className="px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 font-mono text-[11px] font-semibold hover:bg-rose-100 dark:hover:bg-rose-900/60"
                                title={`Focus ${u.callsign} (${u.type})`}
                              >
                                {u.callsign}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className={`font-mono font-semibold ${
                            wz.breachedIds.length > 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {wz.breachedIds.length > 0
                            ? `BREACHED (${wz.breachedIds.length})`
                            : 'CLEAR'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onFocusLocation(wz.lat, wz.lon)}
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          title="Center on Watch Zone"
                        >
                          <LocateFixed className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
