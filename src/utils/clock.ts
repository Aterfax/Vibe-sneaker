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

/** Local wall-clock time with zone abbreviation, e.g. "15:30:37 GMT". */
export function formatLocalTime(date: Date, timeZone?: string): string {
  if (Number.isNaN(date.getTime())) return '--:--:--';
  try {
    const format = (locale: string) =>
      new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
        timeZoneName: 'short',
        ...(timeZone ? { timeZone } : {}),
      }).formatToParts(date);
    const parts = format('en-GB');
    const get = (list: Intl.DateTimeFormatPart[], type: string) =>
      list.find((part) => part.type === type)?.value ?? '';
    // en-GB gives BST but "GMT-5" for US zones; en-US gives EST but
    // "GMT+1" for London in summer. Prefer an alphabetic abbreviation
    // from either, falling back to the GMT offset form.
    let zone = get(parts, 'timeZoneName');
    if (!/^[A-Za-z]+$/.test(zone)) {
      const usZone = get(format('en-US'), 'timeZoneName');
      if (/^[A-Za-z]+$/.test(usZone)) zone = usZone;
    }
    if (/^GMT[+-]0$/.test(zone)) zone = 'GMT';
    return `${get(parts, 'hour')}:${get(parts, 'minute')}:${get(parts, 'second')}${zone ? ` ${zone}` : ''}`;
  } catch {
    return '--:--:--';
  }
}

/** Mission elapsed label, e.g. "T+02:05" under an hour, "T+1:02:05" over. */
export function formatMissionElapsed(elapsedSec: number): string {
  const total = Math.max(0, Math.floor(elapsedSec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60).toString().padStart(2, '0');
  const sec = (total % 60).toString().padStart(2, '0');
  return h > 0 ? `T+${h}:${m}:${sec}` : `T+${m}:${sec}`;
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
  return formatMissionElapsed(elapsedSec);
}
