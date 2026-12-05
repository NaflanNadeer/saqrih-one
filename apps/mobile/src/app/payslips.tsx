import { WPS_DEDUCTION_CODES } from "@saqrih/calculations";
import { useLoad, useSession } from "@/lib/session";
import { PAY_PARTS, type Payslip } from "@/lib/types";
import { Card, H2, Line, Loaded, Muted, P, Screen } from "@/lib/ui";

export default function Payslips() {
  const { t, workspace } = useSession();
  const list = useLoad<{ items: Payslip[] }>("/self/payslips");
  return (
    <Screen title={t("payslips")} back="/services" onRefresh={list.reload}>
      <Muted>{t("m_payslipNote")}</Muted>
      <Loaded from={list}>
        {(v) => (
          <>
            {v.items.length === 0 ? <P>{t("noItems")}</P> : null}
            {v.items.map((p) => {
              const reason = WPS_DEDUCTION_CODES.find((c) => c === p.deductionCode);
              const why = reason && reason !== "99" ? ` (${t(`deduction_${reason}`)})` : "";
              return (
                <Card key={p.month}>
                  <H2>{`${p.month} · ${workspace?.name}`}</H2>
                  <Line label={t("workDays")} value={String(p.days)} />
                  {PAY_PARTS.filter((k) => k === "basic" || p[k] > 0).map((k) => (
                    <Line key={k} label={t(`pay_${k}`)} value={k === "deductions" ? `−${p[k].toFixed(2)}${why}` : p[k].toFixed(2)} />
                  ))}
                  <Line strong label={t("payNet")} value={p.net.toFixed(2)} />
                </Card>
              );
            })}
          </>
        )}
      </Loaded>
    </Screen>
  );
}
