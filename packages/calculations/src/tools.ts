/**
 * The free-tools registry (M7): each public tool's fields and how to run it from raw form values (strings,
 * straight from a query string). The web renders fields generically from this list, so a tool's inputs,
 * validation and rule live in one place, and the same code runs wherever it is used.
 */
import { type EndReason, GRATUITY_RULE, calculateGratuity } from "./gratuity";
import { RENEWAL_RULE, SERVICE_DURATION_RULE, WAGE_RATES_RULE, type DayBasis, runRenewal, runServiceDuration, runWageRates } from "./general";
import {
  ANNUAL_LEAVE_RULE,
  FINAL_SETTLEMENT_RULE,
  MINIMUM_WAGE_RULE,
  NOTICE_PERIOD_RULE,
  type NoticeCase,
  OVERTIME_RULE,
  runAnnualLeave,
  runFinalSettlement,
  runMinimumWage,
  runNoticePeriod,
  runOvertime,
} from "./labour-drafts";
import { type RuleMeta, type ToolResult, InputError, num, qar } from "./rules";

export type FieldKind = "date" | "money" | "number" | "integer" | "select" | "checkbox";
export interface Field {
  name: string;
  kind: FieldKind;
  label: { en: string; ar: string };
  help?: string;
  required?: boolean;
  /** "today" = filled with today's date (Qatar) when empty. */
  default?: string;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
}

export interface Tool {
  id: string;
  rule: RuleMeta;
  summary: string;
  fields: Field[];
  run(values: Record<string, string | undefined>): ToolResult;
}

// ---- parsing raw form values ------------------------------------------------------------------------
const MONEY = /^\d{1,9}(\.\d{1,2})?$/;
function read(values: Record<string, string | undefined>, f: Field): string {
  return (values[f.name] ?? "").trim();
}
function money(values: Record<string, string | undefined>, f: Field): number {
  const v = read(values, f).replace(/,/g, "");
  if (v === "") {
    if (f.required) throw new InputError(f.name, "required");
    return 0;
  }
  if (!MONEY.test(v)) throw new InputError(f.name, "money_format");
  return Number(v);
}
function number(values: Record<string, string | undefined>, f: Field, integer = false): number | undefined {
  const v = read(values, f);
  if (v === "") {
    if (f.required) throw new InputError(f.name, "required");
    return f.default !== undefined ? Number(f.default) : undefined;
  }
  if (!(integer ? /^\d{1,6}$/ : /^\d{1,6}(\.\d{1,2})?$/).test(v)) throw new InputError(f.name, integer ? "integer_format" : "number_format");
  const n = Number(v);
  if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) throw new InputError(f.name, "out_of_range");
  return n;
}
function date(values: Record<string, string | undefined>, f: Field, today: string): string {
  const v = read(values, f);
  if (v === "") {
    if (f.default === "today") return today;
    throw new InputError(f.name, "required");
  }
  return v; // calculators validate the calendar date strictly
}
function choice(values: Record<string, string | undefined>, f: Field): string {
  const v = read(values, f) || f.default || "";
  if (!f.options?.some((o) => o.value === v)) throw new InputError(f.name, "unknown_option");
  return v;
}
const checked = (values: Record<string, string | undefined>, f: Field) => read(values, f) === "on" || read(values, f) === "true";

const L = (en: string, ar: string) => ({ en, ar });
const today = (): string => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10); // Qatar is UTC+3, no DST

function fieldsOf(tool: Pick<Tool, "fields">, name: string): Field {
  const f = tool.fields.find((x) => x.name === name);
  if (!f) throw new Error(`no field ${name}`);
  return f;
}

// ---- the tools ------------------------------------------------------------------------------------------
const serviceDuration: Tool = {
  id: "service-duration",
  rule: SERVICE_DURATION_RULE,
  summary: "How long someone has worked: years, months and days between two dates.",
  fields: [
    { name: "startDate", kind: "date", label: L("First day of work", "أول يوم عمل"), required: true },
    { name: "endDate", kind: "date", label: L("Last day (or today)", "آخر يوم (أو اليوم)"), default: "today" },
  ],
  run(v) {
    const t = today();
    return runServiceDuration({ startDate: date(v, fieldsOf(this, "startDate"), t), endDate: date(v, fieldsOf(this, "endDate"), t) });
  },
};

