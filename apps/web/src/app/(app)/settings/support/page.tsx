import { Denied, Empty, Flash, Muted, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Grant { id: string; ticketRef: string; reason: string; status: string; active: boolean; requestedAt: string; expiresAt: string | null }

/** The customer decides on Saqrih support's break-glass requests (read-only, 60 minutes, audited here). */
export default async function SupportRequests({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Grant[] }>(`${base}/support-requests`));
  if (r.denied) return <Denied t={t} />;
  return (
    <>
      <h1>{t("supportRequests")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p>
        <Muted>Approving gives Saqrih support read-only access to employee and document records for 60 minutes. Every read appears in your audit log.</Muted>
      </p>
      {r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("ticket")}</th>
              <th>{t("reason")}</th>
              <th>{t("status")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((g) => (
              <tr key={g.id}>
                <td>{g.ticketRef}</td>
                <td>{g.reason}</td>
                <td>
                  {label("grantStatus", g.status)}
                  {g.active && g.expiresAt ? <Muted> · until {g.expiresAt.slice(11, 16)} UTC</Muted> : null}
                </td>
                <td>
                  <PostForm action="/actions/support/decide" back="/settings/support">
                    <input type="hidden" name="id" value={g.id} />
                    <Row>
                      {g.status === "requested" ? (
                        <>
                          <button name="decision" value="approve">{t("approve")}</button>
                          <button name="decision" value="deny" className="danger">{t("deny")}</button>
                        </>
                      ) : g.active ? (
                        <button name="decision" value="revoke" className="danger">{t("revoke")}</button>
                      ) : null}
                    </Row>
                  </PostForm>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
