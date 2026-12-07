import React, { useEffect, useRef, useState } from 'react';
import { NotebookPen, Trash2, X } from 'lucide-react';
import {
  loadScratchPad,
  MAX_SCRATCH_PAD_CHARS,
  saveScratchPad,
} from '../utils/scratchPad';

interface ScratchPadProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Non-modal operator scratch pad: a right-hand drawer over the scope so
 * notes stay visible alongside the picture. Contents persist in the
 * browser (debounced) and are never sent to the server.
 */
export const ScratchPad: React.FC<ScratchPadProps> = ({ open, onClose }) => {
  const [text, setText] = useState<string>(() => loadScratchPad());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textRef = useRef(text);
  textRef.current = text;

  // Flush any pending save when the drawer closes or unmounts.
  useEffect(() => {
    if (!open) return;
    textareaRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveScratchPad(textRef.current);
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleChange = (value: string) => {
    const capped = value.slice(0, MAX_SCRATCH_PAD_CHARS);
    setText(capped);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => saveScratchPad(capped), 250);
  };

  return (
    <aside
      aria-label="Scratch pad"
      className="fixed top-0 right-0 z-40 h-full w-80 max-w-[90vw] flex flex-col border-l border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1018] shadow-2xl"
    >
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">
        <NotebookPen className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Scratch Pad
        </span>
        <span className="ml-auto text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {text.length.toLocaleString()} / {MAX_SCRATCH_PAD_CHARS.toLocaleString()}
        </span>
        <button
          type="button"
          onClick={() => handleChange('')}
          disabled={text.length === 0}
          className="p-1 rounded text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-40"
          title="Clear scratch pad"
          aria-label="Clear scratch pad"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white"
          title="Close scratch pad (Escape)"
          aria-label="Close scratch pad"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <textarea
        ref={textareaRef}
        value={text}
        onChange={(e) => handleChange(e.target.value)}
        placeholder="Frequencies, tasking, TOTs, notes…"
        aria-label="Scratch pad notes"
        className="flex-1 w-full resize-none bg-transparent px-3 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
      />
      <div className="px-3 py-1.5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
        Saved in this browser only.
      </div>
    </aside>
  );
};
