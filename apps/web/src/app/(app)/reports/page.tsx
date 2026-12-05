import { MonthPicker, validMonth } from "@/components/attendance";
import { Stack } from "@/components/ui";
import type { MessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { requireWorkspace } from "@/lib/server";

const MONTHLY: [string, MessageKey, Parameters<typeof can>[1]][] = [
  ["headcount", "reportHeadcount", "employee.read"],
  ["leave", "reportLeave", "leave.manage"],
  ["attendance", "reportAttendance", "attendance.manage"],
  ["requests", "reportRequests", "request.manage"],
];

/** Every report this role may open: the document reports, and monthly downloads. */
export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws } = await requireWorkspace();
  const { t } = await getT();
  const month = validMonth((await searchParams).month);
  const monthly = MONTHLY.filter(([, , p]) => can(ws.role, p));
  return (
    <Stack>
      <h1>{t("reports")}</h1>
      {can(ws.role, "report.read") ? (
        <section>
          <h2>{t("documents")}</h2>
          <ul>
            <li><a href="/reports/overdue">{t("overdue")}</a></li>
            <li><a href="/reports/expiring">{t("expiring")}</a></li>
            <li><a href="/reports/missing">{t("missing")}</a></li>
          </ul>
        </section>
      ) : null}
      {monthly.length ? (
        <section>
          <h2>{t("reportMonthly")}</h2>
          <MonthPicker t={t} month={month} action="/reports" />
          <ul>
            {monthly.map(([kind, label]) => (
              <li key={kind}>
                <a href={`/reports/monthly/${kind}?month=${month}`} download>
                  {t(label)} (CSV)
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Stack>
  );
}
