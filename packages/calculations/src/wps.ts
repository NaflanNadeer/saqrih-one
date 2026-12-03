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
