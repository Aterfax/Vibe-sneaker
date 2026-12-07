/** Format a Date as a Zulu (UTC) clock string, e.g. "13:49:03Z". */
export function formatUtcZulu(date: Date): string {
  if (Number.isNaN(date.getTime())) return '--:--:--Z';
  const h = date.getUTCHours().toString().padStart(2, '0');
  const m = date.getUTCMinutes().toString().padStart(2, '0');
  const s = date.getUTCSeconds().toString().padStart(2, '0');
  return `${h}:${m}:${s}Z`;
}

/** Real wall-clock Zulu time, for live telemetry mode and live events. */
export function nowUtcZulu(): string {
  return formatUtcZulu(new Date());
}

/**
 * Zulu time for a point inside an ACMI recording: the recording's reference
 * time plus elapsed seconds. Falls back to a T+ elapsed label when the
 * recording carries no usable reference time.
 */
export function formatAcmiZulu(referenceTimeIso: string, elapsedSec: number): string {
  const refMs = Date.parse(referenceTimeIso);
  if (Number.isFinite(refMs)) {
    return formatUtcZulu(new Date(refMs + elapsedSec * 1000));
  }
  const total = Math.max(0, Math.floor(elapsedSec));
  const mm = Math.floor(total / 60).toString().padStart(2, '0');
  const ss = (total % 60).toString().padStart(2, '0');
  return `T+${mm}:${ss}`;
}
