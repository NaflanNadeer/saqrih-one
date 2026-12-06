import { WPS_BANKS } from "@saqrih/calculations";
import { notFound } from "next/navigation";
import { type DocumentItem, DocumentTable } from "@/components/documents";
import { type EmployeeValues, EmployeeFields } from "@/components/forms";
import { LeaveBalance, LeaveForm, LeaveTable, type LeaveView } from "@/components/leave";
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
interface Pay { basic: number; housing: number; food: number; transport: number; bank: string; accountMasked: string }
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
  const [branches, departments, docs, types, self, { pay }, leave, link] = await Promise.all([
    api<{ items: { id: string; name: string }[] }>(`${base}/branches`),
    api<{ items: { id: string; name: string }[] }>(`${base}/departments`),
    can(ws.role, "document.read") ? api<{ items: DocumentItem[] }>(`${base}/documents?employeeId=${id}&limit=200`) : Promise.resolve({ items: [] as DocumentItem[] }),
    docWrite ? api<{ items: DocType[] }>(`${base}/document-types`) : Promise.resolve({ items: [] as DocType[] }),
    api<{ status: "none" | "invited" | "active" | "suspended"; email: string | null }>(`${base}/employees/${id}/self-service`),
    can(ws.role, "payroll.read") ? api<{ pay: Pay | null }>(`${base}/employees/${id}/pay`) : Promise.resolve({ pay: null }),
    can(ws.role, "leave.manage") ? api<LeaveView>(`${base}/employees/${id}/leave`) : Promise.resolve(null),
    write && ws.kind === "company" ? api<{ code: string | null; expiresAt: string | null }>(`${base}/employees/${id}/link-code`) : Promise.resolve(null),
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
      <section aria-labelledby="self-service">
        <h2 id="self-service">{t("selfService")}</h2>
        <p>
          {self.status === "active" ? t("selfActive", { email: self.email ?? "" }) : self.status === "invited" ? t("selfInvited", { email: self.email ?? "" }) : self.status === "suspended" ? t("selfSuspended", { email: self.email ?? "" }) : t("selfNone")}
        </p>
        {write && self.status !== "active" && e.status !== "left" ? (
          <PostForm action="/actions/employees/selfService" back={back}>
            <input type="hidden" name="id" value={e.id} />
            <p className="help">{t("selfServiceHelp")}</p>
            <Row>
              <label>
                {t("email")}
                <input type="email" name="email" required maxLength={254} readOnly={self.status === "suspended"} defaultValue={self.email ?? e.workEmail ?? ""} />
              </label>
              <button className="secondary">{t(self.status === "suspended" ? "restoreAccess" : "inviteSelf")}</button>
            </Row>
          </PostForm>
        ) : null}
        {link && self.status !== "active" && e.status !== "left" ? (
          <>
            <h3>{t("linkCode")}</h3>
            <p className="help">{t("linkCodeHelp")}</p>
            {link.code && link.expiresAt ? (
              <p>
                <strong>{t("linkCodeShow", { code: link.code, date: link.expiresAt.slice(0, 10) })}</strong>
              </p>
            ) : null}
            <Row>
              <PostForm action="/actions/employees/linkCode" back={back}>
                <input type="hidden" name="id" value={e.id} />
                <button className="secondary">{t(link.code ? "linkCodeNew" : "linkCodeCreate")}</button>
              </PostForm>
              {link.code ? (
                <PostForm action="/actions/employees/linkCodeCancel" back={back}>
                  <input type="hidden" name="id" value={e.id} />
                  <button className="secondary">{t("linkCodeCancel")}</button>
                </PostForm>
              ) : null}
            </Row>
          </>
        ) : null}
      </section>
      {can(ws.role, "payroll.read") ? (
        <section>
          <h2>{t("salary")}</h2>
          <p>{pay ? `QAR ${(pay.basic + pay.housing + pay.food + pay.transport).toFixed(2)} · ${pay.bank} ${pay.accountMasked}` : t("noSalary")}</p>
          {can(ws.role, "payroll.write") ? (
            <PostForm action="/actions/payroll/pay" back={back}>
              <input type="hidden" name="id" value={e.id} />
              <Row>
                {(["basic", "housing", "food", "transport"] as const).map((k) => (
                  <label key={k}>
                    {t(`pay_${k}`)}
                    <input type="number" name={k} required min={k === "basic" ? 0.01 : 0} step="0.01" defaultValue={pay?.[k] ?? (k === "basic" ? undefined : 0)} />
                  </label>
                ))}
                <label>
                  {t("bank")}
                  <select name="bank" defaultValue={pay?.bank}>
                    {Object.keys(WPS_BANKS).map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("bankAccount")}
                  <input name="account" autoComplete="off" maxLength={60} required={!pay} placeholder={pay?.accountMasked} />
                </label>
                <button className="secondary">{t("save")}</button>
              </Row>
              <p className="help">{t(pay ? "keepAccount" : "accountHelp")}</p>
            </PostForm>
          ) : null}
        </section>
      ) : null}
      {leave ? (
        <section>
          <h2>{t("leave")}</h2>
          <LeaveBalance t={t} balance={leave.balance} />
          <LeaveTable t={t} lang={lang} items={leave.items} />
          <h3>{t("leaveRecord")}</h3>
          <LeaveForm t={t} action="/actions/leave/add" back={back} employeeId={e.id} />
          <h3>{t("leaveSetBalance")}</h3>
          <PostForm action="/actions/leave/balance" back={back}>
            <input type="hidden" name="employeeId" value={e.id} />
            <Row>
              <label>
                {t("leaveOpening")}
                <input type="number" name="days" step="0.01" min={-366} max={366} required defaultValue={leave.account?.days} />
              </label>
              <label>
                {t("leaveAsOf")}
                <input type="date" name="asOf" required defaultValue={leave.account?.asOf} />
              </label>
              <label>
                {t("leaveContract")}
                <input type="number" name="contractDays" min={1} max={60} defaultValue={leave.account?.contractDays ?? undefined} />
              </label>
              <button className="secondary">{t("save")}</button>
            </Row>
            <p className="help">{t("leaveRule")}</p>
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
