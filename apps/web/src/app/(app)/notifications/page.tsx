import { Empty, Flash, Muted, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, requireWorkspace } from "@/lib/server";

interface Note { id: string; kind: string; documentId: string | null; data: Record<string, unknown>; createdAt: string; readAt: string | null }

function text(n: Note): { label: string; href: string | null } {
  const d = n.data;
  if (n.kind === "case.update") return { label: `${d.refNo}: ${d.title} (${String(d.event).replace(/_/g, " ")})`, href: `/cases/${d.caseId}` };
  const who = d.employeeName ? ` · ${d.employeeName}` : "";
  return { label: `${d.typeName}${who} · ${d.expiresOn}`, href: null };
}

export default async function Notifications({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await api<{ items: Note[]; unread: number }>(`${base}/notifications?limit=100`);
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
            const { label, href } = text(n);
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
    </>
  );
}
