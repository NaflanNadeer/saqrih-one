import { Entries, type Month, MonthPicker, Totals, hours, validMonth } from "@/components/attendance";
import { Denied, Flash, Muted, PostForm, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

/** A worker clocks in and out, and sees their own time. No location is collected. */
export default async function MyAttendance({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const month = validMonth(q.month);
  const r = await load(() => api<Month>(`${base}/self/attendance?month=${month}`));
  if (r.denied) return <Denied t={t} />;
  const m = r.data;
  const isIn = m.entries.some((e) => !e.endsAt);
  return (
    <Stack>
      <h1>{t("myAttendance")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <PostForm action={isIn ? "/actions/self/clockOut" : "/actions/self/clockIn"} back="/my/attendance">
        <button>{t(isIn ? "attendanceClockOut" : "attendanceClockIn")}</button> <Muted>{t("attendancePrivacy")}</Muted>
      </PostForm>
      <MonthPicker t={t} month={month} action="/my/attendance" />
      <Totals t={t} s={m.summary} />
      {m.approval ? <p>{t("attendanceApproved", { overtime: hours(m.approval.overtimeMinutes) })}</p> : null}
      <Entries t={t} entries={m.entries} />
    </Stack>
  );
}
