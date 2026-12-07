import React, { useRef, useState } from 'react';
import { FileUp, Play, Server, X } from 'lucide-react';
import { AcmiMission } from '../types/gci';
import { generateSampleAcmiText, parseAcmiText } from '../utils/acmiParser';
import { MAX_ACMI_FILE_BYTES, formatBytes, importAcmiFile, ImportProgress } from '../utils/acmiImport';
import { useModalA11y } from './useModalA11y';

interface AcmiImportModalProps {
  open: boolean;
  onClose: () => void;
  onLoadAcmi: (mission: AcmiMission) => void;
  onOpenServerManager: () => void;
}

export const AcmiImportModal: React.FC<AcmiImportModalProps> = ({
  open,
  onClose,
  onLoadAcmi,
  onOpenServerManager,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const dialogRef = useModalA11y<HTMLDivElement>(open, onClose);

  if (!open) return null;

  const busy = progress !== null;

  const handleFile = async (file: File) => {
    setParseError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ fraction: null, phase: 'reading' });
    try {
      const mission = await importAcmiFile(file, setProgress, controller.signal);
      if (mission.frames.length === 0) {
        setParseError(
          'No telemetry frames found. Please select a Tacview 2.x .acmi (zipped) or .txt.acmi recording.'
        );
        return;
      }
      onLoadAcmi(mission);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setParseError(
        err instanceof Error
          ? err.message
          : 'Failed to parse ACMI file. Ensure it is a valid Tacview telemetry recording.'
      );
    } finally {
      abortRef.current = null;
      setProgress(null);
    }
  };

  const handleLoadSample = () => {
    setParseError(null);
    const sample = generateSampleAcmiText();
    const mission = parseAcmiText(sample, 'Sample DCS Sortie');
    onLoadAcmi(mission);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Import Tacview ACMI recording" tabIndex={-1} className="w-full max-w-xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1018] shadow-xl overflow-hidden outline-none">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Client-Side Tacview ACMI Playback &amp; Feeds
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-900 dark:hover:text-white"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* ACMI Upload */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Import Tacview Recording (.acmi / .txt.acmi)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {`Parsed 100% locally in your browser, in a background worker. Load a Tacview 2.x recording from DCS World — zipped .acmi or uncompressed .txt.acmi, up to ${formatBytes(MAX_ACMI_FILE_BYTES)} — to scrub the sortie timeline and inspect BRAA geometry.`}
            </p>

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) handleFile(file);
              }}
              className="p-5 rounded-md border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 text-center space-y-2"
            >
              <FileUp className="w-6 h-6 mx-auto text-cyan-500" />
              <div className="text-xs text-slate-700 dark:text-slate-300">
                Drag and drop a <span className="font-mono">.acmi</span> /{' '}
                <span className="font-mono">.txt.acmi</span> file here, or
              </div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileRef.current?.click()}
                  className="px-3 py-1.5 text-xs font-semibold rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950"
                >
                  Browse ACMI File
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleLoadSample}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
                >
                  <Play className="w-3 h-3" />
                  <span>Load Sample Sortie</span>
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".acmi,.txt,.zip"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFile(f);
                }}
                className="hidden"
              />
            </div>

            {progress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                  <span>
                    {progress.phase === 'reading'
                      ? 'Reading / decompressing recording...'
                      : `Parsing telemetry${progress.fraction !== null ? ` — ${Math.round(progress.fraction * 100)}%` : '...'}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium"
                  >
                    Cancel
                  </button>
                </div>
                <div className="h-1.5 rounded bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-cyan-500 transition-all"
                    style={{
                      width: `${progress.fraction === null ? 15 : Math.max(2, progress.fraction * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {parseError && (
              <div className="p-2.5 rounded border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
                {parseError}
              </div>
            )}
          </div>

          {/* Link to Operator Server Roster */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div>
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Preselected Tacview ACMI Servers
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Choose from operator-configured Tacview ACMI feeds or view the server whitelist policy.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenServerManager();
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 whitespace-nowrap shrink-0"
            >
              <Server className="w-3.5 h-3.5 text-cyan-500" />
              <span>Server Roster</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
