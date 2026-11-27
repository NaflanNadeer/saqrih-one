import { DEFAULT_LIMITS, SheetError, enforceLimits, type SheetLimits } from "./limits";

/**
 * Decodes an uploaded text file. Accepts UTF-8 (with or without BOM) and UTF-16 with a BOM, which is
 * what Excel writes for "Unicode Text". Anything that is not valid UTF-8 is rejected rather than
 * guessed, so names in Arabic or Indic scripts are never silently corrupted.
 */
export function decodeText(buf: Uint8Array): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true }).decode(buf.subarray(2));
  try {
    // TextDecoder strips a UTF-8 BOM by default.
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new SheetError("invalid_encoding", "file is not valid UTF-8; save it as 'CSV UTF-8' and upload again");
  }
}

/** Picks the delimiter that splits the first non-empty line into the most fields, outside quotes. */
export function detectDelimiter(text: string): "," | ";" | "\t" {
  const firstLine = text.split(/\r\n|\n|\r/).find((l) => l.trim() !== "") ?? "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of firstLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts] += 1;
  }
  const best = (Object.entries(counts) as [keyof typeof counts, number][]).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ",";
}

/**
 * RFC 4180 parser: quoted fields, doubled quotes, embedded delimiters and line breaks; CRLF, LF or CR
 * line endings. Returns every line, including empty ones, so row numbers match what the user sees.
 */
export function parseCsv(text: string, limits: SheetLimits = DEFAULT_LIMITS, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
    // Fail early on huge inputs instead of building the whole grid first.
    if (rows.length > limits.maxRows + 1) throw new SheetError("too_many_rows", `more than ${limits.maxRows} data rows`);
  };
  while (i < text.length) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        field += ch;
      }
      i += 1;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) pushField();
    else if (ch === "\r") {
      pushRow();
      if (text[i + 1] === "\n") i += 1;
    } else if (ch === "\n") pushRow();
    else field += ch;
    i += 1;
  }
  if (quoted) throw new SheetError("invalid_csv", "a quoted field is never closed");
  if (field !== "" || row.length > 0) pushRow();
  return enforceLimits(rows, limits);
}
