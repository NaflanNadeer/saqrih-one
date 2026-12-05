import { LeaveBalance, LeaveForm, LeaveTable, type LeaveView } from "@/components/leave";
import { Denied, Flash, PostForm, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { ApiError, api, requireWorkspace } from "@/lib/server";

/** A worker's own leave: the balance, a request form, and what happened to each request. */
export default async function MyLeave({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, lang } = await getT();
  const q = await searchParams;
  let v: LeaveView;
  try {
    v = await api<LeaveView>(`${base}/self/leave`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return <Denied t={t} />;
    if (e instanceof ApiError && e.status === 404) return <Flash t={t} error="not_linked" />;
    throw e;
  }
  return (
    <Stack>
      <h1>{t("myLeave")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <LeaveBalance t={t} balance={v.balance} />
      <section>
        <h2>{t("leaveAsk")}</h2>
        <p className="help">{t("leavePrivacy")}</p>
        <LeaveForm t={t} action="/actions/self/leave" back="/my/leave" />
      </section>
      <section>
        <h2>{t("leaveHistory")}</h2>
        <LeaveTable
          t={t}
          lang={lang}
          items={v.items}
          action={(l) =>
            l.status === "pending" ? (
              <PostForm action="/actions/self/leaveCancel" back="/my/leave">
                <input type="hidden" name="id" value={l.id} />
                <button className="secondary" aria-label={`${t("leaveWithdraw")}: ${l.startsOn}`}>
                  {t("leaveWithdraw")}
                </button>
              </PostForm>
            ) : null
          }
        />
      </section>
    </Stack>
  );
}
