/** Hard limits applied to every uploaded spreadsheet (threat T6: parser abuse, zip bombs, oversized input). */
export interface SheetLimits {
  /** Maximum data rows after the header row. */
  maxRows: number;
  maxColumns: number;
  maxCellLength: number;
  /** Maximum bytes any single decompressed xlsx part may expand to. */
  maxPartBytes: number;
}

export const DEFAULT_LIMITS: SheetLimits = {
  maxRows: 10_000,
  maxColumns: 100,
  maxCellLength: 1_000,
  maxPartBytes: 40 * 1024 * 1024,
};

/** A spreadsheet that cannot be read safely. `code` is stable and safe to show to users. */
export class SheetError extends Error {
  constructor(
    readonly code:
      | "too_many_rows"
      | "too_many_columns"
      | "cell_too_long"
      | "invalid_encoding"
      | "invalid_csv"
      | "invalid_xlsx"
      | "unsupported_xlsx"
      | "part_too_large"
      | "empty_file",
    message: string,
  ) {
    super(message);
    this.name = "SheetError";
  }
}

/** Applies row, column and cell limits to an already parsed grid. */
export function enforceLimits(rows: string[][], limits: SheetLimits): string[][] {
  // +1 for the header row.
  if (rows.length > limits.maxRows + 1) throw new SheetError("too_many_rows", `more than ${limits.maxRows} data rows`);
  for (const row of rows) {
    if (row.length > limits.maxColumns) throw new SheetError("too_many_columns", `more than ${limits.maxColumns} columns`);
    for (const cell of row) {
      if (cell.length > limits.maxCellLength) throw new SheetError("cell_too_long", `a cell exceeds ${limits.maxCellLength} characters`);
    }
  }
  return rows;
}
