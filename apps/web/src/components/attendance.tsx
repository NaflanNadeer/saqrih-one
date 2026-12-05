import type { MessageKey } from "@/i18n/messages";
import { Empty, Muted } from "./ui";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;
export interface Summary { days: number; workedMinutes: number; overtimeMinutes: number; open: number }
export interface Entry { id: string; startsAt: string; endsAt: string | null; source: "clock" | "hr"; changed: boolean }
export interface Month { entries: Entry[]; summary: Summary; approval: { overtimeMinutes: number; by: string; at: string } | null }

/** Qatar time, as "2026-12-05 08:30" (or the value for a datetime-local input with `input`). */
export const qatar = (iso: string, input = false) => new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16).replace("T", input ? "T" : " ");
export const hours = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
export const thisMonth = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
export const validMonth = (m: string | undefined) => (m && /^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(m) ? m : thisMonth());

export function Totals({ t, s }: { t: T; s: Summary }) {
  return (
    <p>
      {t("attendanceTotals", { days: s.days, worked: hours(s.workedMinutes), overtime: hours(s.overtimeMinutes) })}
      {s.open ? ` · ${t("attendanceOpen", { n: s.open })}` : ""}
    </p>
  );
}

export function MonthPicker({ t, month, action, extra }: { t: T; month: string; action: string; extra?: Record<string, string> }) {
  return (
    <form method="get" action={action}>
      {Object.entries(extra ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label>
        {t("month")} <input type="month" name="month" defaultValue={month} required />
      </label>{" "}
      <button className="secondary">{t("show")}</button>
    </form>
  );
}

/** The entries. `fix` renders HR's correction form for one entry. */
export function Entries({ t, entries, fix }: { t: T; entries: Entry[]; fix?: (e: Entry) => React.ReactNode }) {
  if (entries.length === 0) return <Empty t={t} />;
  return (
    <table>
      <thead>
        <tr>
          <th>{t("attendanceIn")}</th>
          <th>{t("attendanceOut")}</th>
          <th>{t("attendanceHours")}</th>
          {fix ? <th>{t("attendanceCorrect")}</th> : null}
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td>{qatar(e.startsAt)}</td>
            <td>
              {e.endsAt ? qatar(e.endsAt) : <strong>{t("attendanceStillIn")}</strong>}
              {e.source === "hr" ? <Muted> · {t("attendanceByHr")}</Muted> : e.changed ? <Muted> · {t("attendanceCorrected")}</Muted> : null}
            </td>
            <td>{e.endsAt ? hours(Math.floor((Date.parse(e.endsAt) - Date.parse(e.startsAt)) / 60_000)) : ""}</td>
            {fix ? <td>{fix(e)}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
