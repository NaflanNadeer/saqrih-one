/**
 * CSV export that is safe to open in Excel, LibreOffice and Google Sheets (threat T6).
 * Any cell beginning with = + - @ tab or carriage return is prefixed with a single quote so that it is
 * shown as text and never evaluated as a formula (OWASP "CSV Injection" guidance). This also applies
 * to values such as "+974 5555 0000"; the quote is visible but the data is not executed.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function neutraliseFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

function quote(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return quote(neutraliseFormula(String(value)));
}

const BOM = String.fromCharCode(0xfeff);

/** UTF-8 with BOM so Excel opens non-Latin names correctly; CRLF line endings per RFC 4180. */
export function toCsv(header: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  const lines = [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))];
  return `${BOM}${lines.join("\r\n")}\r\n`;
}
