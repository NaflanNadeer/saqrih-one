import { Denied, Empty, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Item { orgId: string; orgName: string; referrerName: string; status: "pending" | "eligible" | "rewarded" | "rejected"; createdAt: string; eligibleAt: string | null }

/** M17.2: Saqrih staff give (or refuse) referral rewards once the referred customer has paid. */
export default async function PlatformReferrals({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Item[] }>(`${base}/platform/referrals`));
  if (r.denied) return <Denied t={t} />;
  const back = "/platform/referrals";
  return (
    <Stack>
      <h1>{t("referrals")}</h1>
      <p>{t("referralsStaffIntro")}</p>
      <Flash t={t} flash={q.flash} error={q.error} />
      {r.data.items.length === 0 ? <Empty t={t} /> : (
        <table>
          <thead><tr><th scope="col">{t("referralNewCustomer")}</th><th scope="col">{t("referralBy")}</th><th scope="col">{t("referralReward")}</th><th scope="col">{t("referralDecide")}</th></tr></thead>
          <tbody>
            {r.data.items.map((i) => (
              <tr key={i.orgId}>
                <td>{i.orgName}<br />{i.createdAt.slice(0, 10)}</td>
                <td>{i.referrerName}</td>
                <td>{label("referralStatus", i.status)}{i.eligibleAt ? ` (${i.eligibleAt.slice(0, 10)})` : ""}</td>
                <td>
                  {i.status === "eligible" || i.status === "pending" ? (
                    <Row>
                      {i.status === "eligible" ? (
                        <PostForm action="/actions/platform/referral" back={back}>
                          <input type="hidden" name="id" value={i.orgId} />
                          <button name="status" value="rewarded" aria-label={`${t("referralMarkRewarded")}: ${i.orgName}`}>{t("referralMarkRewarded")}</button>
                        </PostForm>
                      ) : null}
                      <PostForm action="/actions/platform/referral" back={back}>
                        <input type="hidden" name="id" value={i.orgId} />
                        <button name="status" value="rejected" className="secondary" aria-label={`${t("referralReject")}: ${i.orgName}`}>{t("referralReject")}</button>
                      </PostForm>
                    </Row>
                  ) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Stack>
  );
}
