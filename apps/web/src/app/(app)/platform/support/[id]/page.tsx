import { notFound } from "next/navigation";
import { Muted } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Employee { id: string; staffNo: string; fullName: string; jobTitle: string | null; status: string }

/** Read-only view through an approved break-glass grant. Every load is recorded in the customer's audit log. */
export default async function SupportView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const r = await load(() => api<{ items: Employee[] }>(`${base}/support-access/${id}/employees`));
  if (r.denied) return <p>{t("denied")}</p>;
  return (
    <>
      <p>
        <a href="/platform/support">← {t("supportAccess")}</a>
      </p>
      <h1>{t("employees")}</h1>
      <p>
        <Muted>Read-only. This view is recorded in the customer&apos;s audit log.</Muted>
      </p>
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
              <td>{e.staffNo}</td>
              <td>{e.fullName}</td>
              <td>{e.jobTitle ?? "–"}</td>
              <td>{label("employeeStatus", e.status)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
