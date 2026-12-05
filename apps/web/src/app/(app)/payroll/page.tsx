import { WPS_PAYER_BANKS } from "@saqrih/calculations";
import { Denied, Empty, Flash, PostForm, Row, Stack } from "@/components/ui";
import { type MessageKey, isMessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Employer { employerEid: string; payerEid: string; payerBank: string; ibanMasked: string }

export default async function Payrolls({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => Promise.all([api<{ items: { id: string; month: string; approved: boolean }[] }>(`${base}/payrolls`), api<{ employer: Employer | null }>(`${base}/payroll-employer`)]));
  if (r.denied) return <Denied t={t} />;
  const [{ items }, { employer }] = r.data;
  const write = can(ws.role, "payroll.write");
  return (
    <Stack>
      <h1>{t("payroll")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {q.rows ? (
        <ul>
          {q.rows.split("-").map((x) => {
            const [row, code] = x.split(".");
            return isMessageKey(`s_${code}`) ? <li key={x}>{t("salaryRow", { n: Number(row) })} {t(`s_${code}` as MessageKey)}</li> : null;
          })}
        </ul>
      ) : null}
      {q.salaries ? <p>{t("salariesSaved", { n: Number(q.salaries) })}</p> : null}
      <p className="help">{t("payrollTestOnly")}</p>
      {items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("month")}</th>
              <th>{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id}>
                <td>
                  <a href={`/payroll/${p.id}`}>{p.month}</a>
                </td>
                <td>{t(p.approved ? "payrollApproved" : "payrollDraft")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {write ? (
        <>
          <section>
            <h2>{t("payrollStart")}</h2>
            <PostForm action="/actions/payroll/create" back="/payroll">
              <Row>
                <label>
                  {t("month")}
                  <input type="month" name="month" required pattern="20[0-9]{2}-(0[1-9]|1[0-2])" placeholder="2026-12" />
                </label>
                <button>{t("payrollStart")}</button>
              </Row>
            </PostForm>
          </section>
          <section>
            <h2>{t("salaryImport")}</h2>
            <p className="help">{t("salaryImportHelp")}</p>
            <p>
              <a href="/files/salaries">{t("salaryDownload")}</a>
            </p>
            <form method="post" action="/actions/payroll/salaries" encType="multipart/form-data">
              <input type="hidden" name="back" value="/payroll" />
              <Row>
                <label>
                  {t("salaryFile")}
                  <input type="file" name="file" required accept=".csv,.xlsx" />
                </label>
                <button className="secondary">{t("salaryImport")}</button>
              </Row>
            </form>
          </section>
          <section>
            <h2>{t("wpsDetails")}</h2>
            <PostForm action="/actions/payroll/employer" back="/payroll">
              <Row>
                <label>
                  {t("employerEid")}
                  <input name="employerEid" required inputMode="numeric" pattern="[0-9]{7,8}" defaultValue={employer?.employerEid} />
                </label>
                <label>
                  {t("payerEid")}
                  <input name="payerEid" required inputMode="numeric" pattern="[0-9]{7,8}" defaultValue={employer?.payerEid} />
                </label>
                <label>
                  {t("payerBank")}
                  <select name="payerBank" defaultValue={employer?.payerBank}>
                    {WPS_PAYER_BANKS.map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("payerIban")}
                  <input name="payerIban" autoComplete="off" maxLength={60} required={!employer} placeholder={employer?.ibanMasked} />
                </label>
                <button className="secondary">{t("save")}</button>
              </Row>
              {employer ? <p className="help">{t("keepAccount")}</p> : null}
            </PostForm>
          </section>
        </>
      ) : null}
    </Stack>
  );
}