const wageRates: Tool = {
  id: "wage-rates",
  rule: WAGE_RATES_RULE,
  summary: "Daily and hourly rates from a monthly amount, on the basis you choose.",
  fields: [
    { name: "monthly", kind: "money", label: L("Monthly amount (QAR)", "المبلغ الشهري (ريال)"), required: true },
    {
      name: "dayBasis",
      kind: "select",
      label: L("Days in a month", "أيام الشهر"),
      default: "30",
      options: [
        { value: "30", label: "30 days" },
        { value: "365/12", label: "365 ÷ 12 (30.42 days)" },
        { value: "26", label: "26 working days" },
      ],
    },
    { name: "hoursPerDay", kind: "number", label: L("Hours in a working day", "ساعات يوم العمل"), default: "8", min: 1, max: 24 },
  ],
  run(v) {
    return runWageRates({
      monthly: money(v, fieldsOf(this, "monthly")),
      dayBasis: choice(v, fieldsOf(this, "dayBasis")) as DayBasis,
      hoursPerDay: number(v, fieldsOf(this, "hoursPerDay")) ?? 8,
    });
  },
};

const renewal: Tool = {
  id: "renewal-planner",
  rule: RENEWAL_RULE,
  summary: "When to start renewing a QID, passport, permit or licence so it never lapses.",
  fields: [
    { name: "expiresOn", kind: "date", label: L("Expiry date", "تاريخ الانتهاء"), required: true },
    { name: "leadDays", kind: "integer", label: L("Start this many days before expiry", "ابدأ قبل الانتهاء بعدد الأيام"), default: "30", min: 0, max: 365 },
    { name: "today", kind: "date", label: L("Today", "اليوم"), default: "today" },
  ],
  run(v) {
    const t = today();
    return runRenewal({
      expiresOn: date(v, fieldsOf(this, "expiresOn"), t),
      today: date(v, fieldsOf(this, "today"), t),
      leadDays: number(v, fieldsOf(this, "leadDays"), true) ?? 30,
    });
  },
};

const gratuity: Tool = {
  id: "gratuity",
  rule: GRATUITY_RULE,
  summary: "An estimate of end-of-service gratuity under the Labour Law.",
  fields: [
    { name: "startDate", kind: "date", label: L("First day of work", "أول يوم عمل"), required: true },
    { name: "endDate", kind: "date", label: L("Last working day", "آخر يوم عمل"), default: "today" },
    { name: "lastBasic", kind: "money", label: L("Last basic monthly wage (QAR)", "آخر راتب أساسي شهري (ريال)"), required: true, help: "Basic wage only, without allowances." },
    {
      name: "unpaidLeaveDays",
      kind: "integer",
      label: L("Days to leave out of service (if any)", "أيام تُستبعد من مدة الخدمة (إن وجدت)"),
      default: "0",
      min: 0,
      max: 20000,
      help: "Leave and permitted absence do not interrupt service (Art. 1). Leave at 0 unless days should be excluded.",
    },
    { name: "daysPerYear", kind: "integer", label: L("Days per year in the contract", "الأيام لكل سنة في العقد"), default: "21", min: 1, max: 60, help: "21 unless the contract gives more." },
    {
      name: "endReason",
      kind: "select",
      label: L("How the employment ended", "كيف انتهى العمل"),
      default: "contract_end_or_termination",
      options: [
        { value: "contract_end_or_termination", label: "Contract ended or employer terminated" },
        { value: "resignation", label: "Resignation" },
        { value: "article61_dismissal", label: "Dismissal under Article 61" },
      ],
    },
    { name: "owed", kind: "money", label: L("Amounts owed to the employer (QAR)", "المبالغ المستحقة لصاحب العمل (ريال)") },
  ],
  run(v) {
    const t = today();
    const input = {
      startDate: date(v, fieldsOf(this, "startDate"), t),
      endDate: date(v, fieldsOf(this, "endDate"), t),
      lastBasicMonthly: money(v, fieldsOf(this, "lastBasic")),
      unpaidLeaveDays: number(v, fieldsOf(this, "unpaidLeaveDays"), true) ?? 0,
      daysPerYear: number(v, fieldsOf(this, "daysPerYear"), true) ?? 21,
      dailyBasis: "month30" as const, // Art. 8: a month is 30 days
      endReason: choice(v, fieldsOf(this, "endReason")) as EndReason,
      owedToEmployer: money(v, fieldsOf(this, "owed")),
    };
    let r;
    try {
      r = calculateGratuity(input);
    } catch (e) {
      // The gratuity module reports RangeErrors; map them to the field the user can correct.
      const m = e instanceof RangeError ? e.message : "";
      if (m.startsWith("startDate")) throw new InputError("startDate", "date_invalid");
      if (m.startsWith("endDate is before")) throw new InputError("endDate", "before_start");
      if (m.startsWith("endDate")) throw new InputError("endDate", "date_invalid");
      if (m.startsWith("lastBasicMonthly")) throw new InputError("lastBasic", "must_be_positive");
      throw e;
    }
    const warnings: string[] = [];
    if (r.reason === "under_one_year") warnings.push("Not eligible: under one year of service.");
    if (r.reason === "article61_dismissal") warnings.push("Not eligible: dismissal under Article 61.");
    if (input.daysPerYear < 21) warnings.push("Contract days below 21 were raised to the statutory minimum of 21.");
    return {
      rule: GRATUITY_RULE,
      headline: { label: "Estimated gratuity", value: qar(r.payable) },
      figures: [
        { label: "Gross gratuity", value: qar(r.gross) },
        { label: "Deduction (owed to employer)", value: qar(r.deduction) },
        { label: "Service counted", value: `${num(r.serviceDays, 0)} days (${num(r.serviceYears, 3)} years)` },
      ],
      steps: [
        { label: "Service days = calendar days − unpaid leave", value: `${num(r.serviceDays, 0)} days` },
        { label: "Daily wage = basic ÷ 30 (Art. 8)", value: qar(r.dailyWage) },
        { label: "Days per year", value: num(r.daysPerYear, 0) },
        { label: "Gross = daily × days per year × years", value: `${qar(r.dailyWage)} × ${num(r.daysPerYear, 0)} × ${num(r.serviceYears, 4)} = ${qar(r.gross)}` },
        { label: "Payable = gross − deduction", value: qar(r.payable) },
      ],
      warnings,
    };
  },
};

