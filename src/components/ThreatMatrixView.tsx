import React from 'react';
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

export const ThreatMatrixView: React.FC<ThreatMatrixViewProps> = ({
  tracks,
  trackAlerts,
  watchZones,
  magneticVarDeg,
  settings,
  onFocusLocation,
}) => {
  const redAir = tracks.filter((t) => t.coalition === 'RED' && t.domain === 'AIR');
  const blueAssets = tracks.filter(
    (t) => t.coalition === 'BLUE' && (t.role === 'AWACS' || t.role === 'TANKER' || t.role === 'FIGHTER')
  );

  // Build closest threat pairings
  const interceptPairs = redAir.map((bandit) => {
    let closestFriendly: RadarTrack | null = null;
    let minRange = Infinity;
    for (const friendly of blueAssets) {
      const b = computeBraa(friendly.lat, friendly.lon, bandit.lat, bandit.lon, bandit, friendly, magneticVarDeg);
      if (b.rangeNm < minRange) {
        minRange = b.rangeNm;
        closestFriendly = friendly;
      }
    }
    const braa = closestFriendly
      ? computeBraa(
          closestFriendly.lat,
          closestFriendly.lon,
          bandit.lat,
          bandit.lon,
          bandit,
          closestFriendly,
          magneticVarDeg
        )
      : null;

    return { bandit, closestFriendly, braa };
  });

  return (
    <div className="flex-1 overflow-auto p-6 bg-slate-50 dark:bg-[#070B11]">
      <div className="max-w-6xl mx-auto space-y-6">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Threat Matrix &amp; Proximity Ring Alerts (WR / TR)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Per-track Warning Radius (WR) &amp; Threat Radius (TR) alerts, watch bubble status, and opposing-force intercept geometry.
          </p>
        </div>

        {/* Hostile Intercept Proximity */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Airborne Hostile Proximity Matrix
            </h2>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {redAir.length} Hostile Air Tracks
            </span>
          </div>

          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50">
                <th className="py-2.5 px-4">Hostile Flight</th>
                <th className="py-2.5 px-3">Platform</th>
                <th className="py-2.5 px-3">Nearest BLUFOR Asset</th>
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
                    No active hostile air tracks detected.
                  </td>
                </tr>
              ) : (
                interceptPairs.map(({ bandit, closestFriendly, braa }) => (
                  <tr key={bandit.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                    <td className="py-2.5 px-4 font-semibold text-[#C8102E] dark:text-[#FF4D4D]">
                      {bandit.callsign}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{bandit.type}</td>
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
                      {formatAltitude(bandit.altitudeFt, settings.units)}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold">
                      {braa ? (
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
                        '—'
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
                        onClick={() => onFocusLocation(bandit.lat, bandit.lon, bandit.id)}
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
                  No watch bubbles configured. Switch to the Radar Scope and click &ldquo;Watch Bubble&rdquo; to place one.
                </div>
              ) : (
                watchZones.map((wz) => (
                  <div
                    key={wz.id}
                    className="px-4 py-3 flex items-center justify-between gap-4 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {wz.label}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                        Radius {wz.radiusNm} NM · Filter {wz.watchCoalition}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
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
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
