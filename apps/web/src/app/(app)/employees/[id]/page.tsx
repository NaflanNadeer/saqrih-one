import { notFound } from "next/navigation";
import { type DocumentItem, DocumentTable } from "@/components/documents";
import { type EmployeeValues, EmployeeFields } from "@/components/forms";
import { Empty, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Employee extends EmployeeValues {
  id: string;
  staffNo: string;
  fullName: string;
  version: number;
}
interface DocType { id: string; code: string; name: string; subject: string; hasNumber: boolean }

export default async function EmployeePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { ws, base } = await requireWorkspace();
  const { t, lang, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<Employee>(`${base}/employees/${id}`));
  if (r.denied) return <p>{t("denied")}</p>;
  const e = r.data;
  const write = can(ws.role, "employee.write");
  const docWrite = can(ws.role, "document.write");
  const [branches, departments, docs, types] = await Promise.all([
    api<{ items: { id: string; name: string }[] }>(`${base}/branches`),
    api<{ items: { id: string; name: string }[] }>(`${base}/departments`),
    can(ws.role, "document.read") ? api<{ items: DocumentItem[] }>(`${base}/documents?employeeId=${id}&limit=200`) : Promise.resolve({ items: [] as DocumentItem[] }),
    docWrite ? api<{ items: DocType[] }>(`${base}/document-types`) : Promise.resolve({ items: [] as DocType[] }),
  ]);
  const back = `/employees/${id}`;
  return (
    <Stack>
      <p>
        <a href="/employees">← {t("employees")}</a>
      </p>
      <h1>
        {e.fullName} <span className="normal">({e.staffNo})</span>
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {write ? (
        <section>
          <h2>{t("edit")}</h2>
          <PostForm action="/actions/employees/update" back={back}>
            <input type="hidden" name="id" value={e.id} />
            <input type="hidden" name="version" value={e.version} />
            <EmployeeFields t={t} label={label} v={e} branches={branches.items} departments={departments.items} />
            <p>
              <button>{t("save")}</button>
            </p>
          </PostForm>
        </section>
      ) : null}
      <section>
        <h2>{t("documents")}</h2>
        {docs.items.length === 0 ? <Empty t={t} /> : <DocumentTable items={docs.items} t={t} lang={lang} linkBase="/documents" />}
        {docWrite ? (
          <>
            <h3>{t("addDocument")}</h3>
            <PostForm action="/actions/documents/create" back={back}>
              <input type="hidden" name="employeeId" value={e.id} />
              <Row>
                <label>
                  {t("type")}
                  <select name="typeId" required>
                    {types.items
                      .filter((x) => x.subject === "employee")
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {t("number")}
                  <input name="number" maxLength={50} autoComplete="off" />
                </label>
                <label>
                  {t("issuedOn")}
                  <input type="date" name="issuedOn" />
                </label>
                <label>
                  {t("expires")}
                  <input type="date" name="expiresOn" />
                </label>
                <button>{t("add")}</button>
              </Row>
            </PostForm>
          </>
        ) : null}
      </section>
    </Stack>
  );
}