const annualLeave: Tool = {
  id: "annual-leave",
  rule: ANNUAL_LEAVE_RULE,
  summary: "Annual leave entitlement and leave accrued so far this service year.",
  fields: [
    { name: "startDate", kind: "date", label: L("First day of work", "أول يوم عمل"), required: true },
    { name: "asOf", kind: "date", label: L("As of", "حتى تاريخ"), default: "today" },
    { name: "contractDays", kind: "integer", label: L("Leave days in the contract (if more)", "أيام الإجازة في العقد (إن كانت أكثر)"), min: 1, max: 60 },
    { name: "takenThisYear", kind: "number", label: L("Days already taken this service year", "الأيام المأخوذة في سنة الخدمة الحالية"), default: "0", min: 0, max: 366 },
  ],
  run(v) {
    const t = today();
    return runAnnualLeave({
      startDate: date(v, fieldsOf(this, "startDate"), t),
      asOf: date(v, fieldsOf(this, "asOf"), t),
      contractDays: number(v, fieldsOf(this, "contractDays"), true),
      takenThisYear: number(v, fieldsOf(this, "takenThisYear")) ?? 0,
    });
  },
};

const overtime: Tool = {
  id: "overtime",
  rule: OVERTIME_RULE,
  summary: "Minimum overtime pay for ordinary, night and rest-day hours.",
  fields: [
    { name: "basic", kind: "money", label: L("Basic monthly wage (QAR)", "الراتب الأساسي الشهري (ريال)"), required: true },
    { name: "normalHours", kind: "number", label: L("Ordinary overtime hours", "ساعات العمل الإضافي العادية"), default: "0", min: 0, max: 400 },
    { name: "nightHours", kind: "number", label: L("Overtime hours between 9 pm and 6 am", "ساعات إضافية بين 9 مساءً و6 صباحاً"), default: "0", min: 0, max: 400 },
    { name: "restDayHours", kind: "number", label: L("Hours worked on the rest day", "ساعات العمل في يوم الراحة"), default: "0", min: 0, max: 400 },
  ],
  run(v) {
    return runOvertime({
      basic: money(v, fieldsOf(this, "basic")),
      normalHours: number(v, fieldsOf(this, "normalHours")) ?? 0,
      nightHours: number(v, fieldsOf(this, "nightHours")) ?? 0,
      restDayHours: number(v, fieldsOf(this, "restDayHours")) ?? 0,
    });
  },
};

