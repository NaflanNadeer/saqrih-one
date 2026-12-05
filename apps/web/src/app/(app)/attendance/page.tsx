import { MonthPicker, hours, validMonth } from "@/components/attendance";
import { Denied, Empty, Flash, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Item { employeeId: string; employeeName: string; staffNo: string; approved: boolean; days: number; workedMinutes: number; overtimeMinutes: number; open: number }

/** Everyone's time for a month, and whose month is approved. */
export default async function Attendance({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const month = validMonth(q.month);
  const r = await load(() => api<{ items: Item[] }>(`${base}/attendance?month=${month}`));
  if (r.denied) return <Denied t={t} />;
  return (
    <Stack>
      <h1>{t("attendance")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <MonthPicker t={t} month={month} action="/attendance" />
      {r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("employee")}</th>
              <th>{t("attendanceDays")}</th>
              <th>{t("attendanceHours")}</th>
              <th>{t("overtimeHours")}</th>
              <th>{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((i) => (
              <tr key={i.employeeId}>
                <td>
                  <a href={`/attendance/${i.employeeId}?month=${month}`}>{i.employeeName}</a> ({i.staffNo})
                </td>
                <td>{i.days}</td>
                <td>{hours(i.workedMinutes)}</td>
                <td>{hours(i.overtimeMinutes)}</td>
                <td>{i.approved ? t("attendanceApprovedShort") : i.open ? t("attendanceOpen", { n: i.open }) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Stack>
  );
}
