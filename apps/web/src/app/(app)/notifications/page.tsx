import { Empty, Flash, Muted, PostForm } from "@/components/ui";
import { type MessageKey, isMessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { api, requireWorkspace } from "@/lib/server";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

interface Note { id: string; kind: string; documentId: string | null; data: Record<string, unknown>; createdAt: string; readAt: string | null }

function text(n: Note, t: T): { label: string; href: string | null } {
  const d = n.data;
  const v = (k: string) => String(d[k] ?? "");
  if (n.kind === "renewal.submitted") return { label: t("renewalSubmittedNote", { name: v("employeeName"), type: v("documentType"), date: v("newExpiresOn") }), href: "/renewals" };
  if (n.kind === "renewal.reviewed")
    return d.status === "accepted"
      ? { label: t("renewalAcceptedNote", { type: v("documentType"), date: v("newExpiresOn") }), href: "/my" }
      : { label: t("renewalRejectedNote", { type: v("documentType"), reason: v("reason") }), href: "/my" };
  if (n.kind === "leave.requested") return { label: t("leaveRequestedNote", { name: v("employeeName"), from: v("startsOn"), to: v("endsOn") }), href: "/leave" };
  if (n.kind === "leave.decided")
    return { label: t(d.status === "approved" ? "leaveApprovedNote" : d.status === "rejected" ? "leaveRejectedNote" : "leaveCancelledNote", { from: v("startsOn"), to: v("endsOn") }), href: "/my/leave" };
  if (n.kind === "request.update") {
    const type = `request_${v("type")}`;
    const what = isMessageKey(type) ? t(type) : v("type");
    const status = `requestStatus_${v("status")}`;
    const label = `${d.toWorker ? "" : `${v("employeeName")} · `}${t("requestNote", { what })} (${isMessageKey(status) ? t(status) : v("status")})`;
    return { label, href: `${d.toWorker ? "/my" : ""}/requests/${v("requestId")}` };
  }
  if (n.kind === "billing") return { label: t(`billingNote_${v("event") === "trial_ends" ? "trial" : v("event") === "ends" ? "ends" : "renews"}`, { date: v("on") }), href: "/settings/billing" };
  if (n.kind === "announcement") return { label: t(d.needsAck ? "announcementNoteConfirm" : "announcementNote"), href: "/announcements" };
  if (n.kind === "case.update") return { label: `${d.refNo}: ${d.title} (${String(d.event).replace(/_/g, " ")})`, href: `/cases/${d.caseId}` };
  const who = d.employeeName ? ` · ${d.employeeName}` : "";
  return { label: `${d.typeName}${who} · ${d.expiresOn}`, href: null };
}

export default async function Notifications({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const [r, prefs] = await Promise.all([
    api<{ items: Note[]; unread: number }>(`${base}/notifications?limit=100`),
    api<{ emailDocumentExpiry: boolean; emailCaseUpdates: boolean; emailRenewals: boolean }>(`${base}/notifications/preferences`),
  ]);
  const boxes = ["emailDocumentExpiry", "emailCaseUpdates", "emailRenewals"] as const;
  return (
    <>
      <h1>
        {t("notifications")} <Muted>({r.unread})</Muted>
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {r.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <ul className="spaced">
          {r.items.map((n) => {
            const { label, href } = text(n, t);
            return (
              <li key={n.id}>
                {n.readAt ? null : (
                  <strong>
                    <span aria-hidden="true">● </span>
                    <span className="visually-hidden">{t("unread")}: </span>
                  </strong>
                )}
                {href ? <a href={href}>{label}</a> : label} <Muted>{n.createdAt.slice(0, 10)}</Muted>
                {n.readAt ? null : (
                  <PostForm action="/actions/notifications/read" back="/notifications">
                    <input type="hidden" name="id" value={n.id} />
                    <button className="secondary">{t("markRead")}</button>
                  </PostForm>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <PostForm action="/actions/notifications/preferences" back="/notifications">
        <fieldset>
          <legend>{t("emailPrefs")}</legend>
          <p>
            <Muted>{t("emailPrefsHelp")}</Muted>
          </p>
          {boxes.map((k) => (
            <label key={k} className="check">
              <input type="checkbox" name={k} value="true" defaultChecked={prefs[k]} /> {t(k)}
            </label>
          ))}
          <button>{t("savePrefs")}</button>
        </fieldset>
      </PostForm>
    </>
  );
}
