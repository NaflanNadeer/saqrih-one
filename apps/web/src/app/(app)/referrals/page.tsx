import { Denied, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";
import { siteUrl } from "@/lib/site-url";

interface Summary { code: string; personalSignups: number; customers: number; items: { name: string; since: string; status: "none" | "pending" | "eligible" | "rewarded" | "rejected" }[] }

/** M17.2: your referral link, what it brought in, and the reward terms, stated plainly. */
export default async function Referrals() {
  const { ws, base } = await requireWorkspace();
  const { t, label } = await getT();
  const r = await load(() => api<Summary>(`${base}/referrals`));
  if (r.denied) return <Denied t={t} />;
  const s = r.data;
  const link = `${siteUrl}/r/${s.code}`;
  return (
    <Stack>
      <h1>{t("referrals")}</h1>
      <p>{t("referralsIntro")}</p>
      <p>
        {t("referralLink")}: <strong><a href={link}>{link}</a></strong>
        <br />
        {t("referralCode")}: <strong>{s.code}</strong>
      </p>
      <p className="help">{t("referralNoContacts")}</p>
      <ul>
        <li>{t("referralPersonal", { n: String(s.personalSignups) })}</li>
        {ws.kind !== "personal" ? <li>{t("referralCustomers", { n: String(s.customers) })}</li> : null}
      </ul>
      {ws.kind !== "personal" && s.items.length > 0 ? (
        <table>
          <thead><tr><th scope="col">{t("organisations")}</th><th scope="col">{t("referralSince")}</th><th scope="col">{t("referralReward")}</th></tr></thead>
          <tbody>
            {s.items.map((i) => (
              <tr key={`${i.name}-${i.since}`}><td>{i.name}</td><td>{i.since}</td><td>{label("referralStatus", i.status)}</td></tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <section>
        <h2>{t("referralTermsTitle")}</h2>
        <p>{t(ws.kind === "personal" ? "referralTermsPersonal" : "referralTerms")}</p>
      </section>
    </Stack>
  );
}
