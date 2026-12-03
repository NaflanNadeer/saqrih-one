/**
 * Qatar labour-law calculators: annual leave, overtime, notice period, final settlement (owner-approved,
 * M7.2) and the minimum wage check (owner-approved, M7.3).
 *
 * The owner waived counsel review (ADR-017). The approved rules were checked on 2026-11-29 against the
 * texts in docs/sources (see its README): the English translation of Labour Law No. 14 of 2004 as
 * originally issued, and the Arabic Decree-Law No. 18 of 2020 for the amended Arts. 39 and 49. Under
 * Art. 9 the Arabic text prevails; the Arabic of Law No. 14 of 2004 was not available, so the result
 * pages say exactly what each rule was checked against. Article numbers are cited at every step.
 */
import { calculateGratuity } from "./gratuity";
import { type RuleMeta, type ToolResult, InputError, addDays, daysBetween, isoDay, num, qar, roundQar, toIso } from "./rules";
import { decree18, lawEn, minWageDecision, minWageLaw, ownerApproved as approved } from "./sources";

const LABOUR_LAW = "Labour Law No. 14 of 2004 (private sector), as amended";
const NOT_COVERED =
  "Not for categories the Labour Law excludes (Art. 3): government and public-body employees, armed forces and police, workers at sea, casual work, domestic workers (Law No. 15 of 2017), the employer's family members, and most agricultural work.";

/** "More than N years" with both ends counted: service days beyond N × 365 (Art. 8: a year is 365 days). */
const serviceDays = (start: number, end: number) => daysBetween(start, end) + 1;

// ---------------------------------------------------------------------------------------------------
// Annual leave (Arts. 79, 81, 72, 8).

export const ANNUAL_LEAVE_RULE: RuleMeta = {
  code: "QA.LABOUR.ANNUAL_LEAVE",
  version: "1.0.0",
  ...approved,
  title: "Annual leave entitlement",
  framework: LABOUR_LAW,
  effectiveFrom: null,
  effectiveTo: null,
  sources: [lawEn("Arts. 8, 72, 78–81")],
  assumptions: [
    "Art. 79: after one continuous year of service, at least three weeks a year while service is under five years, and four weeks once it is more than five years.",
    "Weeks are calendar weeks: 21 and 28 days. Art. 78 counts public holidays in working days, but Art. 79 is in weeks.",
    "Art. 79: leave for part of a year is in proportion to the service. Here it accrues evenly through each 365-day service year (Art. 8).",
    "A longer leave in the contract applies instead of the minimum.",
    "Art. 81: leave not taken when employment ends is paid at the wage for those days. Art. 72: leave pay is based on the basic wage.",
    "Public holidays under Art. 78 (Eid al-Fitr, Eid al-Adha, National Day, three days set by the employer) are separate and not included.",
  ],
  limitations: [NOT_COVERED, "Art. 80 timing rules (splitting into at most two periods, carrying over half a year) are not modelled."],
};

