import type { StorageLike } from './operatorState';

/**
 * Operator scratch pad: free-text notes persisted in the browser only.
 * Stored text is treated as untrusted on load (capped, type-checked) and
 * is never sent to the server.
 */
export const SCRATCH_PAD_STORAGE_KEY = 'linesman_scratchpad_v1';
export const MAX_SCRATCH_PAD_CHARS = 65536;

export function sanitizeScratchPad(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.slice(0, MAX_SCRATCH_PAD_CHARS);
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadScratchPad(storage: StorageLike | null = defaultStorage()): string {
  if (!storage) return '';
  try {
    return sanitizeScratchPad(storage.getItem(SCRATCH_PAD_STORAGE_KEY));
  } catch {
    return '';
  }
}

export function saveScratchPad(
  text: string,
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(SCRATCH_PAD_STORAGE_KEY, sanitizeScratchPad(text));
  } catch {
    // Storage full/blocked: notes simply do not persist.
  }
}