const minimumWage: Tool = {
  id: "minimum-wage",
  rule: MINIMUM_WAGE_RULE,
  summary: "Check a wage against Qatar's minimum wage, for workers and domestic workers.",
  fields: [
    { name: "basic", kind: "money", label: L("Basic monthly wage (QAR)", "الراتب الأساسي الشهري (ريال)"), required: true, help: "If the wage is not fixed, the average monthly earnings." },
    { name: "notFixed", kind: "checkbox", label: L("The wage is not fixed (piece rate, commission)", "الأجر غير ثابت (بالقطعة أو العمولة)") },
    { name: "foodProvided", kind: "checkbox", label: L("The employer provides food", "صاحب العمل يوفر الطعام") },
    { name: "food", kind: "money", label: L("Food allowance (QAR a month)", "بدل الطعام (ريال شهرياً)") },
    { name: "housingProvided", kind: "checkbox", label: L("The employer provides adequate accommodation", "صاحب العمل يوفر سكناً ملائماً") },
    { name: "housing", kind: "money", label: L("Accommodation allowance (QAR a month)", "بدل السكن (ريال شهرياً)") },
    { name: "asOf", kind: "date", label: L("As of", "حتى تاريخ"), default: "today" },
  ],
  run(v) {
    return runMinimumWage({
      asOf: date(v, fieldsOf(this, "asOf"), today()),
      basic: money(v, fieldsOf(this, "basic")),
      food: money(v, fieldsOf(this, "food")),
      housing: money(v, fieldsOf(this, "housing")),
      foodProvided: checked(v, fieldsOf(this, "foodProvided")),
      housingProvided: checked(v, fieldsOf(this, "housingProvided")),
      notFixed: checked(v, fieldsOf(this, "notFixed")),
    });
  },
};

const noticePeriod: Tool = {
  id: "notice-period",
  rule: NOTICE_PERIOD_RULE,
  summary: "The minimum notice to end an employment contract after probation.",
  fields: [
    { name: "startDate", kind: "date", label: L("First day of work", "أول يوم عمل"), required: true },
    { name: "noticeOn", kind: "date", label: L("Day notice is given", "يوم تقديم الإشعار"), default: "today" },
    {
      name: "situation",
      kind: "select",
      label: L("Situation", "الحالة"),
      default: "after_probation",
      options: [
        { value: "after_probation", label: "After probation (either party)" },
        { value: "probation_employer", label: "Probation: employer ends the contract" },
        { value: "probation_worker_moves", label: "Probation: worker moves to another employer" },
        { value: "probation_worker_leaves", label: "Probation: worker leaves Qatar" },
      ],
    },
    { name: "contractMonths", kind: "integer", label: L("Notice in the contract, in months", "مدة الإشعار في العقد بالأشهر"), min: 1, max: 12, help: "If longer than the law's minimum; required when a worker on probation leaves Qatar." },
    { name: "basic", kind: "money", label: L("Basic monthly wage (QAR, optional)", "الراتب الأساسي الشهري (ريال، اختياري)"), help: "To show what is owed if the notice is not given." },
  ],
  run(v) {
    const t = today();
    return runNoticePeriod({
      startDate: date(v, fieldsOf(this, "startDate"), t),
      noticeOn: date(v, fieldsOf(this, "noticeOn"), t),
      situation: choice(v, fieldsOf(this, "situation")) as NoticeCase,
      contractMonths: number(v, fieldsOf(this, "contractMonths"), true),
      basic: money(v, fieldsOf(this, "basic")) || undefined,
    });
  },
};

