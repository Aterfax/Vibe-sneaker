import React, { useState } from 'react';
import {
  Clock,
  Map as MapIcon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  AcmiMission,
  HackTimer,
  MapLayerId,
  ScopeSettings,
  ScopeTheme,
  ServerConnectionState,
  TargetServerProfile,
} from '../types/gci';
import { formatDuration } from '../utils/geo';
import { MAP_LAYERS } from '../utils/mapLayers';

interface MissionRibbonProps {
  servers: TargetServerProfile[];
  activeServerId: string;
  connectionState: ServerConnectionState;
  connectionError: string | null;
  onSelectServer: (id: string) => void;
  onOpenServerManager: () => void;
  onRetryConnection: () => void;
  acmiMission: AcmiMission | null;
  acmiTimeSec: number;
  onSeekAcmi: (sec: number) => void;
  onExitAcmi: () => void;
  zuluTime: string;
  localTime: string;
  missionTime: string;
  isPlaying: boolean;
  simSpeed: number;
  onTogglePlay: () => void;
  onCycleSpeed: () => void;
  hackTimers: HackTimer[];
  onToggleHackTimer: (id: string) => void;
  onResetHackTimer: (id: string) => void;
  onAddHackTimer: (label: string, minutes: number) => void;
  onRemoveHackTimer: (id: string) => void;
  settings: ScopeSettings;
  onUpdateSettings: (patch: Partial<ScopeSettings>) => void;
}

