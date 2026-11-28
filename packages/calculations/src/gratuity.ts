/**
 * Qatar end-of-service gratuity (Labour Law No. 14 of 2004, Art. 54).
 *
 * STATUS: owner-approved (M7.2). Checked on 2026-11-29 against the English translation of the law in
 * docs/sources (Arts. 1, 3, 8, 54, 56, 61, 72); the owner waived counsel review (ADR-017). Under Art. 9
 * the Arabic text prevails. The calculation is unchanged since M1; the M7.2 check confirmed its basis:
 * a month is 30 days and a year 365 days (Art. 8), the last basic wage is the base (Arts. 54, 72), part
 * years are pro rata, only Art. 61 dismissal removes the gratuity.
 */
import { type RuleMeta, roundQar } from "./rules";
import { lawEn, ownerApproved } from "./sources";

export const GRATUITY_RULE: RuleMeta = {
  code: "QA.LABOUR.GRATUITY",
  version: "1.0.0",
  ...ownerApproved,
  title: "End-of-service gratuity",
  framework: "Labour Law No. 14 of 2004 (private sector), as amended",
  effectiveFrom: null,
  effectiveTo: null,
  sources: [lawEn("Arts. 1, 3, 8, 54, 56, 61, 72")],
  assumptions: [
    "Art. 54: payable to a worker who has completed one year of employment or more, at no less than three weeks (21 days) of wage for every year, and for part of a year in proportion.",
    "Arts. 54 and 72: the last basic wage is the base; allowances are not included.",
    "Art. 8: a month is 30 days and a year 365 days, so the daily basic wage is the monthly basic wage ÷ 30, and years of service are days ÷ 365.",
    "Art. 54 does not depend on who ends the contract: resignation keeps the gratuity. Only dismissal under Art. 61 removes it.",
    "Art. 54: the employer may deduct from the gratuity what the worker owes; here up to the gratuity.",
    "A contract that gives more than 21 days a year is honoured; less is raised to 21.",
    "Leave and permitted absence do not interrupt continuous service (Art. 1). The law does not say unpaid leave reduces service; enter excluded days only if your contract or a ruling excludes them.",
  ],
  limitations: [
    "Not for categories the Labour Law excludes (Art. 3), such as government employees and domestic workers (Law No. 15 of 2017).",
    "Art. 56: where the employer has a retirement scheme that gives more, the scheme replaces the gratuity; the worker may choose. Not calculated.",
    "Art. 54: service stays continuous if the worker returns within two months (except after Art. 61 dismissal); enter the original start date in that case.",
    "An estimate of the gratuity alone; the final settlement calculator adds leave and notice pay.",
  ],
};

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
