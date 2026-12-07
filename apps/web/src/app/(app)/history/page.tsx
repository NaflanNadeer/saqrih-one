import { Flash, PostForm, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, requireWorkspace } from "@/lib/server";

interface Doc { type: string; last4: string | null; issuedOn: string | null; expiresOn: string | null }
interface Slip { month: string; days: number; basic: number; allowances: number; overtime: number; otherIncome: number; deductions: number; net: number }
interface EmploymentRecord {
  id: string; employer: string; employeeName: string; jobTitle: string | null; joinedOn: string | null; leftOn: string | null;
  endedHow: "left" | "unlinked"; documents: Doc[]; payslips: Slip[]; keptAt: string;
}

/**
 * M17.5: past employers (master prompt §14, eligible historical records). When someone leaves a company or ends
 * the link, they keep their own copy of what it recorded: role, dates, their documents and published payslips.
 */
export default async function History({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const { items } = await api<{ items: EmploymentRecord[] }>("/me/employment-records");
  return (
    <Stack>
      <h1>{t("pastEmployers")}</h1>
      <p>{t("pastEmployersIntro")}</p>
      <Flash t={t} flash={q.flash} error={q.error} />
      {items.length === 0 ? <p>{t("noPastEmployers")}</p> : null}
      {items.map((r) => (
        <section key={r.id} aria-labelledby={`r-${r.id}`}>
          <h2 id={`r-${r.id}`}>{r.employer}</h2>
          <p>
            {[r.employeeName, r.jobTitle].filter(Boolean).join(" · ")}
            <br />
            {t("employedFromTo", { from: r.joinedOn ?? "—", to: r.leftOn ?? "—" })} · {t(r.endedHow === "left" ? "endedLeft" : "endedUnlinked")}
          </p>
          <h3>{t("documents")}</h3>
          {r.documents.length === 0 ? (
            <p>{t("none")}</p>
          ) : (
            <table>
              <thead>
                <tr><th scope="col">{t("type")}</th><th scope="col">{t("docNumberLast4")}</th><th scope="col">{t("issuedOn")}</th><th scope="col">{t("expires")}</th></tr>
              </thead>
              <tbody>
                {r.documents.map((d, i) => (
                  <tr key={i}><td>{d.type}</td><td>{d.last4 ? `…${d.last4}` : "—"}</td><td>{d.issuedOn ?? "—"}</td><td>{d.expiresOn ?? "—"}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <h3>{t("payslips")}</h3>
          {r.payslips.length === 0 ? (
            <p>{t("none")}</p>
          ) : (
            <table>
              <thead>
                <tr><th scope="col">{t("month")}</th><th scope="col">{t("pay_basic")}</th><th scope="col">{t("payAllowances")}</th><th scope="col">{t("pay_deductions")}</th><th scope="col">{t("payNet")}</th></tr>
              </thead>
              <tbody>
                {r.payslips.map((p) => (
                  <tr key={p.month}><td>{p.month}</td><td>{p.basic.toFixed(2)}</td><td>{(p.allowances + p.overtime + p.otherIncome).toFixed(2)}</td><td>{p.deductions.toFixed(2)}</td><td>{p.net.toFixed(2)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <p>{t("pastEmployerNote")}</p>
          <PostForm action="/actions/history/remove" back="/history">
            <input type="hidden" name="id" value={r.id} />
            <button className="secondary" aria-label={`${t("deleteCopy")}: ${r.employer}`}>{t("deleteCopy")}</button>
          </PostForm>
        </section>
      ))}
    </Stack>
  );
}
