import { Denied, Flash, Muted, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

type Plan = "starter" | "standard" | "professional";
interface Billing {
  subscription: {
    plan: Plan; cycle: "monthly" | "annual"; status: "trialing" | "active" | "past_due" | "cancelled" | "expired"; periodStart: string; periodEnd: string;
    cancelAtPeriodEnd: boolean; nextPlan: Plan | null; nextCycle: "monthly" | "annual" | null; discountCode: string | null; discountPercent: number;
  } | null;
  plans: { plan: Plan; employees: number; monthly: number; annual: number }[];
  activeEmployees: number;
  invoices: { id: string; number: string; periodStart: string; periodEnd: string; total: number; status: "open" | "paid" | "void"; dueOn: string }[];
}
const money = (n: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 2 }).format(n);

/** The company's plan, usage and invoices. Company admins only. */
export default async function BillingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<Billing>(`${base}/billing`));
  if (r.denied) return <Denied t={t} />;
  const { subscription: s, plans, activeEmployees, invoices } = r.data;
  const live = s && ["trialing", "active", "past_due"].includes(s.status);
  const back = "/settings/billing";
  const limit = s ? plans.find((p) => p.plan === s.plan)?.employees : undefined;
  return (
    <Stack>
      <h1>{t("billing")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <section>
        <h2>{t("billingPlan")}</h2>
        {s ? (
          <>
            <p>
              <strong>{t(`plan_${s.plan}`)}</strong> · {t(`cycle_${s.cycle}`)} · {t(`subStatus_${s.status}`)}
              {s.status === "trialing" ? ` · ${t("billingTrialEnds", { date: s.periodEnd })}` : live ? ` · ${t(s.cancelAtPeriodEnd ? "billingEnds" : "billingRenews", { date: s.periodEnd })}` : ""}
            </p>
            <p>
              {t("billingUsage", { n: activeEmployees, of: limit ?? 0 })}
              {s.nextPlan || s.nextCycle ? ` · ${t("billingNext", { plan: t(`plan_${s.nextPlan ?? s.plan}`), cycle: t(`cycle_${s.nextCycle ?? s.cycle}`) })}` : ""}
              {s.discountCode ? ` · ${t("billingDiscount", { code: s.discountCode, n: s.discountPercent })}` : ""}
            </p>
            {s.status === "past_due" ? <p><strong>{t("billingPastDue")}</strong></p> : null}
          </>
        ) : (
          <p>{t("billingPilot", { n: activeEmployees })}</p>
        )}
      </section>
      <section>
        <h2>{t(live ? "billingChange" : "billingChoose")}</h2>
        <p><Muted>{t("billingPricesNote")}</Muted></p>
        <PostForm action={`/actions/billing/${live ? "change" : "start"}`} back={back}>
          <Row>
            <label>
              {t("billingPlan")}
              <select name="plan" defaultValue={s?.nextPlan ?? s?.plan ?? "standard"}>
                {plans.map((p) => (
                  <option key={p.plan} value={p.plan}>
                    {t(`plan_${p.plan}`)}: {t("billingPlanLine", { n: p.employees, monthly: money(p.monthly), annual: money(p.annual) })}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("billingCycle")}
              <select name="cycle" defaultValue={s?.nextCycle ?? s?.cycle ?? "monthly"}>
                <option value="monthly">{t("cycle_monthly")}</option>
                <option value="annual">{t("cycle_annual")}</option>
              </select>
            </label>
            <button>{t(live ? "save" : "billingStart")}</button>
          </Row>
        </PostForm>
        {live ? (
          <PostForm action={`/actions/billing/${s.cancelAtPeriodEnd ? "resume" : "cancel"}`} back={back}>
            <button className={s.cancelAtPeriodEnd ? "secondary" : "danger"}>{t(s.cancelAtPeriodEnd ? "billingResume" : "billingCancel")}</button>{" "}
            <Muted>{t("billingCancelNote")}</Muted>
          </PostForm>
        ) : null}
        {live && !s.discountCode ? (
          <PostForm action="/actions/billing/discount" back={back}>
            <Row>
              <label>
                {t("billingCode")}
                <input name="code" required maxLength={30} />
              </label>
              <button className="secondary">{t("billingApply")}</button>
            </Row>
          </PostForm>
        ) : null}
      </section>
      <section>
        <h2>{t("billingInvoices")}</h2>
        <p><Muted>{t("billingPayNote")}</Muted></p>
        {invoices.length === 0 ? (
          <p>{t("noItems")}</p>
        ) : (
          <table>
            <thead>
              <tr><th>{t("billingInvoice")}</th><th>{t("billingPeriod")}</th><th>{t("billingTotal")}</th><th>{t("status")}</th></tr>
            </thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td><a href={`/files/invoice/${i.id}`}>{i.number}</a></td>
                  <td>{i.periodStart} – {i.periodEnd}</td>
                  <td>QAR {money(i.total)}</td>
                  <td>{t(`invoice_${i.status}`)}{i.status === "open" ? ` · ${t("billingDue", { date: i.dueOn })}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </Stack>
  );
}
