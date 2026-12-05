/**
 * Qatar WPS Salary Information File (SIF), version 1: checks the records and writes the CSV.
 * Sources (docs/sources/wps): QNB "New WPS file Format" (April 2021) and Commercial Bank "File Format
 * Specifications". NOT tested with any bank. Where the two differ, see ADR-021.
 * Money is in whole dirhams (1 QAR = 100), so totals never suffer from rounding.
 */

/** Bank short name → first four letters of its SWIFT code, which a Qatari IBAN repeats (QNB Appendix B). */
export const WPS_BANKS: Record<string, string> = {
  QNB: "QNBA", CBQ: "CBQA", DBQ: "DOHB", QIB: "QISB", ABQ: "ABQQ", IIB: "QIIB", ARB: "ARAB", MSQ: "MSHQ", IBQ: "IBOQ", HSB: "BBME",
  SCB: "SCBL", UBL: "UNIL", BNP: "BNPA", MAR: "MAFR", KCB: "KLJI", BBQ: "BRWA", QDB: "QIDB", BSI: "BSIR",
};
/** Only banks whose full V1 specification is on file can be the paying bank. */
export const WPS_PAYER_BANKS = ["QNB", "CBQ"] as const;
export const WPS_DEDUCTION_CODES = ["01", "02", "03", "04", "99"] as const;
/** Values both specifications list. Blank means a normal payment. */
export const WPS_PAYMENT_TYPES = ["Normal Payment", "Settlement Payment", "Partial Payment", "Delayed Payment"] as const;

export interface WpsEmployer {
  employerEid: string;
  payerEid: string;
  payerBank: string;
  payerIban: string;
  /** YYYY-MM */
  month: string;
}

export interface WpsAmounts {
  basic: number;
  housing: number;
  food: number;
  transport: number;
  overtime: number;
  otherIncome: number;
  deductions: number;
}

export interface WpsRecord extends WpsAmounts {
  /** How the company knows this person; used in issues, never written to the file. */
  ref: string;
  qid: string | null;
  visa: string | null;
  name: string;
  bank: string;
  account: string;
  days: number;
  /** Hundredths of an hour. */
  overtimeHours: number;
  deductionCode: string | null;
  paymentType: string | null;
  notes: string | null;
}

export interface WpsIssue {
  /** null: about the employer, not one person. */
  ref: string | null;
  level: "error" | "warning";
  code: string;
}

/** Everything paid on top of basic salary. The allowance columns are a breakdown of this, not an addition to it. */
export const wpsExtraIncome = (r: WpsAmounts) => r.housing + r.food + r.transport + r.overtime + r.otherIncome;
/** Commercial Bank, field 9: "total extra wages plus the basic salary … less total deductions". */
export const wpsNet = (r: WpsAmounts) => r.basic + wpsExtraIncome(r) - r.deductions;

const clean = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();

