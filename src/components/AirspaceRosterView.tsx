import React, { useMemo, useState } from 'react';
import { ArrowUpDown, Download, Eye, LocateFixed } from 'lucide-react';
import { Coalition, RadarTrack, ScopeSettings } from '../types/gci';
import {
  computeBullseye,
  formatAltitude,
  formatBearing,
  formatSpeed,
} from '../utils/geo';
import { formatCoordinates } from '../utils/coords';
import { buildCsv } from '../utils/csv';

interface AirspaceRosterViewProps {
  tracks: RadarTrack[];
  bullseye: { lat: number; lon: number };
  magneticVarDeg: number;
  settings: ScopeSettings;
  onFocusTrack: (trackId: string) => void;
  onToggleWatch: (trackId: string) => void;
}

type SortField = 'callsign' | 'coalition' | 'altitudeFt' | 'speedKt' | 'beRange';

export const AirspaceRosterView: React.FC<AirspaceRosterViewProps> = ({
  tracks,
  bullseye,
  magneticVarDeg,
  settings,
  onFocusTrack,
  onToggleWatch,
}) => {
  const [sortField, setSortField] = useState<SortField>('coalition');
  const [sortAsc, setSortAsc] = useState(true);
  const [coalitionFilter, setCoalitionFilter] = useState<Coalition | 'ALL'>('ALL');

  const rows = useMemo(() => {
    const mapped = tracks
      .filter((t) => coalitionFilter === 'ALL' || t.coalition === coalitionFilter)
      .map((t) => {
        const be = computeBullseye(
          bullseye.lat,
          bullseye.lon,
          t.lat,
          t.lon,
          settings.useMagnetic ? magneticVarDeg : 0
        );
        return { track: t, be };
      });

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
  }, [tracks, coalitionFilter, bullseye, magneticVarDeg, settings.useMagnetic, sortField, sortAsc]);

  const handleSort = (field: SortField) => {
    if (sortField === field) setSortAsc(!sortAsc);
    else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  const handleExportCsv = () => {
    const header = ['Callsign', 'Coalition', 'Domain', 'Role', 'Airframe', 'Alt_ft', 'Speed_kt', 'Heading_deg', 'Bullseye', 'Lat', 'Lon'];
    const csv = buildCsv(
      header,
      rows.map(({ track, be }) => [
        track.callsign,
        track.coalition,
        track.domain,
        track.role,
        track.type,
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
    <div className="flex-1 overflow-auto p-6 bg-slate-50 dark:bg-[#070B11]">
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Airspace Contact Roster
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Live tactical flight board across all tracked air, sea, and emitter contacts.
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

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] overflow-hidden">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50">
                <th className="py-2.5 px-4">
                  <button type="button" onClick={() => handleSort('callsign')} className="flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Callsign</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">
                  <button type="button" onClick={() => handleSort('coalition')} className="flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Coalition · Role</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">Airframe / Platform</th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('altitudeFt')} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Altitude</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('speedKt')} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Speed</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">Heading</th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('beRange')} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white">
                    <span>Bullseye</span>
                    <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3">Coordinates</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
              {rows.map(({ track, be }) => (
                <tr key={track.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40 transition-colors">
                  <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-slate-100">
                    {track.callsign}
                  </td>
                  <td className="py-2.5 px-3">
                    <span
                      className={`font-medium ${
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
                    <span className="text-slate-400 mx-1.5">·</span>
                    <span className="text-slate-600 dark:text-slate-400">{track.role}</span>
                  </td>
                  <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{track.type}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {track.domain === 'SEA'
                      ? 'SURF'
                      : track.domain === 'GROUND'
                      ? 'GND'
                      : formatAltitude(track.altitudeFt, settings.units)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {formatSpeed(track.speedKt, settings.units)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {formatBearing(
                      settings.useMagnetic ? track.headingDeg - magneticVarDeg : track.headingDeg
                    )}
                    °
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-cyan-700 dark:text-cyan-400">
                    {be.formatted}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatCoordinates(track.lat, track.lon, settings.coordinateFormat)}
                  </td>
                  <td className="py-2.5 px-4 text-right">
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
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
