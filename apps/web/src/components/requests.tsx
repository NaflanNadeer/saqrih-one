import type { STAFF_REQUEST_TYPES } from "@saqrih/types";
import type { ReactNode } from "react";
import type { MessageKey } from "@/i18n/messages";
import { Empty, Muted, Row } from "./ui";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;
type Status = "open" | "in_progress" | "done" | "declined" | "withdrawn";

export interface StaffRequest {
  id: string; employeeId: string; employeeName: string; staffNo: string; type: (typeof STAFF_REQUEST_TYPES)[number]; urgent: boolean; status: Status;
  assignee: string | null; dueOn: string | null; createdAt: string;
}
export interface StaffRequestDetail extends StaffRequest {
  events: { fromWorker: boolean; status: Status | null; text: string | null; createdAt: string }[];
  files: { id: string; fileName: string | null; scanStatus: "pending" | "clean" | "infected" | "error"; fromWorker: boolean }[];
}

/** Date and time in Qatar. */
const when = (iso: string) => new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");

export function RequestTable({ t, items, base, withName }: { t: T; items: StaffRequest[]; base: string; withName?: boolean }) {
  if (items.length === 0) return <Empty t={t} />;
  return (
    <table>
      <thead>
        <tr>
          <th>{t("request")}</th>
          {withName ? <th>{t("employee")}</th> : null}
          <th>{t("status")}</th>
          <th>{t("requestSent")}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((r) => (
          <tr key={r.id}>
            <td>
              <a href={`${base}/${r.id}`}>{t(`request_${r.type}`)}</a>
              {r.urgent ? <strong> · {t("requestUrgent")}</strong> : null}
            </td>
            {withName ? (
              <td>
                {r.employeeName} ({r.staffNo})
              </td>
            ) : null}
            <td>{t(`requestStatus_${r.status}`)}</td>
            <td>{when(r.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The timeline, the files and the reply form: the same for HR and the worker. `extra` is what only one side can do. */
export function RequestThread({ t, r, action, back, extra }: { t: T; r: StaffRequestDetail; action: string; back: string; extra?: ReactNode }) {
  const who = (fromWorker: boolean) => (fromWorker ? r.employeeName : t("requestHr"));
  const open = r.status === "open" || r.status === "in_progress";
  return (
    <>
      <p>
        {t(`requestStatus_${r.status}`)}
        {r.urgent ? ` · ${t("requestUrgent")}` : ""}
        {r.assignee ? ` · ${t("requestHandledBy", { name: r.assignee })}` : ""}
        {r.dueOn ? ` · ${t("requestDue", { date: r.dueOn })}` : ""}
      </p>
      <section>
        <h2>{t("timeline")}</h2>
        <ol>
          {r.events.map((e, i) => (
            <li key={i}>
              <Muted>{when(e.createdAt)}</Muted> <strong>{who(e.fromWorker)}</strong>
              {e.status ? ` · ${t(`requestStatus_${e.status}`)}` : ""}
              {e.text ? <p className="pre-line">{e.text}</p> : null}
            </li>
          ))}
        </ol>
      </section>
      {r.files.length > 0 ? (
        <section>
          <h2>{t("requestFiles")}</h2>
          <ul>
            {r.files.map((f) => (
              <li key={f.id}>
                {f.scanStatus === "clean" ? <a href={`/files/request/${r.id}/${f.id}`}>{f.fileName ?? t("viewFile")}</a> : f.fileName} ({who(f.fromWorker)})
                {f.scanStatus === "pending" ? ` · ${t("fileScanning")}` : f.scanStatus === "clean" ? "" : ` · ${t("fileBlocked")}`}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {open ? (
        <section>
          <h2>{t("requestReply")}</h2>
          <form method="post" action={action} encType="multipart/form-data">
            <input type="hidden" name="back" value={back} />
            <input type="hidden" name="id" value={r.id} />
            <Row>
              <label>
                {t("comment")}
                <textarea name="text" maxLength={2000} rows={3} />
              </label>
              <label>
                {t("requestFile")}
                <input type="file" name="file" accept="image/jpeg,image/png,application/pdf" />
              </label>
              <button>{t("requestSend")}</button>
            </Row>
          </form>
        </section>
      ) : null}
      {open ? extra : null}
    </>
  );
}
