/**
 * CSV cell escaping with spreadsheet formula-injection protection.
 *
 * Callsigns and airframe names come from untrusted telemetry feeds. A cell
 * beginning with =, +, -, @, | or % (optionally after whitespace) can be
 * interpreted as a formula by Excel/Sheets, so string cells matching that
 * pattern are neutralised with a leading apostrophe. Plain numeric strings
 * (e.g. negative coordinates) are left alone.
 */
const FORMULA_LEAD_RE = /^[\s\t\r]*[=+\-@|%]/;
const NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && FORMULA_LEAD_RE.test(text) && !NUMERIC_RE.test(text.trim())) {
    text = `'${text.replace(/^[\s\t\r]+/, '')}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsv(
  header: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[]
): string {
  const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}
