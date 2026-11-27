import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LIMITS,
  SheetError,
  csvCell,
  decodeText,
  detectDateFormat,
  detectDelimiter,
  excelSerialToIso,
  parseCsv,
  parseDate,
  readSheet,
  toCsv,
} from "./index";
import { makeXlsx, makeZipBomb } from "./make-xlsx";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof SheetError ? e.code : `other:${(e as Error).message}`;
  }
  return "no error";
};

// ---------- CSV ----------
test("CSV: quotes, doubled quotes, embedded commas and line breaks, CRLF", () => {
  const rows = parseCsv('a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["x, y", 'he said "hi"', "line1\nline2"]]);
});

test("CSV: semicolon and tab delimiters are detected; commas inside quotes ignored", () => {
  assert.equal(detectDelimiter("a;b;c\n1;2;3"), ";");
  assert.equal(detectDelimiter("a\tb\tc"), "\t");
  assert.equal(detectDelimiter('"x,y,z";b'), ";");
  assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
});

test("CSV: blank lines are kept so row numbers match the file", () => {
  assert.deepEqual(parseCsv("h\n\nv\n"), [["h"], [""], ["v"]]);
});

test("CSV: an unterminated quote is rejected", () => {
  assert.equal(code(() => parseCsv('a,"b\n1,2')), "invalid_csv");
});

test("decodeText: UTF-8 BOM stripped, UTF-16LE accepted, invalid UTF-8 rejected", () => {
  assert.equal(decodeText(Buffer.from("﻿عائشة", "utf8")), "عائشة");
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("മരിയ", "utf16le")])), "മരിയ");
  assert.equal(code(() => decodeText(Buffer.from([0x41, 0xff, 0xfe, 0x42, 0xc3]))), "invalid_encoding");
});

test("limits: rows, columns and cell length", () => {
  const small = { ...DEFAULT_LIMITS, maxRows: 2, maxColumns: 3, maxCellLength: 5 };
  assert.equal(code(() => parseCsv("h\n1\n2\n3", small)), "too_many_rows");
  assert.equal(code(() => parseCsv("a,b,c,d", small)), "too_many_columns");
  assert.equal(code(() => parseCsv("abcdef", small)), "cell_too_long");
  assert.equal(parseCsv("h\n1\n2", small).length, 3);
});

// ---------- XLSX ----------
test("XLSX: shared strings, numbers, gaps and non-Latin text round-trip", () => {
  const file = makeXlsx([
    ["Staff No", "Name", null, "Joined"],
    [1001, "Aisha Sample", null, 45292],
    ["A-2", "رامون ديمو & Co <x>", "", "2024-01-05"],
  ]);
  const r = readSheet(file);
  assert.equal(r.format, "xlsx");
  assert.deepEqual(r.rows, [
    ["Staff No", "Name", "", "Joined"],
    ["1001", "Aisha Sample", "", "45292"],
    ["A-2", "رامون ديمو & Co <x>", "", "2024-01-05"],
  ]);
});

test("XLSX: formulas are never evaluated; only the cached value is read", () => {
  const r = readSheet(makeXlsx([["x"], [{ f: 'HYPERLINK("http://evil.test","click")', v: "click" }]]));
  assert.deepEqual(r.rows[1], ["click"]);
});

test("XLSX: stored (uncompressed) entries, custom sheet path and the 1904 date system", () => {
  const r = readSheet(makeXlsx([["a"], [1]], { method: 0, sheetPath: "worksheets/data.xml", date1904: true }));
  assert.deepEqual(r.rows, [["a"], ["1"]]);
  assert.equal(r.date1904, true);
});

test("XLSX: decompression bomb stops at the part limit", () => {
  const limits = { ...DEFAULT_LIMITS, maxPartBytes: 1024 * 1024 };
  assert.equal(code(() => readSheet(makeZipBomb(5 * 1024 * 1024), limits)), "part_too_large");
});

test("XLSX: corrupt zips, non-workbook zips and legacy .xls are rejected with stable codes", () => {
  const good = makeXlsx([["a"]]);
  assert.equal(code(() => readSheet(good.subarray(0, good.length - 30))), "invalid_xlsx");
  assert.equal(code(() => readSheet(makeZipBomb(10))), "invalid_xlsx"); // workbook.xml is not XML with sheets
  assert.equal(code(() => readSheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))), "unsupported_xlsx");
  assert.equal(code(() => readSheet(Buffer.alloc(0))), "empty_file");
});

test("XLSX: row limit is enforced while reading", () => {
  const rows = [["h"], ...Array.from({ length: 6 }, (_, i) => [i])];
  assert.equal(code(() => readSheet(makeXlsx(rows), { ...DEFAULT_LIMITS, maxRows: 5 })), "too_many_rows");
});

// ---------- Dates ----------
test("dates: unambiguous day-first and month-first columns are detected", () => {
  assert.deepEqual(detectDateFormat(["13/01/2024", "02/03/2024"]), { format: "DMY", ambiguous: false });
  assert.deepEqual(detectDateFormat(["01/13/2024", "02/03/2024"]), { format: "MDY", ambiguous: false });
  assert.deepEqual(detectDateFormat(["2024-01-13", "45292", ""]), { format: "YMD", ambiguous: false });
});

test("dates: a column where every day is ≤ 12 is ambiguous and never silently guessed", () => {
  assert.deepEqual(detectDateFormat(["01/02/2024", "05/06/2023"]), { format: "DMY", ambiguous: true });
});

test("dates: mixed day-first and month-first in one column has no consistent format", () => {
  assert.deepEqual(detectDateFormat(["13/01/2024", "01/13/2024"]), { format: null, ambiguous: false });
});

test("dates: parsing, impossible dates, Excel serials", () => {
  assert.equal(parseDate("05.01.2024", "DMY"), "2024-01-05");
  assert.equal(parseDate("05/01/2024", "MDY"), "2024-05-01");
  assert.equal(parseDate("2024/1/5", "DMY"), "2024-01-05");
  assert.equal(parseDate("31/02/2024", "DMY"), null);
  assert.equal(parseDate("29/02/2023", "DMY"), null);
  assert.equal(parseDate("5/1/24", "DMY"), null); // two-digit years are refused
  assert.equal(excelSerialToIso(45292), "2024-01-01");
  assert.equal(excelSerialToIso(1), null); // 1899-12-31: before 1900 is out of range
  assert.equal(parseDate("45292", "DMY"), "2024-01-01");
  assert.equal(excelSerialToIso(43831, true), "2024-01-02");
});

// ---------- Export ----------
test("export: formula-leading cells are neutralised; quoting is RFC 4180", () => {
  for (const evil of ["=1+1", "+974 5555", "-2", "@SUM(A1)", "\t=x", "\r=x"]) assert.ok(csvCell(evil).replace(/^"/, "").startsWith("'"), evil);
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell(null), "");
  const out = toCsv(["name"], [["=HYPERLINK(\"x\")"], ["Aisha"]]);
  assert.ok(out.startsWith("﻿name\r\n"));
  assert.ok(out.includes(`"'=HYPERLINK(""x"")"`));
});

test("export → import round trip keeps the text and stays inert", () => {
  const csv = toCsv(["a", "b"], [["=cmd|' /C calc'!A0", "ok"]]);
  const rows = parseCsv(decodeText(Buffer.from(csv, "utf8")));
  assert.equal(rows[1]?.[0], "'=cmd|' /C calc'!A0");
});
