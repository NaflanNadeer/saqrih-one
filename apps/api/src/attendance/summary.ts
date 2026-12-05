/** Qatar is UTC+3 all year. */
const QATAR_MS = 3 * 3_600_000;
/** Qatar Labour Law art. 73: 8 hours a day. Time beyond that on a day is overtime. */
export const DAY_MINUTES = 8 * 60;

export const qatarDay = (d: Date) => new Date(d.getTime() + QATAR_MS).toISOString().slice(0, 10);
export const qatarMonth = (d: Date) => qatarDay(d).slice(0, 7);
/** The month's start and the next month's start, in Qatar time. */
export function monthRange(month: string): [Date, Date] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const at = (yy: number, mm: number) => new Date(Date.UTC(yy, mm - 1, 1) - QATAR_MS);
  return [at(y, m), m === 12 ? at(y + 1, 1) : at(y, m + 1)];
}

export interface Summary { days: number; workedMinutes: number; overtimeMinutes: number; open: number }

/** An entry counts on the Qatar day it started, even past midnight. Open entries count nothing until closed. */
export function summarise(entries: { startsAt: Date; endsAt: Date | null }[]): Summary {
  const days = new Map<string, number>();
  let open = 0;
  for (const e of entries) {
    if (!e.endsAt) {
      open += 1;
      continue;
    }
    const d = qatarDay(e.startsAt);
    days.set(d, (days.get(d) ?? 0) + Math.floor((e.endsAt.getTime() - e.startsAt.getTime()) / 60_000));
  }
  const minutes = [...days.values()];
  return {
    days: days.size,
    workedMinutes: minutes.reduce((a, b) => a + b, 0),
    overtimeMinutes: minutes.reduce((a, b) => a + Math.max(0, b - DAY_MINUTES), 0),
    open,
  };
}
