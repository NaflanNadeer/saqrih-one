# ADR-013: Spreadsheet import and export

Status: Accepted (M2)

Numbered 013 because the plan reserves ADR-006 to ADR-012 for files, web, mobile, notifications, hosting, infrastructure and observability.

## Context
Moving customers off Excel is a headline feature (master prompt §24). Uploaded spreadsheets carry names, contacts and employment dates (C3), and are a known attack surface: decompression bombs, parser exploits, and formula injection when data is exported again (threat T6). Mainstream npm options were rejected: SheetJS's npm release has unpatched advisories, and exceljs pulls in a large dependency tree.

## Decision
- **Own minimal parsers in `packages/spreadsheet`, with no dependencies.**
  - CSV: RFC 4180, delimiter detection, UTF-8 or UTF-16 with a BOM. Anything that isn't valid UTF-8 is rejected rather than guessed.
  - XLSX: Node's zlib. Only the first sheet is read, and only cell values: formulas are never evaluated (the cached value is used), and macros, external links and embedded objects are never opened.
  - Encrypted files, ZIP64 and legacy `.xls` are rejected with stable error codes.
- **Hard limits:** 5 MB upload, 10,000 data rows, 100 columns, 1,000 characters per cell, and 40 MB per decompressed XLSX part (enforced by `maxOutputLength`, whatever the zip header claims).
- **The format is decided by content (magic bytes), never by file name or Content-Type.**
- **Three steps: upload → preview → commit, plus rollback.**
  - Nothing reaches `employee` before commit.
  - Commit runs in one transaction and must quote the preview's create/update counts.
  - Any change since the preview aborts the whole commit (`stale_preview`).
  - Existing staff numbers are skipped unless the preview explicitly asks for `update`. In update mode, empty cells leave fields unchanged.
  - Rows with errors are skipped only when the caller sets `allowErrors`.
- **Dates are never guessed.** A date column where every value could be day-first or month-first blocks the commit until the user picks a format. Excel serial dates (1900 and 1904 systems) are converted.
- **Rollback** deletes the rows the import created and restores the values it overwrote. It is refused if any affected employee changed after the commit.
- **Data minimisation.** Raw cells and parsed values are cleared from `import_row` at commit or rollback. Error reports list row, column and problem, never the submitted value.
- **Export:** CSV in UTF-8 with a BOM. Any cell starting with `= + - @`, a tab or a carriage return is prefixed with `'` (OWASP CSV injection guidance).
- **No queue in M2.** Imports run synchronously in the request: 10,000 rows take about 4–7 s locally. Background processing moves to the worker when the queue arrives in M3 (ADR-005).

## Consequences
- We maintain about 400 lines of parsing code. The parsers are covered by unit tests, including a zip bomb, corrupt zips, formula cells and encodings.
- **Gap: the parsers have only been tested on XLSX files produced by our own test writer.** Workbooks saved by Excel, LibreOffice and Google Sheets must be added as fixtures before pilot use.
- Nationality must be an ISO 3166 alpha-2 code. Mapping country names ("Indian", "India") is a follow-up.
- Identity-document numbers (QID, passport) are deliberately not importable as employee fields. They arrive in M3 as encrypted document records.
