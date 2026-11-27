import { inflateRawSync } from "node:zlib";
import { DEFAULT_LIMITS, SheetError, enforceLimits, type SheetLimits } from "./limits";

/**
 * Minimal, dependency-free reader for the first worksheet of an .xlsx file. It reads cell VALUES only:
 * formulas are never evaluated (the cached result is used), and macros, external links and embedded
 * objects are ignored because their parts are never opened. Server-side only (uses node:zlib).
 *
 * Supported: shared strings, inline strings, numbers, booleans, formula string results, 1900 and 1904
 * date systems (dates arrive as serial numbers and are converted by the caller, who knows the column).
 * Rejected: encrypted files, ZIP64, compression methods other than store/deflate.
 */
export interface XlsxResult {
  rows: string[][];
  date1904: boolean;
}

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function readZipDirectory(buf: Buffer): Map<string, ZipEntry> {
  if (buf.length < 22) throw new SheetError("invalid_xlsx", "file is too small to be an xlsx workbook");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SheetError("invalid_xlsx", "zip directory not found");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new SheetError("unsupported_xlsx", "ZIP64 workbooks are not supported");
  if (count > 10_000) throw new SheetError("invalid_xlsx", "too many zip entries");
  const entries = new Map<string, ZipEntry>();
  let p = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) throw new SheetError("invalid_xlsx", "corrupt zip directory");
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const entry: ZipEntry = {
      flags: buf.readUInt16LE(p + 8),
      method: buf.readUInt16LE(p + 10),
      compressedSize: buf.readUInt32LE(p + 20),
      uncompressedSize: buf.readUInt32LE(p + 24),
      localOffset: buf.readUInt32LE(p + 42),
      name: buf.toString("utf8", p + 46, p + 46 + nameLen),
    };
    entries.set(entry.name.replace(/^\//, ""), entry);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readPart(buf: Buffer, entries: Map<string, ZipEntry>, name: string, limits: SheetLimits): string | null {
  const e = entries.get(name);
  if (!e) return null;
  if (e.flags & 0x1) throw new SheetError("unsupported_xlsx", "password-protected workbooks are not supported");
  if (e.compressedSize === 0xffffffff || e.uncompressedSize === 0xffffffff) throw new SheetError("unsupported_xlsx", "ZIP64 workbooks are not supported");
  if (e.uncompressedSize > limits.maxPartBytes) throw new SheetError("part_too_large", "workbook is too large to import");
  const lp = e.localOffset;
  if (lp + 30 > buf.length || buf.readUInt32LE(lp) !== SIG_LOCAL) throw new SheetError("invalid_xlsx", "corrupt zip entry");
  const start = lp + 30 + buf.readUInt16LE(lp + 26) + buf.readUInt16LE(lp + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  if (data.length !== e.compressedSize) throw new SheetError("invalid_xlsx", "truncated zip entry");
  let out: Buffer;
  if (e.method === 0) out = Buffer.from(data);
  else if (e.method === 8) {
    try {
      // maxOutputLength stops decompression bombs regardless of the size the header claims.
      out = inflateRawSync(data, { maxOutputLength: limits.maxPartBytes });
    } catch (err) {
      if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new SheetError("part_too_large", "workbook is too large to import");
      throw new SheetError("invalid_xlsx", "corrupt compressed data");
    }
  } else throw new SheetError("unsupported_xlsx", "unsupported zip compression method");
  return out.toString("utf8");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  return s
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
      if (ent.startsWith("#x")) return String.fromCodePoint(parseInt(ent.slice(2), 16));
      if (ent.startsWith("#")) return String.fromCodePoint(parseInt(ent.slice(1), 10));
      return ENTITIES[ent] ?? "";
    });
}

/** Text of an <si> or <is> element: all <t> runs, excluding phonetic (<rPh>) annotations. */
function richText(xml: string): string {
  const noPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let text = "";
  for (const m of noPhonetic.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) text += m[1] ?? "";
  return decodeXml(text);
}

function attr(attrs: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
}

/** "AB12" → column index 27 (zero-based). */
export function columnIndex(ref: string): number {
  const letters = /^([A-Z]{1,3})/.exec(ref)?.[1];
  if (!letters) return -1;
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = ["xl", ...target.split("/")];
  const out: string[] = [];
  for (const part of parts) {
    if (part === "..") out.pop();
    else if (part !== ".") out.push(part);
  }
  return out.join("/");
}

export function isXlsx(buf: Uint8Array): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

/** Legacy binary .xls (OLE compound file). Not supported; users are asked to save as .xlsx or CSV. */
export function isLegacyXls(buf: Uint8Array): boolean {
  return buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
}

export function readXlsx(input: Uint8Array, limits: SheetLimits = DEFAULT_LIMITS): XlsxResult {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const entries = readZipDirectory(buf);
  const workbook = readPart(buf, entries, "xl/workbook.xml", limits);
  if (!workbook) throw new SheetError("invalid_xlsx", "not an Excel workbook (xl/workbook.xml missing)");
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(workbook);

  // First sheet in workbook order → its relationship id → its part name.
  const firstSheet = /<sheet\b([^>]*)\/?>/.exec(workbook)?.[1] ?? "";
  const rid = attr(firstSheet, "r:id");
  let sheetPath = "xl/worksheets/sheet1.xml";
  const rels = readPart(buf, entries, "xl/_rels/workbook.xml.rels", limits);
  if (rid && rels) {
    for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      if (attr(m[1] ?? "", "Id") === rid) {
        const target = attr(m[1] ?? "", "Target");
        if (target) sheetPath = resolveTarget(target);
      }
    }
  }
  const sheet = readPart(buf, entries, sheetPath, limits);
  if (!sheet) throw new SheetError("invalid_xlsx", "first worksheet not found");

  const shared: string[] = [];
  const sst = readPart(buf, entries, "xl/sharedStrings.xml", limits);
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(richText(m[1] ?? ""));

  const rows: string[][] = [];
  let nextRow = 0;
  const sheetData = /<sheetData>([\s\S]*?)<\/sheetData>|<sheetData\/>/.exec(sheet)?.[1] ?? "";
  for (const rm of sheetData.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = attr(rm[1] ?? "", "r");
    const rowIndex = rAttr ? Number(rAttr) - 1 : nextRow;
    if (!Number.isInteger(rowIndex) || rowIndex < nextRow) throw new SheetError("invalid_xlsx", "rows out of order");
    if (rowIndex > limits.maxRows + 1) throw new SheetError("too_many_rows", `more than ${limits.maxRows} data rows`);
    while (rows.length < rowIndex) rows.push([]);
    const cells: string[] = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const cAttrs = cm[1] ?? "";
      const body = cm[2] ?? "";
      const ref = attr(cAttrs, "r");
      const col = ref ? columnIndex(ref) : nextCol;
      if (col < 0) throw new SheetError("invalid_xlsx", "bad cell reference");
      if (col >= limits.maxColumns) throw new SheetError("too_many_columns", `more than ${limits.maxColumns} columns`);
      const type = attr(cAttrs, "t") ?? "n";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = "";
      if (type === "s") value = v !== undefined ? (shared[Number(v)] ?? "") : "";
      else if (type === "inlineStr") value = richText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      else if (type === "b") value = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
      else if (type === "e") value = "";
      else value = v !== undefined ? decodeXml(v) : "";
      while (cells.length < col) cells.push("");
      cells[col] = value;
      nextCol = col + 1;
    }
    rows.push(cells);
    nextRow = rowIndex + 1;
  }
  return { rows: enforceLimits(rows, limits), date1904 };
}
