import { type DateFormat, detectDateFormat, parseDate } from "@saqrih/spreadsheet";
import { EMPLOYEE_IMPORT_FIELDS, type EmployeeImportField } from "@saqrih/types";
import { employeeField } from "@saqrih/validation";

/**
 * Pure employee-import logic: column suggestion, date-format detection and per-row validation.
 * No database access here; the controller supplies lookups so this stays unit-testable.
 */

export type Columns = Partial<Record<EmployeeImportField, number>>;

/** Header synonyms seen in real HR spreadsheets, compared after normalisation (lowercase, alphanumerics only). */
const SYNONYMS: Record<EmployeeImportField, string[]> = {
  staffNo: ["staffno", "staffid", "staffnumber", "employeeid", "employeeno", "employeenumber", "empid", "empno", "employeecode", "empcode"],
  fullName: ["fullname", "name", "employeename", "empname", "nameofemployee"],
  nationality: ["nationality", "nationalitycode", "country", "countrycode"],
  jobTitle: ["jobtitle", "designation", "position", "title", "role", "occupation", "profession"],
  branch: ["branch", "location", "site", "office", "worksite"],
  department: ["department", "dept", "division", "section"],
  joinedOn: ["joinedon", "joiningdate", "dateofjoining", "doj", "joindate", "startdate", "hiredate", "dateofhire"],
  leftOn: ["lefton", "leavingdate", "dateofleaving", "enddate", "exitdate", "terminationdate", "lastworkingday"],
  status: ["status", "employeestatus", "employmentstatus"],
  workEmail: ["workemail", "email", "emailaddress", "officeemail"],
  phone: ["phone", "mobile", "mobileno", "mobilenumber", "phonenumber", "contactno", "contactnumber", "telephone"],
};

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/** Suggests field → column. Each column is used at most once; the first matching header wins. */
export function suggestColumns(headers: string[]): Columns {
  const out: Columns = {};
  const used = new Set<number>();
  for (const field of EMPLOYEE_IMPORT_FIELDS) {
    const idx = headers.findIndex((h, i) => !used.has(i) && SYNONYMS[field].includes(norm(h)));
    if (idx >= 0) {
      out[field] = idx;
      used.add(idx);
    }
  }
  return out;
}

export interface ImportContext {
  columns: Columns;
  dateFormat: DateFormat;
  date1904: boolean;
  /** lower(name) → id */
  branches: Map<string, string>;
  departments: Map<string, string>;
}

/** Values written by commit. Absent keys mean "not provided" (left unchanged on update). */
export interface ParsedEmployee {
  staffNo: string;
  fullName?: string;
  nationality?: string;
  jobTitle?: string;
  branchId?: string;
  departmentId?: string;
  joinedOn?: string;
  leftOn?: string;
  status?: string;
  workEmail?: string;
  phone?: string;
}

export interface RowIssue {
  field: EmployeeImportField;
  code: string;
}

export const ISSUE_MESSAGES: Record<string, string> = {
  required: "This value is required.",
  invalid: "The value is not in a valid format.",
  invalid_date: "Not a real date in the chosen date format.",
  before_joined: "Leaving date is before the joining date.",
  unknown_branch: "No branch with this name exists. Create it first or fix the spelling.",
  unknown_department: "No department with this name exists. Create it first or fix the spelling.",
  duplicate_in_file: "This staff number appears earlier in the same file.",
};

type SimpleField = "staffNo" | "fullName" | "nationality" | "jobTitle" | "workEmail" | "phone" | "status";
const SIMPLE: SimpleField[] = ["staffNo", "fullName", "nationality", "jobTitle", "workEmail", "phone", "status"];

/** Validates one data row. Never throws; returns every issue found so the user can fix them all at once. */
export function validateRow(cells: string[], ctx: ImportContext): { parsed: ParsedEmployee | null; issues: RowIssue[] } {
  const issues: RowIssue[] = [];
  const raw = (f: EmployeeImportField): string => {
    const idx = ctx.columns[f];
    return idx === undefined ? "" : (cells[idx] ?? "").trim();
  };
  const out: Partial<ParsedEmployee> = {};

  for (const f of SIMPLE) {
    const v = raw(f);
    if (v === "") {
      if (f === "staffNo" || f === "fullName") issues.push({ field: f, code: "required" });
      continue;
    }
    const r = employeeField[f].safeParse(f === "status" ? v.toLowerCase() : v);
    if (r.success) out[f] = r.data;
    else issues.push({ field: f, code: "invalid" });
  }

  for (const [f, map, code, key] of [
    ["branch", ctx.branches, "unknown_branch", "branchId"],
    ["department", ctx.departments, "unknown_department", "departmentId"],
  ] as const) {
    const v = raw(f);
    if (v === "") continue;
    const id = map.get(v.toLowerCase());
    if (id) out[key] = id;
    else issues.push({ field: f, code });
  }

  for (const f of ["joinedOn", "leftOn"] as const) {
    const v = raw(f);
    if (v === "") continue;
    const iso = parseDate(v, ctx.dateFormat, ctx.date1904);
    if (iso) out[f] = iso;
    else issues.push({ field: f, code: "invalid_date" });
  }
  if (out.joinedOn && out.leftOn && out.leftOn < out.joinedOn) issues.push({ field: "leftOn", code: "before_joined" });

  return { parsed: issues.length === 0 ? (out as ParsedEmployee) : null, issues };
}

/** Date format for the date columns of the whole file, with ambiguity reported rather than guessed. */
export function detectFileDateFormat(rows: string[][], columns: Columns): { format: DateFormat | null; ambiguous: boolean } {
  const values: string[] = [];
  for (const f of ["joinedOn", "leftOn"] as const) {
    const idx = columns[f];
    if (idx === undefined) continue;
    for (const r of rows) values.push(r[idx] ?? "");
  }
  return detectDateFormat(values);
}
