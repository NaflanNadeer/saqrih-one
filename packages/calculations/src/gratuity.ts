/**
 * Qatar end-of-service gratuity — DRAFT rule v0.
 *
 * STATUS: draft, pending Qatar counsel review. Not exposed by any endpoint or UI in M1.
 * Source summaries (secondary, not the official Arabic text):
 *  - Labour Law No. 14 of 2004, Art. 54: at least three weeks' basic wage per year of service,
 *    payable after one year or more; last basic wage is the base; employer may deduct sums owed.
 *  - Art. 61: dismissal for gross misconduct without gratuity.
 * Open questions for counsel (see plan, Qatar regulatory dependencies):
 *  - daily wage basis (÷30 vs ×12÷365), pro-rating of part years, unpaid leave, resignation treatment,
 *    domestic workers (Law 15/2017) and Qatari nationals under the pension scheme (excluded here).
 */

export const GRATUITY_RULE = {
  code: "QA.LABOUR.GRATUITY",
  version: "0.1.0-draft",
  status: "draft-pending-counsel" as const,
  framework: "Labour Law No. 14 of 2004" as const,
  sources: [
    "https://www.gulf-times.com/story/359983/calculation-of-gratuity/amp",
    "https://www.clydeco.com/en/insights/2016/02/termination-of-employment-and-end-of-service-benef",
  ],
} as const;

export type DailyBasis = "month30" | "year365";
export type EndReason = "contract_end_or_termination" | "resignation" | "article61_dismissal";

export interface GratuityInput {
  /** ISO date YYYY-MM-DD, first day of service. */
  startDate: string;
  /** ISO date YYYY-MM-DD, last working day (inclusive). */
  endDate: string;
  /** Last basic monthly wage in QAR. Allowances are excluded by definition. */
  lastBasicMonthly: number;
  unpaidLeaveDays?: number;
  /** Contractual days of wage per year; statutory floor 21 is enforced. */
  daysPerYear?: number;
  dailyBasis?: DailyBasis;
  endReason?: EndReason;
  /** Amounts the worker owes the employer (QAR), deductible from the gratuity. */
  owedToEmployer?: number;
}

export interface GratuityResult {
  ruleCode: string;
  ruleVersion: string;
  eligible: boolean;
  reason: string | null;
  serviceDays: number;
  serviceYears: number;
  dailyWage: number;
  daysPerYear: number;
  gross: number;
  deduction: number;
  payable: number;
}

const DAY_MS = 86_400_000;
const STATUTORY_MIN_DAYS = 21;
const ELIGIBILITY_DAYS = 365;

function parseIsoDate(value: string, field: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError(`${field} must be YYYY-MM-DD`);
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    throw new RangeError(`${field} is not a real date`);
  }
  return t;
}

/** Round half away from zero to 2 decimals using integer cents. */
export function roundQar(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value) * 100 + Number.EPSILON) / 100;
}

export function calculateGratuity(input: GratuityInput): GratuityResult {
  const start = parseIsoDate(input.startDate, "startDate");
  const end = parseIsoDate(input.endDate, "endDate");
  if (end < start) throw new RangeError("endDate is before startDate");
  if (!(input.lastBasicMonthly > 0)) throw new RangeError("lastBasicMonthly must be greater than 0");
  const unpaid = input.unpaidLeaveDays ?? 0;
  if (!Number.isInteger(unpaid) || unpaid < 0) throw new RangeError("unpaidLeaveDays must be a whole number ≥ 0");
  const owed = input.owedToEmployer ?? 0;
  if (owed < 0) throw new RangeError("owedToEmployer must be ≥ 0");

  const daysPerYear = Math.max(STATUTORY_MIN_DAYS, input.daysPerYear ?? STATUTORY_MIN_DAYS);
  const basis = input.dailyBasis ?? "month30";
  const rawDays = Math.round((end - start) / DAY_MS) + 1;
  const serviceDays = Math.max(0, rawDays - unpaid);
  const serviceYears = serviceDays / 365;
  const dailyWage = basis === "year365" ? (input.lastBasicMonthly * 12) / 365 : input.lastBasicMonthly / 30;

  const base = {
    ruleCode: GRATUITY_RULE.code,
    ruleVersion: GRATUITY_RULE.version,
    serviceDays,
    serviceYears,
    dailyWage: roundQar(dailyWage),
    daysPerYear,
  };

  if (input.endReason === "article61_dismissal") {
    return { ...base, eligible: false, reason: "article61_dismissal", gross: 0, deduction: 0, payable: 0 };
  }
  if (serviceDays < ELIGIBILITY_DAYS) {
    return { ...base, eligible: false, reason: "under_one_year", gross: 0, deduction: 0, payable: 0 };
  }

  const gross = roundQar(dailyWage * daysPerYear * serviceYears);
  const deduction = roundQar(Math.min(owed, gross));
  return { ...base, eligible: true, reason: null, gross, deduction, payable: roundQar(gross - deduction) };
}
