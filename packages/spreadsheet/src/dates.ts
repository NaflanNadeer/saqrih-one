/**
 * Date handling for imported cells. Expiry and joining dates are where mistakes cost money, so an
 * ambiguous file (every date could be day-first or month-first) is never guessed silently: the caller
 * must confirm the format.
 */
export type DateFormat = "YMD" | "DMY" | "MDY";

export interface DateDetection {
  /** The single format consistent with every value, or the default when ambiguous. */
  format: DateFormat | null;
  ambiguous: boolean;
  /** Values that fit no format at all are reported per row by the caller. */
}

const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const SEP = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/;
const SERIAL = /^\d{1,6}(\.\d+)?$/;

function valid(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Converts an Excel serial day number to ISO. 1900 system counts from 1899-12-30 (Lotus leap-year quirk). */
export function excelSerialToIso(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 120_000) return null;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const t = new Date(epoch + Math.floor(serial) * 86_400_000);
  return valid(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Which formats could produce this value. Serial numbers and ISO dates are unambiguous. */
function candidates(value: string): DateFormat[] {
  const v = value.trim();
  if (ISO.test(v) || SERIAL.test(v)) return ["YMD", "DMY", "MDY"];
  const m = SEP.exec(v);
  if (!m) return [];
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if ((m[1] ?? "").length === 4) return valid(a, b, c) ? ["YMD"] : [];
  if ((m[3] ?? "").length !== 4) return [];
  const out: DateFormat[] = [];
  if (valid(c, b, a)) out.push("DMY");
  if (valid(c, a, b)) out.push("MDY");
  return out;
}

/**
 * Finds the format consistent with every non-empty value. If both day-first and month-first fit every
 * value (e.g. all days ≤ 12), the result is ambiguous and defaults to DMY, the usual Qatar convention.
 */
export function detectDateFormat(values: string[]): DateDetection {
  let possible = new Set<DateFormat>(["YMD", "DMY", "MDY"]);
  let sawSeparated = false;
  for (const raw of values) {
    const v = raw.trim();
    if (v === "") continue;
    const c = candidates(v);
    if (c.length === 0) continue; // reported as an invalid date on its row
    if (SEP.test(v) && !/^\d{4}/.test(v)) sawSeparated = true;
    const next = new Set([...possible].filter((f) => c.includes(f)));
    if (next.size === 0) return { format: null, ambiguous: false }; // mixed formats in one column
    possible = next;
  }
  if (!sawSeparated) return { format: "YMD", ambiguous: false };
  possible.delete("YMD");
  if (possible.size === 1) return { format: [...possible][0] as DateFormat, ambiguous: false };
  return { format: "DMY", ambiguous: possible.size > 1 };
}

/** Parses one cell with a known format. Returns ISO YYYY-MM-DD or null when the value is not a real date. */
export function parseDate(value: string, format: DateFormat, date1904 = false): string | null {
  const v = value.trim();
  const iso = ISO.exec(v);
  if (iso) return valid(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  if (SERIAL.test(v)) return excelSerialToIso(Number(v), date1904);
  const m = SEP.exec(v);
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if ((m[1] ?? "").length === 4) return valid(a, b, c);
  if ((m[3] ?? "").length !== 4) return null;
  if (format === "MDY") return valid(c, a, b);
  return valid(c, b, a);
}