export function runAnnualLeave(input: { startDate: string; asOf: string; contractDays?: number; takenThisYear?: number }): ToolResult {
  const start = isoDay(input.startDate, "startDate");
  const asOf = isoDay(input.asOf, "asOf");
  if (asOf < start) throw new InputError("asOf", "before_start");
  const taken = input.takenThisYear ?? 0;
  if (!(taken >= 0)) throw new InputError("takenThisYear", "must_not_be_negative");
  if (input.contractDays !== undefined && !(input.contractDays > 0 && input.contractDays <= 60)) throw new InputError("contractDays", "out_of_range");
  const served = serviceDays(start, asOf);
  const completedYears = Math.floor(served / 365);
  const statutory = served > 5 * 365 ? 28 : 21;
  const annual = Math.max(statutory, input.contractDays ?? 0);
  const intoYear = served - completedYears * 365;
  const accrued = roundQar((annual * intoYear) / 365);
  const warnings: string[] = [];
  if (completedYears === 0) warnings.push("Under one continuous year: Art. 79 grants annual leave after the first year. Leave for part of a year is in proportion to service, and if employment ends it is paid in lieu (Art. 81).");
  if (taken > accrued) warnings.push("More days taken than accrued so far this service year.");
  return {
    rule: ANNUAL_LEAVE_RULE,
    headline: { label: "Annual entitlement", value: `${num(annual, 0)} days a year` },
    figures: [
      { label: "Accrued in the current service year", value: `${num(accrued)} days` },
      { label: "Remaining after leave taken", value: `${num(roundQar(accrued - taken))} days` },
    ],
    steps: [
      { label: "Service (both ends counted)", value: `${num(served, 0)} days; ${num(completedYears, 0)} completed years` },
      { label: "Art. 79 minimum", value: statutory === 28 ? "4 weeks = 28 days (more than five years)" : "3 weeks = 21 days (under five years)" },
      { label: "Contract days", value: input.contractDays ? num(input.contractDays, 0) : "not given" },
      { label: "Current service year started", value: toIso(addDays(start, completedYears * 365)) },
      { label: "Accrued = annual × days into year ÷ 365", value: `${num(annual, 0)} × ${num(intoYear, 0)} ÷ 365 = ${num(accrued)}` },
    ],
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------------
// Overtime (Arts. 73–76, 8).

export const OVERTIME_RULE: RuleMeta = {
  code: "QA.LABOUR.OVERTIME",
  version: "1.0.0",
  ...approved,
  title: "Overtime pay",
  framework: LABOUR_LAW,
  effectiveFrom: null,
  effectiveTo: null,
  sources: [lawEn("Arts. 8, 73–76")],
  assumptions: [
    "Hourly basic wage = basic monthly wage ÷ 30 ÷ 8. Art. 8 makes a month 30 days, and Art. 73 sets eight ordinary hours a day.",
    "Art. 74: extra hours are paid at no less than the basic wage plus 25%.",
    "Art. 74: hours worked between 9 pm and 6 am are paid at no less than the basic wage plus 50%, except for shift workers.",
    "Art. 75: a worker who works on the weekly rest day gets another day off, and is paid for that day at no less than the basic wage plus 150% (250% in all).",
    "These are minimums; a contract may pay more.",
  ],
  limitations: [
    NOT_COVERED,
    "Art. 76: Arts. 73–75 do not apply to people in responsible positions with the employer's powers over workers.",
    "Art. 74 limits actual work to 10 hours a day (except to prevent serious loss or accidents); this tool does not check limits.",
    "Ramadan hours (Art. 73: six hours a day) are not modelled.",
  ],
};

export function runOvertime(input: { basic: number; normalHours: number; nightHours: number; restDayHours: number }): ToolResult {
  if (!(input.basic > 0)) throw new InputError("basic", "must_be_positive");
  for (const f of ["normalHours", "nightHours", "restDayHours"] as const) {
    if (!(input[f] >= 0 && input[f] <= 400)) throw new InputError(f, "out_of_range");
  }
  const hourly = input.basic / 30 / 8;
  const normal = hourly * 1.25 * input.normalHours;
  const night = hourly * 1.5 * input.nightHours;
  const rest = hourly * 2.5 * input.restDayHours;
  const warnings = input.restDayHours > 0 ? ["Rest-day work also earns a substitute day off (Art. 75)."] : [];
  return {
    rule: OVERTIME_RULE,
    headline: { label: "Overtime pay (minimum)", value: qar(normal + night + rest) },
    figures: [
      { label: "Hourly basic wage", value: qar(hourly) },
      { label: "Ordinary overtime (Art. 74)", value: qar(normal) },
      { label: "Night overtime, 9 pm–6 am (Art. 74)", value: qar(night) },
      { label: "Rest-day work (Art. 75)", value: qar(rest) },
    ],
    steps: [
      { label: "Hourly basic wage = basic ÷ 30 ÷ 8 (Arts. 8, 73)", value: `${qar(input.basic)} ÷ 240 = ${qar(hourly)}` },
      { label: "Ordinary: hourly × 125% × hours", value: `${qar(roundQar(hourly))} × 1.25 × ${num(input.normalHours)} = ${qar(normal)}` },
      { label: "Night: hourly × 150% × hours", value: `${qar(roundQar(hourly))} × 1.5 × ${num(input.nightHours)} = ${qar(night)}` },
      { label: "Rest day: hourly × 250% × hours", value: `${qar(roundQar(hourly))} × 2.5 × ${num(input.restDayHours)} = ${qar(rest)}` },
    ],
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------------
// Notice period (Arts. 39 and 49 as replaced by Decree-Law No. 18 of 2020).

export const NOTICE_PERIOD_RULE: RuleMeta = {
  code: "QA.LABOUR.NOTICE_PERIOD",
  version: "1.0.0",
  ...approved,
  title: "Notice period",
  framework: LABOUR_LAW,
  // Decree-Law No. 18 of 2020 was issued on 30 August 2020 and is in force from the day after its
  // Official Gazette publication; the earliest possible day is used as the lower bound.
  effectiveFrom: "2020-08-31",
  effectiveTo: null,
  sources: [decree18],
  assumptions: [
    "Art. 49: after probation (or with no probation), either party may end the contract without giving reasons, by written notice: one month during the first and second years of work, two months after the second year.",
    "Art. 39, during probation (at most six months): the employer gives at least one month's notice; a worker moving to another employer gives at least one month; a worker leaving the country gives the notice agreed in the contract, at most two months.",
    "A party that does not give the notice pays the other the worker's basic wage for the notice period or the part not given (Arts. 39, 49).",
    "Service is counted up to the day notice is given, both ends included; the notice runs from that day in whole calendar months.",
    "A longer notice in the contract applies.",
  ],
  limitations: [
    NOT_COVERED,
    "The amended Art. 49 is in force from the day after its Official Gazette publication. The decree was issued on 30 August 2020, so for notice given in September 2020 check the publication date. Earlier notice followed the old rules and is not calculated.",
    "Art. 39: a worker who moves employer during probation has their new employer compensate the old one (ticket and recruitment fees, up to two months' basic wage). This is not calculated.",
  ],
};

export type NoticeCase = "after_probation" | "probation_employer" | "probation_worker_moves" | "probation_worker_leaves";

export function runNoticePeriod(input: { startDate: string; noticeOn: string; situation: NoticeCase; contractMonths?: number; basic?: number }): ToolResult {
  const start = isoDay(input.startDate, "startDate");
  const notice = isoDay(input.noticeOn, "noticeOn");
  if (notice < start) throw new InputError("noticeOn", "before_start");
  if (input.noticeOn < NOTICE_PERIOD_RULE.effectiveFrom!) throw new InputError("noticeOn", "before_rule");
  if (input.contractMonths !== undefined && !(input.contractMonths >= 1 && input.contractMonths <= 12)) throw new InputError("contractMonths", "out_of_range");
  if (input.basic !== undefined && !(input.basic >= 0)) throw new InputError("basic", "must_not_be_negative");
  const served = serviceDays(start, notice);
  let statutory: number;
  let basis: string;
  if (input.situation === "after_probation") {
    statutory = served > 2 * 365 ? 2 : 1;
    basis = served > 2 * 365 ? "Art. 49: after the second year of work, two months" : "Art. 49: first or second year of work, one month";
  } else if (input.situation === "probation_worker_leaves") {
    // Art. 39: the agreed notice, not more than two months.
    if (input.contractMonths === undefined) throw new InputError("contractMonths", "required");
    if (input.contractMonths > 2) throw new InputError("contractMonths", "out_of_range");
    statutory = input.contractMonths;
    basis = "Art. 39: the notice agreed in the contract, at most two months";
  } else {
    // Art. 39: probation cannot exceed six months from the start of work.
    if (notice >= addMonthsUtc(start, 6)) throw new InputError("situation", "probation_too_long");
    statutory = 1;
    basis = input.situation === "probation_employer" ? "Art. 39: employer ends the contract during probation, at least one month" : "Art. 39: worker moves to another employer during probation, at least one month";
  }
  const months = input.situation === "probation_worker_leaves" ? statutory : Math.max(statutory, input.contractMonths ?? 0);
  const ends = addMonthsUtc(notice, months);
  const figures = [
    { label: "Notice runs until at least", value: toIso(ends) },
    { label: "Service when notice is given", value: `${num(served, 0)} days` },
  ];
  if (input.basic) figures.push({ label: "If notice is not given: basic wage for the period (Arts. 39, 49)", value: qar(input.basic * months) });
  return {
    rule: NOTICE_PERIOD_RULE,
    headline: { label: "Minimum notice", value: `${months} month${months === 1 ? "" : "s"}` },
    figures,
    steps: [
      { label: "Service up to the notice date", value: `${num(served, 0)} days` },
      { label: "Rule", value: basis },
      { label: "Contract notice", value: input.contractMonths ? `${input.contractMonths} months` : "not given" },
      { label: "Ends = notice date + months", value: `${input.noticeOn} + ${months} = ${toIso(ends)}` },
    ],
    warnings: [],
  };
}

/** `t` plus `n` calendar months, clamping to the month's last day (31 Jan + 1 month = 28/29 Feb). */
function addMonthsUtc(t: number, n: number): number {
  const d = new Date(t);
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(d.getUTCFullYear(), m + 1, 0)).getUTCDate();
  return Date.UTC(d.getUTCFullYear(), m, Math.min(d.getUTCDate(), last));
}

// ---------------------------------------------------------------------------------------------------
// Final settlement estimate (Arts. 54, 61, 81, 72, 49, 67): the sum of the entitlements above.

export const FINAL_SETTLEMENT_RULE: RuleMeta = {
  code: "QA.LABOUR.FINAL_SETTLEMENT",
  version: "1.0.0",
  ...approved,
  title: "Final settlement estimate",
  framework: LABOUR_LAW,
  effectiveFrom: null,
  effectiveTo: null,
  sources: [lawEn("Arts. 8, 54, 61, 67, 72, 81"), decree18],
  assumptions: [
    "Gratuity as in the gratuity calculator (Art. 54): at least 21 days' last basic wage per year after one year of service, part years pro rata, none on dismissal under Art. 61.",
    "Leave not taken is paid for each day at the basic daily wage (Arts. 81, 72), whatever the reason employment ends.",
    "Pay in lieu of notice the employer owes is the basic wage for the notice not given (Art. 49 as amended).",
    "Daily basic wage = basic monthly wage ÷ 30 (Art. 8).",
    "Amounts the worker owes the employer are deducted from the gratuity only, and only up to the gratuity (Art. 54).",
    "Art. 67: the employer must pay the worker's dues by the end of the day after employment ends.",
  ],
  limitations: [
    NOT_COVERED,
    "Does not include repatriation travel (Art. 57), bonuses, allowances or other contractual payments; add them under unpaid wages if they are due.",
    "An estimate of the statutory minimum, not a statement of account.",
  ],
};

export function runFinalSettlement(input: {
  startDate: string;
  endDate: string;
  lastBasic: number;
  endReason: "contract_end_or_termination" | "resignation" | "article61_dismissal";
  untakenLeaveDays: number;
  noticeDaysNotGiven: number;
  unpaidWages: number;
  owedToEmployer: number;
}): ToolResult {
  if (!(input.untakenLeaveDays >= 0)) throw new InputError("untakenLeaveDays", "must_not_be_negative");
  if (!(input.noticeDaysNotGiven >= 0 && input.noticeDaysNotGiven <= 62)) throw new InputError("noticeDaysNotGiven", "out_of_range");
  let g;
  try {
    g = calculateGratuity({ startDate: input.startDate, endDate: input.endDate, lastBasicMonthly: input.lastBasic, endReason: input.endReason, owedToEmployer: input.owedToEmployer });
  } catch (e) {
    const m = e instanceof RangeError ? e.message : "";
    if (m.startsWith("startDate")) throw new InputError("startDate", "date_invalid");
    if (m.startsWith("endDate is before")) throw new InputError("endDate", "before_start");
    if (m.startsWith("endDate")) throw new InputError("endDate", "date_invalid");
    if (m.startsWith("lastBasicMonthly")) throw new InputError("lastBasic", "must_be_positive");
    throw e;
  }
  const daily = input.lastBasic / 30;
  const leave = daily * input.untakenLeaveDays;
  const notice = input.endReason === "article61_dismissal" ? 0 : daily * input.noticeDaysNotGiven;
  const total = g.payable + leave + notice + input.unpaidWages;
  const warnings: string[] = [];
  if (!g.eligible) warnings.push(g.reason === "article61_dismissal" ? "No gratuity and no notice: dismissal under Art. 61." : "No gratuity: under one year of service (Art. 54).");
  return {
    rule: FINAL_SETTLEMENT_RULE,
    headline: { label: "Estimated final settlement", value: qar(total) },
    figures: [
      { label: "Gratuity after deductions (Art. 54)", value: qar(g.payable) },
      { label: "Leave not taken (Art. 81)", value: qar(leave) },
      { label: "Pay in lieu of notice (Art. 49)", value: qar(notice) },
      { label: "Unpaid wages and other dues", value: qar(input.unpaidWages) },
    ],
    steps: [
      { label: "Daily basic wage = basic ÷ 30 (Art. 8)", value: qar(daily) },
      { label: "Gratuity", value: `gross ${qar(g.gross)} − owed ${qar(g.deduction)} = ${qar(g.payable)}` },
      { label: "Leave = daily × days not taken", value: `${qar(roundQar(daily))} × ${num(input.untakenLeaveDays)} = ${qar(leave)}` },
      { label: "Notice = daily × days not given", value: `${qar(roundQar(daily))} × ${num(input.noticeDaysNotGiven)} = ${qar(notice)}` },
      { label: "Total", value: qar(total) },
    ],
    warnings,
  };
}


// ---------------------------------------------------------------------------------------------------
// Minimum wage (Law No. 17 of 2020; Ministerial Decision No. 25 of 2020), owner-approved M7.3.

export const MINIMUM_WAGE_RULE: RuleMeta = {
  code: "QA.MINIMUM_WAGE",
  version: "1.0.0",
  ...approved,
  title: "Minimum wage check",
  framework: "Law No. 17 of 2020 on the minimum wage for workers and domestic workers, and Ministerial Decision No. 25 of 2020",
  // Decision Art. 5: in force six months after its Official Gazette publication. The publication date is
  // not in the text; the decision was adopted on 26 August 2020, so 27 February 2021 is the earliest
  // possible day. Dates up to April 2021 carry a warning.
  effectiveFrom: "2021-02-27",
  effectiveTo: null,
  sources: [minWageLaw, minWageDecision],
  assumptions: [
    "Decision Art. 2: the minimum basic wage is QAR 1,000 a month.",
    "Decision Art. 2: whenever the employer does not provide adequate accommodation, an accommodation allowance of at least QAR 500 a month; whenever it does not provide food, a food allowance of at least QAR 300 a month.",
    "Law Art. 1: it applies to workers and to domestic workers (drivers, nannies, cooks, gardeners and the like).",
    "Law Art. 3: an agreement to pay less is invalid. Law Art. 4: the employer must raise lower wages to the minimum.",
    "Law Art. 4: where the wage is not fixed and monthly earnings are below the minimum, the employer pays the difference.",
    "Decision Art. 1: the minimum is for regular working hours under the Labour Law or Law No. 15 of 2017.",
  ],
  limitations: [
    "Law Art. 2: the minimum is reviewed at least once a year. This checks the amounts in Decision No. 25 of 2020; a later decision may have changed them.",
    "For regular working hours only; part-time or part-month work is not covered by the texts checked.",
    "Checks the amounts only, not how or when wages are paid (WPS).",
  ],
};

export function runMinimumWage(input: {
  asOf: string;
  basic: number;
  food: number;
  housing: number;
  foodProvided: boolean;
  housingProvided: boolean;
  notFixed: boolean;
}): ToolResult {
  isoDay(input.asOf, "asOf");
  if (input.asOf < MINIMUM_WAGE_RULE.effectiveFrom!) throw new InputError("asOf", "before_rule");
  for (const f of ["basic", "food", "housing"] as const) if (!(input[f] >= 0)) throw new InputError(f, "must_not_be_negative");
  const rows = [
    { label: input.notFixed ? "Monthly earnings ≥ QAR 1,000" : "Basic wage ≥ QAR 1,000", need: 1000, have: input.basic, provided: false },
    { label: "Food allowance ≥ QAR 300", need: 300, have: input.food, provided: input.foodProvided },
    { label: "Accommodation allowance ≥ QAR 500", need: 500, have: input.housing, provided: input.housingProvided },
  ];
  const short = rows.map((r) => (r.provided ? 0 : Math.max(0, r.need - r.have)));
  const total = short.reduce((a, b) => a + b, 0);
  const warnings: string[] = [];
  if (total > 0) warnings.push(input.notFixed ? "Below the minimum: the employer must pay the difference each month (Law Art. 4)." : "Below the minimum: the employer must raise the wage (Law Arts. 3, 4).");
  if (input.asOf < "2021-05-01") warnings.push("The decision came into force six months after its Official Gazette publication; check that date for early 2021.");
  return {
    rule: MINIMUM_WAGE_RULE,
    headline: { label: "Result", value: total === 0 ? "Meets the minimum" : `Below the minimum by ${qar(total)} a month` },
    figures: rows.map((r, i) => ({
      label: r.provided ? r.label.replace(/ allowance.*/, ": provided by the employer") : r.label,
      value: r.provided ? "✓ provided" : `${short[i] === 0 ? "✓" : "✗"} ${qar(r.have)}${short[i] ? ` (short ${qar(short[i]!)})` : ""}`,
    })),
    steps: [
      { label: "Rule in force on", value: input.asOf },
      ...rows.map((r, i) => ({ label: r.label, value: r.provided ? "provided in kind" : short[i] ? `short by ${qar(short[i]!)}` : "met" })),
      { label: "Total shortfall a month", value: qar(total) },
    ],
    warnings,
  };
}
