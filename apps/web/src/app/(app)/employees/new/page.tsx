import { EmployeeFields } from "@/components/forms";
import { Denied, Flash, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, requireWorkspace } from "@/lib/server";

export default async function NewEmployee({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  if (!can(ws.role, "employee.write")) return <Denied t={t} />;
  const [branches, departments] = await Promise.all([
    api<{ items: { id: string; name: string }[] }>(`${base}/branches`),
    api<{ items: { id: string; name: string }[] }>(`${base}/departments`),
  ]);
  return (
    <>
      <p>
        <a href="/employees">← {t("employees")}</a>
      </p>
      <h1>{t("newEmployee")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <PostForm action="/actions/employees/create" back="/employees/new">
        <EmployeeFields t={t} label={label} branches={branches.items} departments={departments.items} />
        <p>
          <button>{t("save")}</button>
        </p>
      </PostForm>
    </>
  );
}
