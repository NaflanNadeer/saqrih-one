import { Denied, Empty, Flash, Muted, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Delegation { id: string; agencyOrgId: string; agencyName: string | null; scopes: string[]; active: boolean; grantedAt: string; revokedAt: string | null; expiresAt: string | null }
const SCOPES = ["renewals", "documents", "employee.basic", "payroll"] as const;

export default async function Delegations({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Delegation[] }>(`${base}/delegations`));
  if (r.denied) return <Denied t={t} />;
  return (
    <>
      <h1>{t("delegations")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("agency")}</th>
              <th>{t("scopes")}</th>
              <th>{t("status")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((d) => (
              <tr key={d.id}>
                <td>{d.agencyName ?? d.agencyOrgId}</td>
                <td>{d.scopes.join(", ")}</td>
                <td>{d.active ? `✓ ${t("active")}` : `– ${t("inactive")}`}</td>
                <td>
                  {d.revokedAt ? null : (
                    <PostForm action="/actions/delegations/revoke" back="/settings/delegations">
                      <input type="hidden" name="id" value={d.id} />
                      <button className="danger">{t("revoke")}</button>
                    </PostForm>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>{t("grant")}</h2>
      <PostForm action="/actions/delegations/grant" back="/settings/delegations">
        <Row>
          <label>
            {t("agencyOrgId")}
            <input name="agencyOrgId" required pattern="[0-9a-fA-F-]{36}" size={38} />
          </label>
          <fieldset>
            <legend>{t("scopes")}</legend>
            {SCOPES.map((s) => (
              <label key={s} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 400, marginInlineEnd: 12 }}>
                <input type="checkbox" name="scope" value={s} style={{ minHeight: 24 }} defaultChecked={s === "renewals"} /> {s}
              </label>
            ))}
          </fieldset>
          <button>{t("grant")}</button>
        </Row>
        <Muted>Payroll is never implied: tick it only if the agency runs payroll for you.</Muted>
      </PostForm>
    </>
  );
}
