import { LEAVE_TYPES } from "@saqrih/types";
import type { ReactNode } from "react";
import type { MessageKey } from "@/i18n/messages";
import { DateText, Empty, PostForm, Row } from "./ui";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

export interface Leave {
  id: string; employeeId: string; employeeName: string; staffNo: string; type: (typeof LEAVE_TYPES)[number]; startsOn: string; endsOn: string; days: number;
  note: string | null; status: "pending" | "approved" | "rejected" | "cancelled"; reason: string | null;
}
export interface LeaveView {
  balance: number | null;
  account: { days: number; asOf: string; contractDays: number | null } | null;
  items: Leave[];
}

export const LeaveBalance = ({ t, balance }: { t: T; balance: number | null }) => <p>{balance === null ? t("leaveNoBalance") : <strong>{t("leaveBalance", { n: balance })}</strong>}</p>;

/** The form to ask for leave (worker) or record it (HR). */
export function LeaveForm({ t, action, back, employeeId }: { t: T; action: string; back: string; employeeId?: string }) {
  return (
    <PostForm action={action} back={back}>
      {employeeId ? <input type="hidden" name="employeeId" value={employeeId} /> : null}
      <Row>
        <label>
          {t("leaveType")}
          <select name="type" required>
            {LEAVE_TYPES.map((x) => (
              <option key={x} value={x}>
                {t(`leave_${x}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("leaveFrom")}
          <input type="date" name="startsOn" required />
        </label>
        <label>
          {t("leaveTo")}
          <input type="date" name="endsOn" required />
        </label>
        <label>
          {t("leaveNote")}
          <input name="note" maxLength={500} />
        </label>
        <button>{t(employeeId ? "leaveRecord" : "leaveAsk")}</button>
      </Row>
    </PostForm>
  );
}

export function LeaveTable({ t, lang, items, withName, action }: { t: T; lang: string; items: Leave[]; withName?: boolean; action?: (l: Leave) => ReactNode }) {
  if (items.length === 0) return <Empty t={t} />;
  return (
    <table>
      <thead>
        <tr>
          {withName ? <th>{t("employee")}</th> : null}
          <th>{t("leaveType")}</th>
          <th>{t("leaveFrom")}</th>
          <th>{t("leaveTo")}</th>
          <th>{t("leaveDays")}</th>
          <th>{t("status")}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((l) => (
          <tr key={l.id}>
            {withName ? (
              <td>
                <a href={`/employees/${l.employeeId}`}>{l.employeeName}</a> ({l.staffNo})
              </td>
            ) : null}
            <td>
              {t(`leave_${l.type}`)}
              {l.note ? ` · “${l.note}”` : ""}
            </td>
            <td>
              <DateText iso={l.startsOn} lang={lang} />
            </td>
            <td>
              <DateText iso={l.endsOn} lang={lang} />
            </td>
            <td>{l.days}</td>
            <td>
              {t(`leaveStatus_${l.status}`)}
              {l.reason ? ` · “${l.reason}”` : ""}
              {action?.(l)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
