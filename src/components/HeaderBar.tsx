import React from 'react';
import { Radio } from 'lucide-react';

export type ActiveWorkspaceView = 'SCOPE' | 'ROSTER' | 'THREATS';

interface HeaderBarProps {
  activeView: ActiveWorkspaceView;
  onSelectView: (view: ActiveWorkspaceView) => void;
  onOpenImport: () => void;
  onOpenPictureCall: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  activeView,
  onSelectView,
  onOpenImport,
  onOpenPictureCall,
}) => {
  return (
    <header className="h-13 px-5 flex items-center justify-between gap-8 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shrink-0">
      {/* Zone 1: Single-line brand wordmark */}
      <button
        type="button"
        onClick={() => onSelectView('SCOPE')}
        className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 hover:opacity-85 transition-opacity"
      >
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
          onClick={onOpenImport}
          className="py-1 border-b-2 border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          ACMI &amp; Feed
        </button>
      </nav>

      {/* Zone 3: 1 primary action */}
      <div className="flex items-center shrink-0">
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
