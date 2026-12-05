import { daysBetween, isoDay, roundQar } from "./rules";

const YEAR = 365;
const FIVE_YEARS = 5 * YEAR;

/** Annual leave earned in the first `served` days of service: the same rule as ANNUAL_LEAVE_RULE (Art. 79), added up over the years. */
function earned(served: number, contractDays: number): number {
  const n = Math.max(0, served);
  return (Math.max(21, contractDays) * Math.min(n, FIVE_YEARS) + Math.max(28, contractDays) * Math.max(0, n - FIVE_YEARS)) / YEAR;
}

export interface LeaveAccount {
  joinedOn: string;
  /** The balance at the end of `openingOn`, as the company knows it. */
  openingDays: number;
  openingOn: string;
  contractDays: number | null;
  /** Approved annual leave days after `openingOn`. */
  taken: number;
}

/** Annual leave left at the end of `asOf`. */
export function leaveBalance(a: LeaveAccount, asOf: string): number {
  const start = isoDay(a.joinedOn, "joinedOn");
  const served = (iso: string, field: string) => daysBetween(start, isoDay(iso, field)) + 1; // both ends counted
  const c = a.contractDays ?? 0;
  return roundQar(a.openingDays + earned(served(asOf, "asOf"), c) - earned(served(a.openingOn, "openingOn"), c) - a.taken);
}
