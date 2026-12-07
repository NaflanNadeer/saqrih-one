import { Denied, Flash, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Org { id: string; kind: string; legalName: string; crNo: string | null; verified: boolean; joined: boolean }

export default async function PlatformOrgs({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Org[] }>(`${base}/platform/orgs`));
  if (r.denied) return <Denied t={t} />;
  return (
    <>
      <h1>{t("organisations")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <table>
        <thead>
          <tr>
            <th>{t("name")}</th>
            <th>{t("type")}</th>
            <th>CR</th>
            <th>{t("status")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {r.data.items.map((o) => (
            <tr key={o.id}>
              <td>
                {o.legalName}
                <br />
                <code>{o.id}</code>
              </td>
              <td>{o.kind}</td>
              <td>{o.crNo ?? "–"}</td>
              <td>{o.verified ? `✓ ${t("verified")}` : `– ${t("unverified")}`}</td>
              <td>
                <PostForm action="/actions/platform/verify" back="/platform/orgs">
                  <input type="hidden" name="id" value={o.id} />
                  <input type="hidden" name="verified" value={o.verified ? "false" : "true"} />
                  <button className={o.verified ? "danger" : ""}>{o.verified ? t("unverify") : t("verify")}</button>
                </PostForm>
                {o.joined ? null : (
                  <PostForm action="/actions/platform/inviteAdmin" back="/platform/orgs">
                    <input type="hidden" name="id" value={o.id} />
                    <label>
                      {t("firstAdminEmail")}
                      <input type="email" name="adminEmail" required maxLength={254} />
                    </label>
                    <button className="secondary">{t("inviteFirstAdmin")}</button>
                  </PostForm>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>{t("newOrganisation")}</h2>
      <PostForm action="/actions/platform/create" back="/platform/orgs">
        <Row>
          <label>
            {t("name")}
            <input name="legalName" required maxLength={200} />
          </label>
          <label>
            {t("type")}
            <select name="kind">
              <option value="company">{t("kindCompany")}</option>
              <option value="agency">{t("kindAgency")}</option>
            </select>
          </label>
          <label>
            CR
            <input name="crNo" required pattern="[A-Za-z0-9\/\-]{1,30}" />
          </label>
          <label>
            {t("firstAdminEmail")}
            <input type="email" name="adminEmail" required maxLength={254} />
          </label>
          <label>
            {t("referralCode")}
            <input name="refCode" maxLength={8} pattern="[A-Za-z0-9]{8}" autoComplete="off" />
          </label>
          <button>{t("createOrganisation")}</button>
        </Row>
      </PostForm>
    </>
  );
}
