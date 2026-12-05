import { type Leave, LeaveTable } from "@/components/leave";
import { Denied, Flash, Muted, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

type Item = Leave & { balance: number | null };

/** HR: requests to decide, and who is away from today on. */
export default async function LeavePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, lang } = await getT();
  const q = await searchParams;
  const r = await load(() => Promise.all((["pending", "approved"] as const).map((s) => api<{ items: Item[] }>(`${base}/leave?status=${s}`))));
  if (r.denied) return <Denied t={t} />;
  const [pending, approved] = r.data.map((x) => x.items) as [Item[], Item[]];
  return (
    <Stack>
      <h1>{t("leave")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <section>
        <h2>{t("leaveWaiting")}</h2>
        <LeaveTable
          t={t}
          lang={lang}
          items={pending}
          withName
          action={(l) => (
            <>
              {l.type === "annual" ? (
                <p>
                  <Muted>{(l as Item).balance === null ? t("leaveNoBalance") : t("leaveBalance", { n: (l as Item).balance! })}</Muted>
                </p>
              ) : null}
              <PostForm action="/actions/leave/decide" back="/leave">
                <input type="hidden" name="id" value={l.id} />
                <Row>
                  <label>
                    {t("leaveReason")}
                    <input name="reason" maxLength={500} />
                  </label>
                  <button name="status" value="approved" aria-label={`${t("approve")}: ${l.employeeName}`}>
                    {t("approve")}
                  </button>
                  <button name="status" value="rejected" className="danger" aria-label={`${t("reject")}: ${l.employeeName}`}>
                    {t("reject")}
                  </button>
                </Row>
              </PostForm>
            </>
          )}
        />
      </section>
      <section>
        <h2>{t("leaveUpcoming")}</h2>
        <LeaveTable
          t={t}
          lang={lang}
          items={approved}
          withName
          action={(l) => (
            <PostForm action="/actions/leave/decide" back="/leave">
              <input type="hidden" name="id" value={l.id} />
              <button name="status" value="cancelled" className="secondary" aria-label={`${t("leaveCancel")}: ${l.employeeName}`}>
                {t("leaveCancel")}
              </button>
            </PostForm>
          )}
        />
      </section>
    </Stack>
  );
}
