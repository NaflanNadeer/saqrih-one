import { Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { ApiError, api, requireWorkspace } from "@/lib/server";

interface Preview { company: string; employeeName: string; expiresAt: string }

/**
 * M16.3: link your own account to an employer with the code they gave you (master prompt §14). The person
 * sees who is asking and what is shared before anything happens; codes can also arrive as /link?code=….
 */
export default async function LinkEmployer({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { me } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const code = (q.code ?? "").trim().slice(0, 40);
  let preview: Preview | null = null;
  let error = q.error;
  if (code && !error) {
    try {
      preview = await api<Preview>("/me/employer-links/preview", { method: "POST", body: { code } });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      error = e.status === 404 ? "invalid_code" : e.code;
    }
  }
  const employers = me.workspaces.filter((w) => w.role === "employee_self");
  return (
    <Stack>
      <h1>{t("linkEmployer")}</h1>
      <p>{t("linkIntro")}</p>
      <Flash t={t} flash={q.flash} error={error} />
      {preview ? (
        <section aria-labelledby="consent">
          <h2 id="consent">{t("linkConsentTitle", { company: preview.company })}</h2>
          <p>{t("linkVerified")}</p>
          <p>{t("linkConsentWho", { name: preview.employeeName, date: preview.expiresAt.slice(0, 10) })}</p>
          <ul>
            <li>{t("linkShares", { company: preview.company })}</li>
            <li>{t("linkPrivate")}</li>
            <li>{t("linkControls", { company: preview.company })}</li>
            <li>{t("linkEnding")}</li>
            <li>{t("linkKeepCopy")}</li>
          </ul>
          <form method="post" action="/auth/link">
            <input type="hidden" name="code" value={code} />
            <button>{t("linkAccept")}</button>
          </form>
        </section>
      ) : (
        <form method="get" action="/link">
          <Row>
            <label>
              {t("linkCodeLabel")}
              <input name="code" required maxLength={40} autoComplete="off" defaultValue={code} />
            </label>
            <button>{t("linkCheck")}</button>
          </Row>
        </form>
      )}
      <section aria-labelledby="employers">
        <h2 id="employers">{t("linkedEmployers")}</h2>
        {employers.length === 0 ? (
          <p>{t("noEmployers")}</p>
        ) : (
          <ul>
            {employers.map((w) => (
              <li key={w.orgId}>
                {w.name}{" "}
                <PostForm action="/actions/link/end"  back="/link">
                  <input type="hidden" name="orgId" value={w.orgId} />
                  <button className="secondary" aria-label={`${t("endLink")}: ${w.name}`}>{t("endLink")}</button>
                </PostForm>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Stack>
  );
}
