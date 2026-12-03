import { BUILT_IN_ROLES, ROLE_ORG_KINDS } from "@saqrih/types";
import { Denied, Flash, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Member { id: string; status: string; role: string; displayName: string | null; pendingInvite: boolean; invitedEmail: string | null; self: boolean }

export default async function Members({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Member[] }>(`${base}/members`));
  if (r.denied) return <Denied t={t} />;
  // Only roles that fit this kind of organisation and do not exceed the inviter's own rights (the API
  // refuses anything else; this just avoids offering it).
  const mine = new Set((BUILT_IN_ROLES as Record<string, readonly string[]>)[ws.role] ?? []);
  const roles = Object.entries(BUILT_IN_ROLES)
    .filter(([k, perms]) => (ROLE_ORG_KINDS as Record<string, readonly string[]>)[k]?.includes(ws.kind) && perms.every((p) => mine.has(p)))
    .map(([k]) => k);
  return (
    <>
      <h1>{t("members")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <table>
        <thead>
          <tr>
            <th>{t("name")}</th>
            <th>{t("role")}</th>
            <th>{t("status")}</th>
          </tr>
        </thead>
        <tbody>
          {r.data.items.map((m) => (
            <tr key={m.id}>
              <td>{m.displayName ?? (m.invitedEmail ? `${m.invitedEmail} ${t("invited")}` : t("invited"))}</td>
              <td>{label("role", m.role)}</td>
              <td>
                {label("memberStatus", m.status)}
                {m.pendingInvite && can(ws.role, "member.invite") ? (
                  <Row>
                    {(["resend", "cancel"] as const).map((a) => (
                      <PostForm key={a} action={`/actions/members/${a}`} back="/settings/members">
                        <input type="hidden" name="id" value={m.id} />
                        <button className="secondary" aria-label={`${t(a === "resend" ? "inviteResend" : "inviteCancel")}: ${m.invitedEmail ?? ""}`}>
                          {t(a === "resend" ? "inviteResend" : "inviteCancel")}
                        </button>
                      </PostForm>
                    ))}
                  </Row>
                ) : null}
                {!m.pendingInvite && !m.self && can(ws.role, "member.invite") ? (
                  <Row>
                    {m.status === "active" && m.role !== "employee_self" && roles.length > 0 ? (
                      <PostForm action="/actions/members/role" back="/settings/members">
                        <input type="hidden" name="id" value={m.id} />
                        <select name="roleKey" defaultValue={m.role} aria-label={`${t("role")}: ${m.displayName ?? ""}`}>
                          {roles.map((k) => (
                            <option key={k} value={k}>
                              {label("role", k)}
                            </option>
                          ))}
                        </select>
                        <button className="secondary" aria-label={`${t("changeRole")}: ${m.displayName ?? ""}`}>
                          {t("changeRole")}
                        </button>
                      </PostForm>
                    ) : null}
                    <PostForm action={`/actions/members/${m.status === "active" ? "suspend" : "restore"}`} back="/settings/members">
                      <input type="hidden" name="id" value={m.id} />
                      <button className="secondary" aria-label={`${t(m.status === "active" ? "removeAccess" : "restoreAccess")}: ${m.displayName ?? ""}`}>
                        {t(m.status === "active" ? "removeAccess" : "restoreAccess")}
                      </button>
                    </PostForm>
                  </Row>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {can(ws.role, "member.invite") && roles.length > 0 ? (
        <>
          <h2>{t("invite")}</h2>
          <PostForm action="/actions/members/invite" back="/settings/members">
            <Row>
              <label>
                {t("email")}
                <input type="email" name="email" required maxLength={254} />
              </label>
              <label>
                {t("role")}
                <select name="roleKey">
                  {roles.map((k) => (
                    <option key={k} value={k}>
                      {label("role", k)}
                    </option>
                  ))}
                </select>
              </label>
              <button>{t("invite")}</button>
            </Row>
          </PostForm>
        </>
      ) : null}
    </>
  );
}
