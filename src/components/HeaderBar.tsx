import React from 'react';
import { Bookmark, GraduationCap, NotebookPen, Radio, Search } from 'lucide-react';

export type ActiveWorkspaceView = 'SCOPE' | 'ROSTER' | 'THREATS' | 'EXPLORER';

interface HeaderBarProps {
  activeView: ActiveWorkspaceView;
  onSelectView: (view: ActiveWorkspaceView) => void;
  onOpenImport: () => void;
  onOpenPictureCall: () => void;
  scratchPadOpen: boolean;
  onToggleScratchPad: () => void;
  onOpenTour: () => void;
  onOpenPalette: () => void;
  /** Active saved operator profile, if any (Layers tab manager). */
  activeOperatorProfileName: string | null;
  /** Live setup differs from the active operator profile. */
  operatorProfileDirty: boolean;
  onOpenOperatorProfiles: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  activeView,
  onSelectView,
  onOpenImport,
  onOpenPictureCall,
  scratchPadOpen,
  onToggleScratchPad,
  onOpenTour,
  onOpenPalette,
  activeOperatorProfileName,
  operatorProfileDirty,
  onOpenOperatorProfiles,
}) => {
  return (
    <header className="h-13 px-5 flex items-center justify-between gap-8 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shrink-0">
      {/* Zone 1: Single-line brand wordmark */}
      <button
        type="button"
        onClick={() => onSelectView('SCOPE')}
        className="flex items-center gap-2.5 text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 hover:opacity-85 transition-opacity"
      >
        <img src="/favicon.svg" alt="" aria-hidden="true" className="w-7 h-7 rounded-md shrink-0" />
        Linesman GCI
      </button>

      {/* Zone 2: 4 concise single-line nav links */}
      <nav className="flex items-center gap-3 sm:gap-6 text-xs sm:text-sm font-medium overflow-x-auto">
        <button
          type="button"
          onClick={() => onSelectView('SCOPE')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            activeView === 'SCOPE'
              ? 'border-cyan-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          Radar Scope
        </button>
        <button
          type="button"
          onClick={() => onSelectView('ROSTER')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            activeView === 'ROSTER'
              ? 'border-cyan-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          Airspace Roster
        </button>
        <button
          type="button"
          onClick={() => onSelectView('THREATS')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            activeView === 'THREATS'
              ? 'border-cyan-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          Threat Matrix
        </button>
        <button
          type="button"
          onClick={() => onSelectView('EXPLORER')}
          className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
            activeView === 'EXPLORER'
              ? 'border-cyan-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          Map Explorer
        </button>
        <button
          type="button"
          data-tour="import"
          onClick={onOpenImport}
          className="py-1 border-b-2 border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          ACMI &amp; Feed
        </button>
      </nav>

      {/* Zone 3: 1 primary action */}
      <div data-tour="header-actions" className="flex items-center gap-2 shrink-0">
        {activeOperatorProfileName && (
          <button
            type="button"
            onClick={onOpenOperatorProfiles}
            aria-label={`Active operator profile ${activeOperatorProfileName}${
              operatorProfileDirty ? ' (unsaved changes)' : ''
            }`}
            title={`Operator profile: ${activeOperatorProfileName}${
              operatorProfileDirty
                ? ' — unsaved changes since it was loaded'
                : ' — matches the current setup'
            }. Open the profile manager.`}
            className="hidden lg:flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-cyan-300 dark:border-cyan-800 text-cyan-800 dark:text-cyan-200 hover:bg-cyan-50 dark:hover:bg-cyan-950 transition-colors whitespace-nowrap shrink-0"
          >
            <Bookmark className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="max-w-[140px] truncate">{activeOperatorProfileName}</span>
            {operatorProfileDirty && (
              <span
                className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
                aria-hidden="true"
              />
            )}
          </button>
        )}
        <button
          type="button"
          data-tour="command-palette"
          onClick={onOpenPalette}
          aria-label="Open command palette"
          title="Command palette (Ctrl+K)"
          className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          <Search className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Jump to…</span>
          <kbd className="hidden md:inline rounded border border-slate-300 dark:border-slate-600 px-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            Ctrl K
          </kbd>
        </button>
        <button
          type="button"
          data-tour="tour-button"
          onClick={onOpenTour}
          aria-label="Start interface tour"
          title="Start interface tour"
          className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          <GraduationCap className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Tour</span>
        </button>
        <button
          type="button"
          onClick={onToggleScratchPad}
          aria-pressed={scratchPadOpen}
          className={`flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 ${
            scratchPadOpen
              ? 'border-cyan-500 text-cyan-700 dark:text-cyan-300 bg-cyan-50 dark:bg-cyan-950'
              : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          <NotebookPen className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Scratch Pad</span>
        </button>
        <button
          type="button"
          onClick={onOpenPictureCall}
          className="flex items-center gap-2 px-4 py-1.5 text-xs font-semibold rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-colors whitespace-nowrap shrink-0"
        >
          <Radio className="w-3.5 h-3.5" />
          <span>Picture Call</span>
        </button>
      </div>
    </header>
  );
};
