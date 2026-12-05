import { notFound } from "next/navigation";
import { RequestThread, type StaffRequestDetail } from "@/components/requests";
import { Denied, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

const LETTERS = ["salary_certificate", "employment_certificate", "experience_letter"];

export default async function RequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const x = await load(() => api<StaffRequestDetail>(`${base}/staff-requests/${id}`));
  if (x.denied) return <Denied t={t} />;
  const r = x.data;
  const back = `/requests/${id}`;
  return (
    <Stack>
      <p>
        <a href="/requests">← {t("requests")}</a>
      </p>
      <h1>
        {t(`request_${r.type}`)}: <a href={`/employees/${r.employeeId}`}>{r.employeeName}</a> ({r.staffNo})
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <RequestThread
        t={t}
        r={r}
        action="/actions/requests/reply"
        back={back}
        extra={
          <>
            {LETTERS.includes(r.type) ? (
              <section>
                <h2>{t("letter")}</h2>
                <p>{t("letterHelp")}</p>
                <PostForm action="/actions/requests/letter" back={back}>
                  <input type="hidden" name="id" value={r.id} />
                  <Row>
                    <a href={`/files/request/${r.id}/letter`}>{t("letterPreview")}</a>
                    <button className="secondary">{t("letterAttach")}</button>
                  </Row>
                </PostForm>
              </section>
            ) : null}
            <section>
              <h2>{t("status")}</h2>
              <PostForm action="/actions/requests/status" back={back}>
                <input type="hidden" name="id" value={r.id} />
                <Row>
                  <label>
                    {t("requestExpected")}
                    <input type="date" name="dueOn" defaultValue={r.dueOn ?? undefined} />
                  </label>
                  <label>
                    {t("requestMessage")}
                    <input name="text" maxLength={2000} />
                  </label>
                  <button name="status" value="in_progress" className="secondary">
                    {t("requestTake")}
                  </button>
                  <button name="status" value="done">
                    {t("requestDone")}
                  </button>
                  <button name="status" value="declined" className="danger">
                    {t("requestDecline")}
                  </button>
                </Row>
              </PostForm>
            </section>
          </>
        }
      />
    </Stack>
  );
}
