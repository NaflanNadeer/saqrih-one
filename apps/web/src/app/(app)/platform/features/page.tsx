import { Denied, Empty, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

const KEYS = ["maintenance", "self_service", "cases", "leave", "requests", "announcements", "attendance", "payroll"];
interface Item { scope: "global" | "org"; orgId: string | null; name: string | null; feature: string; enabled: boolean; updatedAt: string }

/** Saqrih staff: switch a feature off for everyone (emergency), on or off for one customer (beta), or maintenance mode. */
export default async function Features({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Item[] }>(`${base}/platform/billing/features`));
  if (r.denied) return <Denied t={t} />;
  const back = "/platform/features";
  return (
    <Stack>
      <h1>{t("features")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p>{t("featuresHelp")}</p>
      {r.data.items.length === 0 ? <Empty t={t} /> : (
        <table>
          <thead><tr><th>{t("featureScope")}</th><th>{t("feature")}</th><th>{t("status")}</th><th /></tr></thead>
          <tbody>
            {r.data.items.map((i) => (
              <tr key={`${i.scope}${i.orgId}${i.feature}`}>
                <td>{i.name ?? t("featureEveryone")}</td>
                <td>{i.feature}</td>
                <td>{i.enabled ? t("featureOn") : t("featureOff")}</td>
                <td>
                  <PostForm action="/actions/platformBilling/feature" back={back}>
                    <input type="hidden" name="feature" value={i.feature} />
                    {i.orgId ? <input type="hidden" name="orgId" value={i.orgId} /> : null}
                    <button name="enabled" value="" className="secondary">{t("featureReset")}</button>
                  </PostForm>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <section>
        <h2>{t("featureSet")}</h2>
        <PostForm action="/actions/platformBilling/feature" back={back}>
          <Row>
            <label>{t("feature")}
              <select name="feature">{KEYS.map((k) => <option key={k} value={k}>{k}</option>)}</select>
            </label>
            <label>{t("featureOrg")}<input name="orgId" placeholder={t("featureEveryone")} pattern="[0-9a-f-]{36}" /></label>
            <button name="enabled" value="true">{t("featureOn")}</button>
            <button name="enabled" value="false" className="danger">{t("featureOff")}</button>
          </Row>
        </PostForm>
      </section>
    </Stack>
  );
}
