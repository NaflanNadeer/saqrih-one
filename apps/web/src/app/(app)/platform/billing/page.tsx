import { Denied, Empty, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Data {
  subscriptions: { orgId: string; name: string; plan: string; cycle: string; status: string; periodEnd: string; openInvoices: number; openTotal: number }[];
  openInvoices: { id: string; number: string; name: string; total: number; dueOn: string }[];
}

/** Saqrih staff: who is on which plan, invoices waiting for payment, and discount codes. */
export default async function PlatformBilling({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<Data>(`${base}/platform/billing`));
  if (r.denied) return <Denied t={t} />;
  const back = "/platform/billing";
  return (
    <Stack>
      <h1>{t("billing")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <section>
        <h2>{t("billingOpen")}</h2>
        {r.data.openInvoices.length === 0 ? <Empty t={t} /> : (
          <table>
            <thead><tr><th>{t("billingInvoice")}</th><th>{t("organisations")}</th><th>{t("billingTotal")}</th><th>{t("billingRecordPaid")}</th></tr></thead>
            <tbody>
              {r.data.openInvoices.map((i) => (
                <tr key={i.id}>
                  <td>{i.number}</td>
                  <td>{i.name}</td>
                  <td>QAR {i.total.toFixed(2)} · {t("billingDue", { date: i.dueOn })}</td>
                  <td>
                    <PostForm action="/actions/platformBilling/paid" back={back}>
                      <input type="hidden" name="id" value={i.id} />
                      <input name="reference" required maxLength={100} aria-label={`${t("billingReference")}: ${i.number}`} placeholder={t("billingReference")} />{" "}
                      <button className="secondary">{t("billingRecordPaid")}</button>
                    </PostForm>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2>{t("billingSubscriptions")}</h2>
        {r.data.subscriptions.length === 0 ? <Empty t={t} /> : (
          <table>
            <thead><tr><th>{t("organisations")}</th><th>{t("billingPlan")}</th><th>{t("status")}</th><th>{t("billingPeriod")}</th></tr></thead>
            <tbody>
              {r.data.subscriptions.map((s) => (
                <tr key={s.orgId}>
                  <td>{s.name}</td>
                  <td>{s.plan} · {s.cycle}</td>
                  <td>{s.status}{s.openInvoices ? ` · ${s.openInvoices} open (QAR ${s.openTotal.toFixed(2)})` : ""}</td>
                  <td>{s.periodEnd}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2>{t("billingNewCode")}</h2>
        <PostForm action="/actions/platformBilling/discount" back={back}>
          <Row>
            <label>{t("billingCode")}<input name="code" required pattern="[A-Za-z0-9-]{4,30}" /></label>
            <label>%<input type="number" name="percent" required min={1} max={100} /></label>
            <label>{t("billingValidUntil")}<input type="date" name="validUntil" required /></label>
            <label>{t("billingMaxUses")}<input type="number" name="maxUses" required min={1} defaultValue={10} /></label>
            <button>{t("billingCreate")}</button>
          </Row>
        </PostForm>
      </section>
    </Stack>
  );
}