const finalSettlement: Tool = {
  id: "final-settlement",
  rule: FINAL_SETTLEMENT_RULE,
  summary: "Gratuity, leave not taken, notice pay and unpaid wages when employment ends.",
  fields: [
    { name: "startDate", kind: "date", label: L("First day of work", "أول يوم عمل"), required: true },
    { name: "endDate", kind: "date", label: L("Last working day", "آخر يوم عمل"), default: "today" },
    { name: "lastBasic", kind: "money", label: L("Last basic monthly wage (QAR)", "آخر راتب أساسي شهري (ريال)"), required: true },
    {
      name: "endReason",
      kind: "select",
      label: L("How the employment ended", "كيف انتهى العمل"),
      default: "contract_end_or_termination",
      options: [
        { value: "contract_end_or_termination", label: "Contract ended or employer terminated" },
        { value: "resignation", label: "Resignation" },
        { value: "article61_dismissal", label: "Dismissal under Article 61" },
      ],
    },
    { name: "untakenLeaveDays", kind: "number", label: L("Annual leave days not taken", "أيام الإجازة السنوية غير المأخوذة"), default: "0", min: 0, max: 400 },
    { name: "noticeDaysNotGiven", kind: "integer", label: L("Notice days the employer did not give", "أيام الإشعار التي لم يمنحها صاحب العمل"), default: "0", min: 0, max: 62 },
    { name: "unpaidWages", kind: "money", label: L("Unpaid wages and other dues (QAR)", "أجور ومستحقات غير مدفوعة (ريال)") },
    { name: "owed", kind: "money", label: L("Amounts owed to the employer (QAR)", "المبالغ المستحقة لصاحب العمل (ريال)") },
  ],
  run(v) {
    const t = today();
    return runFinalSettlement({
      startDate: date(v, fieldsOf(this, "startDate"), t),
      endDate: date(v, fieldsOf(this, "endDate"), t),
      lastBasic: money(v, fieldsOf(this, "lastBasic")),
      endReason: choice(v, fieldsOf(this, "endReason")) as "contract_end_or_termination" | "resignation" | "article61_dismissal",
      untakenLeaveDays: number(v, fieldsOf(this, "untakenLeaveDays")) ?? 0,
      noticeDaysNotGiven: number(v, fieldsOf(this, "noticeDaysNotGiven"), true) ?? 0,
      unpaidWages: money(v, fieldsOf(this, "unpaidWages")),
      owedToEmployer: money(v, fieldsOf(this, "owed")),
    });
  },
};

/** In display order: general tools, then the owner-approved labour tools (then any drafts). */
export const TOOLS: readonly Tool[] = [serviceDuration, wageRates, renewal, gratuity, finalSettlement, annualLeave, overtime, noticePeriod, minimumWage];

export function findTool(id: string): Tool | undefined {
  return TOOLS.find((t) => t.id === id);
}

/** Whether every field of a tool has a value worth running (the form was submitted). */
export function submitted(tool: Tool, values: Record<string, string | undefined>): boolean {
  return tool.fields.some((f) => f.required && (values[f.name] ?? "").trim() !== "");
}

/** A plain-text summary to save or share. Always says what it is not. */
export function summaryText(tool: Tool, values: Record<string, string | undefined>, result: ToolResult, generatedOn: string): string {
  const r = result.rule;
  const lines = [
    `Saqrih One · ${r.title}`,
    `Generated ${generatedOn}. Rule ${r.code} v${r.version} (${r.status}).`,
    r.status === "draft-pending-counsel" ? "DRAFT: these rules have not yet been checked against the official text of the law. Not legal advice." : "",
    r.status === "owner-approved" ? `Checked on ${r.approvedOn} against the texts listed under Sources, and approved by Saqrih One. Not reviewed by a lawyer; not legal advice.` : "",
    "This is an estimate, not an official determination of any entitlement.",
    "",
    "Inputs",
    ...tool.fields.filter((f) => (values[f.name] ?? "") !== "").map((f) => `  ${f.label.en}: ${values[f.name]}`),
    "",
    `${result.headline.label}: ${result.headline.value}`,
    ...result.figures.map((x) => `  ${x.label}: ${x.value}`),
    ...(result.warnings.length ? ["", "Notes", ...result.warnings.map((w) => `  - ${w}`)] : []),
    "",
    "How it was calculated",
    ...result.steps.map((x) => `  ${x.label}: ${x.value}`),
    "",
    "Assumptions",
    ...r.assumptions.map((a) => `  - ${a}`),
    "",
    "Limitations",
    ...r.limitations.map((a) => `  - ${a}`),
    ...(r.sources.length ? ["", "Sources", ...r.sources.map((s) => `  - ${s.title}${s.url ? ` <${s.url}>` : ""} (${s.kind})`)] : []),
  ];
  return lines.filter((l, i) => !(l === "" && lines[i - 1] === "")).join("\n") + "\n";
}

