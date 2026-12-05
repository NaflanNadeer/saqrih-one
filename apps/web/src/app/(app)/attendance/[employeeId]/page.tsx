import { notFound } from "next/navigation";
import { Entries, type Month, MonthPicker, Totals, hours, qatar, validMonth } from "@/components/attendance";
import { Denied, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

/** One person's month: HR corrects or adds time (always with a reason) and approves the month. */
export default async function EmployeeAttendance({ params, searchParams }: { params: Promise<{ employeeId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { employeeId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(employeeId)) notFound();
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const month = validMonth(q.month);
  const r = await load(() => api<Month & { employeeName: string; staffNo: string }>(`${base}/employees/${employeeId}/attendance?month=${month}`));
  if (r.denied) return <Denied t={t} />;
  const m = r.data;
  const back = `/attendance/${employeeId}?month=${month}`;
  const times = (s?: string, e?: string | null) => (
    <>
      <label>
        {t("attendanceIn")}
        <input type="datetime-local" name="startsAt" required defaultValue={s ? qatar(s, true) : undefined} />
      </label>
      <label>
        {t("attendanceOut")}
        <input type="datetime-local" name="endsAt" required defaultValue={e ? qatar(e, true) : undefined} />
      </label>
      <label>
        {t("reason")}
        <input name="reason" required maxLength={300} />
      </label>
    </>
  );
  return (
    <Stack>
      <p>
        <a href={`/attendance?month=${month}`}>← {t("attendance")}</a>
      </p>
      <h1>
        {m.employeeName} ({m.staffNo})
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <MonthPicker t={t} month={month} action={`/attendance/${employeeId}`} />
      <Totals t={t} s={m.summary} />
      <PostForm action={`/actions/attendance/${m.approval ? "reopen" : "approve"}`} back={back}>
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="month" value={month} />
        {m.approval ? <p>{t("attendanceApprovedBy", { overtime: hours(m.approval.overtimeMinutes), name: m.approval.by })}</p> : null}
        <button className={m.approval ? "secondary" : undefined}>{t(m.approval ? "attendanceReopen" : "attendanceApprove")}</button>
      </PostForm>
      <Entries
        t={t}
        entries={m.entries}
        fix={
          m.approval
            ? undefined
            : (e) => (
                <details>
                  <summary>{t("attendanceCorrect")}</summary>
                  <PostForm action="/actions/attendance/correct" back={back}>
                    <input type="hidden" name="id" value={e.id} />
                    <Row>
                      {times(e.startsAt, e.endsAt)}
                      <button>{t("save")}</button>
                    </Row>
                  </PostForm>
                </details>
              )
        }
      />
      {m.approval ? null : (
        <section>
          <h2>{t("attendanceAdd")}</h2>
          <PostForm action="/actions/attendance/add" back={back}>
            <input type="hidden" name="employeeId" value={employeeId} />
            <Row>
              {times()}
              <button>{t("attendanceAdd")}</button>
            </Row>
          </PostForm>
        </section>
      )}
    </Stack>
  );
}
