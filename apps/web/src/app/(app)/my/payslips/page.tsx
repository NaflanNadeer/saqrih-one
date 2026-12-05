import { WPS_DEDUCTION_CODES } from "@saqrih/calculations";
import { Denied, Empty, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

const PARTS = ["basic", "housing", "food", "transport", "overtime", "otherIncome", "deductions"] as const;
type Payslip = Record<(typeof PARTS)[number] | "days" | "overtimeHours" | "net", number> & { month: string; deductionCode: string | null };

/** A worker's own payslips. The database returns only their own lines, and only once published. */
export default async function Payslips() {
  const { ws, base } = await requireWorkspace();
  const { t } = await getT();
  const r = await load(() => api<{ items: Payslip[] }>(`${base}/self/payslips`));
  if (r.denied) return <Denied t={t} />;
  return (
    <Stack>
      <h1>{t("payslips")}</h1>
      <p className="help">{t("payslipNote")}</p>
      {r.data.items.length === 0 ? <Empty t={t} /> : null}
      {r.data.items.map((p) => {
        const reason = WPS_DEDUCTION_CODES.find((c) => c === p.deductionCode);
        return (
          <section key={p.month} aria-labelledby={`m${p.month}`}>
            <h2 id={`m${p.month}`}>
              {p.month} · {ws.name}
            </h2>
            <table>
              <tbody>
                <tr>
                  <th scope="row">{t("workDays")}</th>
                  <td>{p.days}</td>
                </tr>
                {PARTS.filter((k) => k === "basic" || p[k] > 0).map((k) => (
                  <tr key={k}>
                    <th scope="row">{t(`pay_${k}`)}</th>
                    <td>
                      {k === "deductions" ? "−" : ""}
                      {p[k].toFixed(2)}
                      {k === "deductions" && reason && reason !== "99" ? ` (${t(`deduction_${reason}`)})` : ""}
                      {k === "overtime" && p.overtimeHours > 0 ? ` (${t("overtimeHours")}: ${p.overtimeHours})` : ""}
                    </td>
                  </tr>
                ))}
                <tr>
                  <th scope="row">{t("payNet")}</th>
                  <td>
                    <strong>{p.net.toFixed(2)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        );
      })}
    </Stack>
  );
}
