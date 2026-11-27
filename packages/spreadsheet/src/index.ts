import { decodeText, parseCsv } from "./csv";
import { DEFAULT_LIMITS, SheetError, type SheetLimits } from "./limits";
import { isLegacyXls, isXlsx, readXlsx } from "./xlsx";

export * from "./csv";
export * from "./dates";
export * from "./export";
export * from "./limits";
export * from "./xlsx";

export interface ParsedSheet {
  format: "csv" | "xlsx";
  rows: string[][];
  date1904: boolean;
}

/** Reads an uploaded CSV or XLSX file, chosen by content (magic bytes), never by the file name. */
export function readSheet(buf: Uint8Array, limits: SheetLimits = DEFAULT_LIMITS): ParsedSheet {
  if (buf.length === 0) throw new SheetError("empty_file", "file is empty");
  if (isLegacyXls(buf)) throw new SheetError("unsupported_xlsx", "old .xls files are not supported; save as .xlsx or CSV UTF-8");
  if (isXlsx(buf)) {
    const r = readXlsx(buf, limits);
    return { format: "xlsx", rows: r.rows, date1904: r.date1904 };
  }
  return { format: "csv", rows: parseCsv(decodeText(buf), limits), date1904: false };
}
