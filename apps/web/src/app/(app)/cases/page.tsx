import { Denied, Flash, Muted, ui } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface CaseItem {
  id: string;
  refNo: string;
  title: string;
  serviceType: string;
  status: string;
  clientOrgId: string;
  agencyOrgId: string | null;
  dueOn: string | null;
}

/** Kanban board: one column per internal status, with counts. Moves happen on the case page (plain forms). */
export default async function Cases({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ columns: { status: string; count: number; items: CaseItem[] }[] }>(`${base}/cases/board`));
  return (
    <>
      <h1>{t("cases")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p>
        <Muted>{t("internalStatusNote")}</Muted>
      </p>
      {r.denied ? (
        <Denied t={t} />
      ) : (
        <div className={ui.board} role="list">
          {r.data.columns.map((col) => (
            <section key={col.status} className={ui.column} role="listitem" aria-label={`${col.status} (${col.count})`}>
              <div className={ui.columnHead}>
                <span>{col.status.replace(/_/g, " ")}</span>
                <span>{col.count}</span>
              </div>
              {col.items.map((c) => (
                <a key={c.id} className={ui.caseCard} href={`/cases/${c.id}`}>
                  <strong>{c.refNo}</strong>
                  <span>{c.title}</span>
                  <Muted>
                    {c.serviceType.replace(/_/g, " ")}
                    {c.dueOn ? ` · ${t("dueOn")} ${c.dueOn}` : ""}
                  </Muted>
                </a>
              ))}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
