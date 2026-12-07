import React, { useMemo, useState } from 'react';
import { Check, Copy, Radio, X } from 'lucide-react';
import { RadarTrack } from '../types/gci';
import {
  cardinalDirection,
  computeBraa,
  computeBullseye,
  distanceNm,
  formatBearing,
  formatBrevityCall,
} from '../utils/geo';
import { clusterPictureGroups } from '../utils/picture';
import { useModalA11y } from './useModalA11y';

interface PictureModalProps {
  open: boolean;
  onClose: () => void;
  tracks: RadarTrack[];
  bullseye: { name: string; lat: number; lon: number };
  magneticVarDeg: number;
  useMagnetic: boolean;
}

export const PictureModal: React.FC<PictureModalProps> = ({
  open,
  onClose,
  tracks,
  bullseye,
  magneticVarDeg,
  useMagnetic,
}) => {
  const [copied, setCopied] = useState(false);
  const dialogRef = useModalA11y<HTMLDivElement>(open, onClose);

  const pictureReport = useMemo(() => {
    const redAir = tracks.filter((t) => t.coalition === 'RED' && t.domain === 'AIR');
    const blueCap = tracks.filter(
      (t) => t.coalition === 'BLUE' && t.domain === 'AIR' && (t.role === 'FIGHTER' || t.role === 'ATTACK')
    );

    if (redAir.length === 0) {
      return {
        headline: 'All flights, Overlord, picture clear.',
        groups: [] as string[],
        flightCalls: [] as string[],
      };
    }

    const clustered = clusterPictureGroups(tracks, bullseye);
    const groupWord =
      clustered.length === 1
        ? 'single group'
        : clustered.length === 2
        ? 'two groups'
        : `${clustered.length} groups`;

    const groups = clustered.map((group, idx) => {
      const be = computeBullseye(
        bullseye.lat,
        bullseye.lon,
        group.centroidLat,
        group.centroidLon,
        useMagnetic ? magneticVarDeg : 0
      );
      const angels = Math.round(group.lead.altitudeFt / 1000);
      const trackDir = cardinalDirection(group.headingDeg).toLowerCase();
      const label = idx === 0 ? 'Lead group' : `Group ${idx + 1}`;
      const strength =
        group.strength > 1 ? `heavy ${group.strength}-ship` : 'single';
      const altSpread =
        group.maxAltitudeFt - group.minAltitudeFt >= 2000
          ? `, stack ${Math.round(group.minAltitudeFt / 1000)}-${Math.round(group.maxAltitudeFt / 1000)} thousand`
          : '';
      const callsigns = group.members.map((m) => m.callsign).join(', ');
      return `${label}, Bullseye ${formatBearing(be.bearingDeg)} / ${Math.round(
        be.rangeNm
      )}, ${angels} thousand${altSpread}, track ${trackDir}, ${strength} (${callsigns})`;
    });

    const flightCalls = blueCap.map((blue) => {
      let closest = redAir[0];
      let minD = distanceNm(blue.lat, blue.lon, closest.lat, closest.lon);
      for (let i = 1; i < redAir.length; i++) {
        const d = distanceNm(blue.lat, blue.lon, redAir[i].lat, redAir[i].lon);
        if (d < minD) {
          minD = d;
          closest = redAir[i];
        }
      }
      const braa = computeBraa(blue.lat, blue.lon, closest.lat, closest.lon, closest, blue, magneticVarDeg);
      return formatBrevityCall(blue.callsign, braa, closest, useMagnetic);
    });

    return {
      headline: `All flights, Overlord, picture: ${groupWord}.`,
      groups,
      flightCalls,
    };
  }, [tracks, bullseye, magneticVarDeg, useMagnetic]);

  if (!open) return null;

  const fullText = [
    pictureReport.headline,
    ...pictureReport.groups,
    '',
    '--- Individual Bogey Dope Advisories ---',
    ...pictureReport.flightCalls,
  ].join('\n');

  const handleCopy = () => {
    navigator.clipboard.writeText(fullText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Tactical picture call" tabIndex={-1} className="w-full max-w-2xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shadow-xl overflow-hidden outline-none">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-cyan-500" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Overlord Tactical Picture Call
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="p-3.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#070B11] font-mono text-xs space-y-2 text-slate-800 dark:text-cyan-200">
            <div className="font-semibold text-slate-900 dark:text-white">
              {pictureReport.headline}
            </div>
            {pictureReport.groups.map((line, i) => (
              <div key={i} className="leading-relaxed">
                {line}
              </div>
            ))}
          </div>

          {pictureReport.flightCalls.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Flight-Specific Bogey Dope BRAA Calls
              </h3>
              <div className="space-y-1.5">
                {pictureReport.flightCalls.map((call, i) => (
                  <div
                    key={i}
                    className="p-2.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 font-mono text-xs text-slate-700 dark:text-amber-200"
                  >
                    {call}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50 dark:bg-slate-900/40">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied Brief' : 'Copy Full Radio Brief'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
