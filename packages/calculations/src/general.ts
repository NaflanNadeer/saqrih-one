/**
 * General tools: calendar and arithmetic only. They state no legal rule, so they can be released without
 * counsel review. Every assumption the user must choose (for example how many days a month has for a
 * daily rate) is an explicit input, never a hidden legal claim.
 */
import { type RuleMeta, type ToolResult, InputError, addDays, daysBetween, isoDay, num, qar, roundQar, toIso } from "./rules";

const general = (code: string, title: string, assumptions: string[], limitations: string[]): RuleMeta => ({
  code,
  version: "1.0.0",
  status: "general",
  title,
  framework: null,
  effectiveFrom: null,
  effectiveTo: null,
  sources: [],
  assumptions,
  limitations,
  openQuestions: [],
});

// ---------------------------------------------------------------------------------------------------
// Service duration: how long someone has worked, in years, months and days.

export const SERVICE_DURATION_RULE = general(
  "GEN.SERVICE_DURATION",
  "Employment service duration",
  ["Both the first and the last day count as days worked.", "Years and months are calendar years and months."],
  [
    "Does not decide which periods count as service for a legal entitlement (for example unpaid leave or breaks between contracts). The gratuity and leave calculators deal with that separately.",
  ],
);

export interface Duration {
  totalDays: number;
  years: number;
  months: number;
  days: number;
}

/** Calendar difference from `start` to `end`, both inclusive. */
export function serviceDuration(startIso: string, endIso: string): Duration {
  const start = isoDay(startIso, "startDate");
  const end = isoDay(endIso, "endDate");
  if (end < start) throw new InputError("endDate", "before_start");
  const exclusive = addDays(end, 1);
  // Count whole months forward from the start (a 31st moves to the last day of a shorter month), then
  // the days left over. This never goes negative, unlike borrowing days from the previous month.
  let total = 0;
  while (addMonths(start, total + 1) <= exclusive) total += 1;
  return { totalDays: daysBetween(start, exclusive), years: Math.floor(total / 12), months: total % 12, days: daysBetween(addMonths(start, total), exclusive) };
}

/** `t` plus `n` calendar months, keeping the day of month or clamping to the month's last day. */
function addMonths(t: number, n: number): number {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last));
}

export function runServiceDuration(input: { startDate: string; endDate: string }): ToolResult {
  const d = serviceDuration(input.startDate, input.endDate);
  return {
    rule: SERVICE_DURATION_RULE,
    headline: { label: "Service", value: `${d.years} years, ${d.months} months, ${d.days} days` },
    figures: [
      { label: "Total days (inclusive)", value: num(d.totalDays, 0) },
      { label: "In years (days ÷ 365)", value: num(d.totalDays / 365, 2) },
    ],
    steps: [
      { label: "From", value: input.startDate },
      { label: "To (inclusive)", value: input.endDate },
      { label: "Days counted", value: `${num(d.totalDays, 0)} (first and last day both included)` },
    ],
    warnings: [],
  };
}

// ---------------------------------------------------------------------------------------------------
// Wage rates: daily and hourly rates from a monthly amount, on the basis the user chooses.

export const WAGE_RATES_RULE = general(
  "GEN.WAGE_RATES",
  "Daily and hourly wage",
  ["The amount is divided exactly as you choose: days per month and hours per day are your inputs."],
  [
    "Does not decide which basis your contract or the law uses for a particular payment (overtime, leave, gratuity). Those calculators state their own basis.",
    "Use the basic wage or the total wage as your question requires; the tool does not add or remove allowances.",
  ],
);

export type DayBasis = "30" | "365/12" | "26";
const DAY_BASIS: Record<DayBasis, { days: number; text: string }> = {
  "30": { days: 30, text: "30 days a month" },
  "365/12": { days: 365 / 12, text: "365 ÷ 12 = 30.42 days a month" },
  "26": { days: 26, text: "26 working days a month (six-day week)" },
};

export function runWageRates(input: { monthly: number; dayBasis: DayBasis; hoursPerDay: number }): ToolResult {
  if (!(input.monthly > 0)) throw new InputError("monthly", "must_be_positive");
  if (!(input.hoursPerDay > 0 && input.hoursPerDay <= 24)) throw new InputError("hoursPerDay", "out_of_range");
  const basis = DAY_BASIS[input.dayBasis];
  if (!basis) throw new InputError("dayBasis", "unknown_option");
  const daily = input.monthly / basis.days;
  const hourly = daily / input.hoursPerDay;
  return {
    rule: WAGE_RATES_RULE,
    headline: { label: "Daily rate", value: qar(daily) },
    figures: [
      { label: "Hourly rate", value: qar(hourly) },
      { label: "Weekly (7 days)", value: qar(daily * 7) },
    ],
    steps: [
      { label: "Monthly amount", value: qar(input.monthly) },
      { label: "Days basis", value: basis.text },
      { label: "Daily = monthly ÷ days", value: `${qar(input.monthly)} ÷ ${num(basis.days)} = ${qar(daily)}` },
      { label: "Hourly = daily ÷ hours", value: `${qar(roundQar(daily))} ÷ ${num(input.hoursPerDay)} = ${qar(hourly)}` },
    ],
    warnings: [],
  };
}

// ---------------------------------------------------------------------------------------------------
// Renewal planner: when to start renewing a document so it never lapses.

export const RENEWAL_RULE = general(
  "GEN.RENEWAL_PLANNER",
  "Document renewal planner",
  [
    "You choose how many days before expiry to start, to suit how long renewals take you.",
    "A document is shown as due within 30 days of expiry, the same as in Saqrih One.",
  ],
  ["Does not know government processing times, fees or grace periods, which change; check the issuing authority."],
);

export function runRenewal(input: { expiresOn: string; today: string; leadDays: number }): ToolResult {
  const exp = isoDay(input.expiresOn, "expiresOn");
  const today = isoDay(input.today, "today");
  if (!Number.isInteger(input.leadDays) || input.leadDays < 0 || input.leadDays > 365) throw new InputError("leadDays", "out_of_range");
  const left = daysBetween(today, exp);
  const startBy = addDays(exp, -input.leadDays);
  const startIn = daysBetween(today, startBy);
  const status = left < 0 ? "Expired" : left <= 30 ? "Due soon" : "Valid";
  const warnings: string[] = [];
  if (left < 0) warnings.push(`Expired ${num(-left, 0)} days ago. Start the renewal now.`);
  else if (startIn < 0) warnings.push(`You are ${num(-startIn, 0)} days past your planned start date. Start the renewal now.`);
  return {
    rule: RENEWAL_RULE,
    headline: { label: "Start the renewal by", value: toIso(startBy) },
    figures: [
      { label: "Status", value: status },
      { label: left < 0 ? "Days since expiry" : "Days until expiry", value: num(Math.abs(left), 0) },
    ],
    steps: [
      { label: "Expires on", value: input.expiresOn },
      { label: "Start this many days before", value: num(input.leadDays, 0) },
      { label: "Start by = expiry − lead days", value: toIso(startBy) },
    ],
    warnings,
  };
}