/** A Qatari IBAN: 29 characters and a correct ISO 13616 checksum. */
export function isQatarIban(value: string): boolean {
  const v = clean(value);
  if (!/^QA\d{2}[A-Z]{4}[A-Z0-9]{21}$/.test(v)) return false;
  let rest = 0;
  for (const ch of v.slice(4) + v.slice(0, 4)) for (const d of String(parseInt(ch, 36))) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

// Text a bank would misread, or that Excel would run as a formula if someone opens the file there.
// eslint-disable-next-line no-control-regex
const unsafeText = (s: string) => /[\u0000-\u001f\u007f]/.test(s) || /^\s*[=+\-@]/.test(s);

/** Every problem that would make a bank reject the file (errors) or that a person should look at (warnings). */
export function checkWps(e: WpsEmployer, records: WpsRecord[]): WpsIssue[] {
  const issues: WpsIssue[] = [];
  const add = (ref: string | null, code: string, level: WpsIssue["level"] = "error") => issues.push({ ref, level, code });

  if (!/^\d{7,8}$/.test(e.employerEid)) add(null, "employer_eid");
  if (!/^\d{7,8}$/.test(e.payerEid)) add(null, "payer_eid");
  if (!(WPS_PAYER_BANKS as readonly string[]).includes(e.payerBank)) add(null, "payer_bank");
  if (!isQatarIban(e.payerIban)) add(null, "payer_iban");
  else if (clean(e.payerIban).slice(4, 8) !== WPS_BANKS[e.payerBank]) add(null, "payer_iban_bank", "warning");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(e.month)) add(null, "month");
  if (records.length === 0) add(null, "no_records");
  if (records.length > 999_999) add(null, "too_many_records");

  const people = new Set<string>();
  const accounts = new Set<string>();
  for (const r of records) {
    const qid = r.qid && clean(r.qid);
    const visa = r.visa && clean(r.visa);
    if (qid) {
      if (!/^\d{11}$/.test(qid)) add(r.ref, "qid");
    } else if (!visa) add(r.ref, "no_qid");
    else if (!/^[A-Z0-9]{1,12}$/.test(visa)) add(r.ref, "visa");
    const person = qid || visa;
    if (person) {
      if (people.has(person)) add(r.ref, "duplicate_person");
      people.add(person);
    }

    const name = r.name.trim();
    if (name.length > 70 || unsafeText(name)) add(r.ref, "name");
    else if (!/\S\s+\S/.test(name)) add(r.ref, "name_one_word");

    const account = clean(r.account);
    if (!(r.bank in WPS_BANKS)) add(r.ref, "bank");
    if (account.startsWith("QA") || r.bank !== e.payerBank) {
      if (!isQatarIban(account)) add(r.ref, "iban");
      else if (account.slice(4, 8) !== WPS_BANKS[r.bank]) add(r.ref, "iban_bank", "warning");
    } else if (!/^[A-Z0-9]{1,29}$/.test(account)) add(r.ref, "account");
    if (accounts.has(account)) add(r.ref, "duplicate_account", "warning");
    accounts.add(account);

    const money = [r.basic, r.housing, r.food, r.transport, r.overtime, r.otherIncome, r.deductions];
    if (money.some((m) => !Number.isSafeInteger(m) || m < 0)) add(r.ref, "amount");
    else {
      if (r.basic === 0) add(r.ref, "basic");
      const net = wpsNet(r);
      if (net < 0) add(r.ref, "net");
      if (net === 0 && r.days > 0) add(r.ref, "net_zero", "warning");
    }
    if (!Number.isInteger(r.days) || r.days < 0 || r.days > 999) add(r.ref, "days");
    else if (r.days > 31) add(r.ref, "days_many", "warning");
    else if (r.days < 28 && r.deductions === 0) add(r.ref, "days_few", "warning");
    if (!Number.isInteger(r.overtimeHours) || r.overtimeHours < 0 || r.overtimeHours > 99_999) add(r.ref, "hours");
    if (r.overtimeHours > 0 !== r.overtime > 0) add(r.ref, "overtime_mismatch", "warning");

    const notes = r.notes?.trim() ?? "";
    if (r.deductions > 0 && !(WPS_DEDUCTION_CODES as readonly string[]).includes(r.deductionCode ?? "")) add(r.ref, "deduction_code");
    if (r.deductions > 0 && r.deductionCode === "99" && !notes) add(r.ref, "deduction_note");
    if (notes.length > 300 || unsafeText(notes)) add(r.ref, "notes");
    if (r.paymentType && !(WPS_PAYMENT_TYPES as readonly string[]).includes(r.paymentType)) add(r.ref, "payment_type");
  }
  return issues;
}

/** Net pay that moved by more than this since the last payroll is worth a look. */
const NET_CHANGE = 0.1;

/** Compares with the records of an earlier SIF (its rows from the fourth on). People are matched by Qatar ID or visa number. */
export function compareWps(previous: string[][], records: WpsRecord[]): { issues: WpsIssue[]; stopped: string[] } {
  const before = new Map(previous.map((r) => [r[1] || r[2], r]));
  const issues: WpsIssue[] = [];
  const warn = (ref: string, code: string) => issues.push({ ref, level: "warning", code });
  for (const r of records) {
    const id = clean(r.qid || r.visa || "");
    const old = before.get(id);
    before.delete(id);
    if (!old) {
      warn(r.ref, "new_person");
      continue;
    }
    if (old[5] !== clean(r.account)) warn(r.ref, "account_changed");
    const net = Math.round(Number(old[8]) * 100);
    if (Math.abs(wpsNet(r) - net) > net * NET_CHANGE) warn(r.ref, "net_changed");
  }
  return { issues, stopped: [...before.values()].map((r) => r[3] ?? "") };
}

const HEADER = "Employer EID,File Creation Date,File Creation Time,Payer EID,Payer QID,Payer Bank Short Name,Payer IBAN,Salary Year and Month,Total Salaries,Total Records,SIF Version";
const RECORD =
  "Record Sequence,Employee QID,Employee Visa ID,Employee Name,Employee Bank Short Name,Employee Account,Salary Frequency,Number of Working days,Net Salary,Basic Salary,Extra hours,Extra income,Deductions,Payment Type,Notes / Comments,Housing Allowance,Food Allowance,Transportation Allowance,Over Time Allowance,Deduction Reason Code,Extra Field 1,Extra Field 2";

const decimal = (hundredths: number) => `${Math.trunc(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
/** Quoted whenever it holds anything but letters, digits and spaces (QNB, "Notes / Comments"). */
const text = (s: string | null) => {
  const v = s?.trim() ?? "";
  return /^[\p{L}\p{M}\p{N} ]*$/u.test(v) ? v : `"${v.replace(/"/g, '""')}"`;
};

