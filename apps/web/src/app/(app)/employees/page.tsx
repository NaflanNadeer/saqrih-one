import { Denied, Empty, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Employee { id: string; staffNo: string; fullName: string; jobTitle: string | null; status: string }

export default async function Employees({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base, ws } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const params = new URLSearchParams({ limit: "50" });
  if (q.q) params.set("q", q.q.slice(0, 100));
  if (q.after) params.set("after", q.after.slice(0, 200));
  const r = await load(() => api<{ items: Employee[]; next: string | null }>(`${base}/employees?${params}`));
  return (
    <>
      <h1>{t("employees")}</h1>
      {can(ws.role, "employee.write") ? (
        <p>
          <a className="button" href="/employees/new">{t("newEmployee")}</a>{" "}
          {can(ws.role, "employee.import") ? <a className="button secondary" href="/imports">{t("imports")}</a> : null}
        </p>
      ) : null}
      <form method="get" action="/employees">
        <Row>
          <label>
            {t("search")}
            <input type="search" name="q" defaultValue={q.q ?? ""} maxLength={100} />
          </label>
          <button>{t("search")}</button>
        </Row>
      </form>
      {r.denied ? (
        <Denied t={t} />
      ) : r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("staffNo")}</th>
              <th>{t("name")}</th>
              <th>{t("jobTitle")}</th>
              <th>{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((e) => (
              <tr key={e.id}>
                <td data-label={t("staffNo")}>{e.staffNo}</td>
                <td data-label={t("name")}>
                  <a href={`/employees/${e.id}`}>{e.fullName}</a>
                </td>
                <td data-label={t("jobTitle")}>{e.jobTitle ?? "–"}</td>
                <td data-label={t("status")}>{label("employeeStatus", e.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {r.data?.next ? (
        <p>
          <a className="button secondary" href={`/employees?${new URLSearchParams({ ...(q.q ? { q: q.q } : {}), after: r.data.next })}`}>
            {t("next")}
          </a>
        </p>
      ) : null}
    </>
  );
}