export const MissionRibbon: React.FC<MissionRibbonProps> = ({
  servers,
  activeServerId,
  connectionState,
  connectionError,
  onSelectServer,
  onOpenServerManager,
  onRetryConnection,
  acmiMission,
  acmiTimeSec,
  onSeekAcmi,
  onExitAcmi,
  zuluTime,
  localTime,
  missionTime,
  isPlaying,
  simSpeed,
  onTogglePlay,
  onCycleSpeed,
  hackTimers,
  onToggleHackTimer,
  onResetHackTimer,
  onAddHackTimer,
  onRemoveHackTimer,
  settings,
  onUpdateSettings,
}) => {
  const [addingTimer, setAddingTimer] = useState(false);
  const [timerLabel, setTimerLabel] = useState('TOT Alpha');
  const [timerMinutes, setTimerMinutes] = useState(10);

  const handleCreateTimer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!timerLabel.trim()) return;
    onAddHackTimer(timerLabel.trim(), Math.max(1, Math.min(180, timerMinutes)));
    setAddingTimer(false);
  };

  const activeServer = servers.find((s) => s.id === activeServerId);

  return (
    <div className="min-h-10 px-4 py-1.5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-[#0A0F17] text-xs shrink-0">
      {/* Left: Target Server Selector / ACMI Source + Playback */}
      <div className="flex items-center gap-2.5 flex-wrap">
        {acmiMission ? (
          <div data-tour="feed" className="flex items-center gap-2 pr-2 border-r border-slate-300 dark:border-slate-700">
            <span className="font-semibold text-amber-600 dark:text-amber-400 truncate max-w-[200px]">
              ACMI: {acmiMission.title}
            </span>
            <button
              type="button"
              onClick={onExitAcmi}
              className="flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              <span>Return to Server</span>
            </button>
          </div>
        ) : (
          <div data-tour="feed" className="flex items-center gap-1.5 pr-2.5 border-r border-slate-300 dark:border-slate-700">
            <label htmlFor="target-server-select" className="sr-only">
              Target Server
            </label>
            <select
              id="target-server-select"
              value={activeServerId}
              onChange={(e) => onSelectServer(e.target.value)}
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-slate-100 max-w-[240px] truncate cursor-pointer focus:outline-none focus:border-cyan-500"
              title="Select Preconfigured Server"
            >
              {servers.map((srv) => (
                <option key={srv.id} value={srv.id}>
                  {srv.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={onOpenServerManager}
              className="flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap"
              title="View Server Roster & Operator Whitelist Policy"
            >
              <Server className="w-3.5 h-3.5 text-cyan-500" />
              <span>Servers</span>
            </button>

            {activeServer && activeServer.kind !== 'LOCAL_SIM' && (
              <div className="flex items-center gap-1.5 pl-1">
                <span
                  className={`text-[11px] font-mono font-semibold whitespace-nowrap ${
                    connectionState === 'CONNECTED'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : connectionState === 'CONNECTING'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                  title={connectionError || undefined}
                >
                  {connectionState === 'CONNECTED'
                    ? '● Live'
                    : connectionState === 'CONNECTING'
                    ? '▲ Connecting'
                    : '✖ Offline'}
                </span>
                {connectionState === 'ERROR' && (
                  <button
                    type="button"
                    onClick={onRetryConnection}
                    className="p-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    title="Retry Connection"
                    aria-label="Retry Connection"
                  >
                    <RefreshCw className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Playback Controls */}
        {(acmiMission || activeServer?.kind === 'LOCAL_SIM') && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onTogglePlay}
              className="flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 font-medium whitespace-nowrap"
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              onClick={onCycleSpeed}
              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap"
              title="Simulation Rate"
            >
              {simSpeed}x
            </button>
          </div>
        )}

        {/* ACMI Scrubber if loaded */}
        {acmiMission && (
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={acmiMission.durationSec}
              step={1}
              value={Math.min(acmiMission.durationSec, acmiTimeSec)}
              onChange={(e) => onSeekAcmi(Number(e.target.value))}
              className="w-36 accent-amber-500 cursor-pointer"
              aria-label="ACMI Timeline"
            />
            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
              {formatDuration(acmiTimeSec)} / {formatDuration(acmiMission.durationSec)}
            </span>
          </div>
        )}
      </div>

      {/* Center: Zulu / Local / Mission clocks & Hack Timers */}
      <div className="flex items-center gap-3 flex-wrap">
        <div data-tour="clocks" className="flex items-center gap-3 font-mono tabular-nums text-slate-800 dark:text-slate-200 pr-3 border-r border-slate-300 dark:border-slate-700">
          <Clock className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
          <span className="flex items-center gap-1.5" title="Real UTC (Zulu) time">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">ZULU</span>
            <span className="font-semibold">{zuluTime}</span>
          </span>
          <span className="flex items-center gap-1.5" title="Your local timezone time">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">LOCAL</span>
            <span className="font-semibold">{localTime}</span>
          </span>
          <span
            className="flex items-center gap-1.5"
            title="Mission time: live feed, simulation or recording clock"
          >
            <span className="text-[11px] text-slate-500 dark:text-slate-400">MISSION</span>
            <span className="font-semibold text-amber-600 dark:text-amber-300">{missionTime}</span>
          </span>
        </div>

        {hackTimers.map((ht) => (
          <div
            key={ht.id}
            className="flex items-center gap-1.5 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
          >
            <span className="text-[11px] font-sans font-medium text-slate-500 dark:text-slate-400">
              {ht.label}
            </span>
            <span
              className={`font-semibold ${
                ht.elapsedOrRemainingSec <= 60 && ht.mode === 'COUNTDOWN'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-900 dark:text-amber-300'
              }`}
            >
              {formatDuration(ht.elapsedOrRemainingSec)}
            </span>
            <button
              type="button"
              onClick={() => onToggleHackTimer(ht.id)}
              className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              title={ht.running ? 'Pause timer' : 'Start timer'}
            >
              {ht.running ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => onResetHackTimer(ht.id)}
              className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              title="Reset timer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onRemoveHackTimer(ht.id)}
              className="p-0.5 text-slate-400 hover:text-rose-500"
              title="Remove timer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        ))}

        {addingTimer ? (
          <form onSubmit={handleCreateTimer} className="flex items-center gap-1">
            <input
              type="text"
              value={timerLabel}
              onChange={(e) => setTimerLabel(e.target.value)}
              className="w-24 px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              placeholder="Label"
            />
            <input
              type="number"
              min={1}
              max={180}
              value={timerMinutes}
              onChange={(e) => setTimerMinutes(Number(e.target.value))}
              className="w-12 px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
            />
            <span className="text-[11px] text-slate-500">m</span>
            <button
              type="submit"
              className="px-2 py-0.5 rounded bg-cyan-500 text-slate-950 font-semibold"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setAddingTimer(false)}
              className="px-1.5 py-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAddingTimer(true)}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-dashed border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            <Plus className="w-3 h-3" />
            <span>Hack Timer</span>
          </button>
        )}
      </div>

      {/* Right: Map Layer, Scope Mode, Units, Magnetic, Audio */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
          <MapIcon className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
          <label htmlFor="map-layer-select" className="sr-only">
            Map Layer
          </label>
          <select
            id="map-layer-select"
            value={settings.mapLayer}
            onChange={(e) => onUpdateSettings({ mapLayer: e.target.value as MapLayerId })}
            className="bg-transparent text-[11px] font-medium text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
            title="Select Base Map Layer (ESRI / Tactical Vector)"
          >
            {MAP_LAYERS.map((layer) => (
              <option
                key={layer.id}
                value={layer.id}
                className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              >
                {layer.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center p-0.5 rounded border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-900">
          {([
            { id: 'dark-radar', label: 'Radar' },
            { id: 'night-amber', label: 'Amber' },
            { id: 'daylight', label: 'Day' },
          ] as { id: ScopeTheme; label: string }[]).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onUpdateSettings({ theme: opt.id })}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                settings.theme === opt.id
                  ? 'bg-slate-900 text-white dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() =>
            onUpdateSettings({ units: settings.units === 'IMPERIAL' ? 'METRIC' : 'IMPERIAL' })
          }
          className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          title="Toggle Imperial (NM/ft/kt) vs Metric (km/m/km/h)"
        >
          {settings.units === 'IMPERIAL' ? 'NM / FT' : 'KM / M'}
        </button>

        <button
          type="button"
          onClick={() => onUpdateSettings({ useMagnetic: !settings.useMagnetic })}
          className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          title="Toggle Magnetic vs True Headings"
        >
          {settings.useMagnetic ? 'MAG' : 'TRUE'}
        </button>

        <button
          type="button"
          onClick={() => onUpdateSettings({ audioAlerts: !settings.audioAlerts })}
          className={`p-1.5 rounded border transition-colors ${
            settings.audioAlerts
              ? 'border-cyan-500/50 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400'
              : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500'
          }`}
          title={settings.audioAlerts ? 'Mute GCI Warning Chimes' : 'Enable GCI Warning Chimes'}
          aria-label="Toggle Audio Alerts"
        >
          {settings.audioAlerts ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
};
