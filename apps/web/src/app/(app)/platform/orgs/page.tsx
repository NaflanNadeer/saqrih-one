import { Denied, Flash, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Org { id: string; kind: string; legalName: string; crNo: string | null; verified: boolean }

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
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
