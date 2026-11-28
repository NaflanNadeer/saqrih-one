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
  const { t, label } = await getT();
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
        <ul className={ui.board} tabIndex={0} aria-label={t("cases")}>
          {r.data.columns.map((col) => (
            <li key={col.status} className={ui.column}>
              <h2 className={ui.columnHead}>
                <span>{label("caseStatus", col.status)}</span>
                <span aria-label={`${col.count} cases`}>{col.count}</span>
              </h2>
              {col.items.map((c) => (
                <a key={c.id} className={ui.caseCard} href={`/cases/${c.id}`}>
                  <strong>{c.refNo}</strong>
                  <span>{c.title}</span>
                  <Muted>
                    {label("serviceType", c.serviceType)}
                    {c.dueOn ? ` · ${t("dueOn")} ${c.dueOn}` : ""}
                  </Muted>
                </a>
              ))}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
