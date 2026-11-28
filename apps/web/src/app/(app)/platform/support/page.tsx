import { Denied, Empty, Flash, Muted, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Grant { id: string; targetOrgId: string; ticketRef: string; status: string; active: boolean; expiresAt: string | null }

export default async function PlatformSupport({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Grant[] }>(`${base}/support-access`));
  if (r.denied) return <Denied t={t} />;
  return (
    <>
      <h1>{t("supportAccess")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p>
        <Muted>Access starts only after the customer&apos;s admin approves. It is read-only, lasts 60 minutes, and every read is in the customer&apos;s audit log.</Muted>
      </p>
      <PostForm action="/actions/support/request" back="/platform/support">
        <Row>
          <label>
            {t("organisations")} id
            <input name="targetOrgId" required pattern="[0-9a-fA-F-]{36}" size={38} />
          </label>
          <label>
            {t("ticket")}
            <input name="ticketRef" required pattern="[A-Za-z0-9-]{3,40}" />
          </label>
          <label>
            {t("reason")}
            <input name="reason" required minLength={10} maxLength={500} size={40} />
          </label>
          <button>{t("requestAccess")}</button>
        </Row>
      </PostForm>
      {r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <ul>
          {r.data.items.map((g) => (
            <li key={g.id}>
              {g.ticketRef} · {label("grantStatus", g.status)} · <code>{g.targetOrgId}</code>{" "}
              {g.active ? (
                <>
                  <a href={`/platform/support/${g.id}`}>{t("open")}</a>
                  <PostForm action="/actions/support/end" back="/platform/support">
                    <input type="hidden" name="id" value={g.id} />
                    <button className="secondary">{t("revoke")}</button>
                  </PostForm>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