/** Writes the file. `at` is Qatar local time, "YYYY-MM-DDTHH:mm". Throws if checkWps finds an error. */
export function buildSif(e: WpsEmployer, records: WpsRecord[], at: string): { fileName: string; content: string } {
  const error = checkWps(e, records).find((i) => i.level === "error");
  if (error) throw new Error(`payroll has errors: ${error.code}`);
  const date = at.slice(0, 10).replace(/-/g, "");
  const time = at.slice(11, 16).replace(":", "");
  const total = records.reduce((sum, r) => sum + wpsNet(r), 0);
  const rows = records.map((r, i) =>
    [
      String(i + 1).padStart(6, "0"),
      r.qid ? clean(r.qid) : "",
      r.qid ? "" : clean(r.visa ?? ""),
      text(r.name),
      r.bank,
      clean(r.account),
      "M",
      r.days,
      decimal(wpsNet(r)),
      decimal(r.basic),
      decimal(r.overtimeHours),
      decimal(wpsExtraIncome(r)),
      decimal(r.deductions),
      r.paymentType ?? "",
      text(r.notes),
      decimal(r.housing),
      decimal(r.food),
      decimal(r.transport),
      decimal(r.overtime),
      r.deductions > 0 ? r.deductionCode : "0",
      "",
      "",
    ].join(","),
  );
  const head = [e.employerEid, date, time, e.payerEid, "", e.payerBank, clean(e.payerIban), e.month.replace("-", ""), decimal(total), records.length, "1"].join(",");
  return { fileName: `SIF_${e.employerEid}_${e.payerBank}_${date}_${time}.csv`, content: [HEADER, head, RECORD, ...rows].join("\r\n") + "\r\n" };
}

// ---------------------------------------------------------------------------
// M15.3: checking a SIF someone already has (the free public checker). Runs in the browser; nothing is sent.
// ---------------------------------------------------------------------------

/** Splits one CSV line, honouring double quotes. */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
/** "123.45" → 12345 dirhams; null when it is not a plain amount with at most two decimals. */
const toDirhams = (v: string) => (/^\d{1,12}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v.trim()) * 100) : null);

export interface SifCheck {
  records: number;
  total: number | null;
  month: string | null;
  issues: WpsIssue[];
}

/** Checks a SIF (version 1): its layout first, then every record with the same rules as files made here. Refs are line numbers. */
export function checkSifFile(content: string): SifCheck {
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l, i, all) => l.trim() !== "" || i < all.length - 1).filter((l) => l.trim() !== "");
  const issues: WpsIssue[] = [];
  const add = (ref: string | null, code: string, level: WpsIssue["level"] = "error") => issues.push({ ref, level, code });
  if (lines[0]?.trim() !== HEADER) add("1", "sif_header");
  const head = splitCsv(lines[1] ?? "");
  if (head.length !== 11) {
    add("2", "sif_columns");
    return { records: 0, total: null, month: null, issues };
  }
  if (lines[2]?.trim() !== RECORD) add("3", "sif_record_header");
  const [employerEid, date, time, payerEid, , payerBank, payerIban, yyyymm, total, count, version] = head.map((v) => v.trim()) as string[];
  if (version !== "1") add("2", "sif_version");
  if (!/^\d{8}$/.test(date ?? "") || !/^\d{4}$/.test(time ?? "")) add("2", "sif_created");
  const month = /^\d{6}$/.test(yyyymm ?? "") ? `${yyyymm!.slice(0, 4)}-${yyyymm!.slice(4)}` : "";

  const records: WpsRecord[] = [];
  let sum = 0;
  lines.slice(3).forEach((line, i) => {
    const ref = String(i + 4);
    const f = splitCsv(line).map((v) => v.trim());
    if (f.length !== 22) return add(ref, "sif_columns");
    if (Number(f[0]) !== i + 1) add(ref, "sif_sequence");
    if (f[6] !== "M") add(ref, "sif_frequency");
    const [net, basic, hours, extra, deductions, housing, food, transport, overtime] = [f[8], f[9], f[10], f[11], f[12], f[15], f[16], f[17], f[18]].map((v) => toDirhams(v ?? ""));
    if ([net, basic, hours, extra, deductions, housing, food, transport, overtime].some((v) => v === null)) return add(ref, "sif_amount");
    const other = extra! - housing! - food! - transport! - overtime!;
    if (other < 0) add(ref, "sif_extra_income");
    const r: WpsRecord = {
      ref, qid: f[1] || null, visa: f[2] || null, name: f[3] ?? "", bank: f[4] ?? "", account: f[5] ?? "", days: /^\d+$/.test(f[7] ?? "") ? Number(f[7]) : -1,
      basic: basic!, housing: housing!, food: food!, transport: transport!, overtime: overtime!, otherIncome: Math.max(0, other), deductions: deductions!,
      overtimeHours: hours!, deductionCode: f[19] === "0" || !f[19] ? null : (f[19] as string), paymentType: f[13] || null, notes: f[14] || null,
    };
    if (wpsNet(r) !== net) add(ref, "sif_net");
    sum += net!;
    records.push(r);
  });
  const declared = toDirhams(total ?? "");
  if (declared === null || declared !== sum) add("2", "sif_total");
  if (Number(count) !== lines.length - 3) add("2", "sif_count");
  const employer: WpsEmployer = { employerEid: employerEid ?? "", payerEid: payerEid ?? "", payerBank: payerBank ?? "", payerIban: payerIban ?? "", month };
  // Line 2 for the employer's own fields.
  issues.push(...checkWps(employer, records).map((x) => ({ ...x, ref: x.ref ?? "2" })));
  return { records: records.length, total: declared, month: month || null, issues };
}
